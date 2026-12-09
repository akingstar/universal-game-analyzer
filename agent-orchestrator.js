(function (root) {
  "use strict";
  const DB_NAME="ak-wingo-agent-ledger",DB_VERSION=2,STORE="predictions",MAX_WORKERS=2,MAX_QUEUE=32;
  const AGENT_IDS=["frequency","markov","pattern-echo","streak","indicator","regime","gap","ml","period-math"];
  let dbPromise=null,workers=[],queue=[],paused=true,requestId=0;
  const batches=new Map(),scheduledScopes=new Set();

  function openDb(){
    if(dbPromise)return dbPromise;
    dbPromise=new Promise((resolve,reject)=>{
      if(!root.indexedDB)return reject(new Error("IndexedDB unavailable"));
      const req=root.indexedDB.open(DB_NAME,DB_VERSION);
      req.onupgradeneeded=()=>{
        const db=req.result;
        let store;
        if(!db.objectStoreNames.contains(STORE))store=db.createObjectStore(STORE,{keyPath:"id"});
        else store=req.transaction.objectStore(STORE);
        if(!store.indexNames.contains("scope"))store.createIndex("scope",["timeframe","market"],{unique:false});
        if(!store.indexNames.contains("agentId"))store.createIndex("agentId","agentId",{unique:false});
        if(!store.indexNames.contains("period"))store.createIndex("period","period",{unique:false});
        if(!store.indexNames.contains("status"))store.createIndex("status","status",{unique:false});
        if(!store.indexNames.contains("scopeAgent"))store.createIndex("scopeAgent",["timeframe","market","agentId"],{unique:false});
        if(!store.indexNames.contains("scopePeriod"))store.createIndex("scopePeriod",["timeframe","market","period"],{unique:false});
        if(!store.indexNames.contains("createdAt"))store.createIndex("createdAt","createdAt",{unique:false});
      };
      req.onsuccess=()=>{req.result.onversionchange=()=>req.result.close();resolve(req.result);};
      req.onerror=()=>reject(req.error||new Error("Agent ledger open failed"));
      req.onblocked=()=>reject(new Error("Agent ledger upgrade blocked"));
    });
    dbPromise.catch(()=>{dbPromise=null;});return dbPromise;
  }
  function transaction(mode,work){
    return openDb().then(db=>new Promise((resolve,reject)=>{
      const tx=db.transaction(STORE,mode),store=tx.objectStore(STORE);
      let value;
      try{value=work(store);}catch(error){reject(error);return;}
      tx.oncomplete=()=>resolve(value);
      tx.onerror=()=>reject(tx.error||new Error("Agent ledger transaction failed"));
      tx.onabort=()=>reject(tx.error||new Error("Agent ledger transaction aborted"));
    }));
  }
  function persist(row){return transaction("readwrite",store=>store.put(row)).then(()=>row);}
  function readById(id){return transaction("readonly",store=>new Promise((resolve,reject)=>{const req=store.get(id);req.onsuccess=()=>resolve(req.result||null);req.onerror=()=>reject(req.error);}));}
  function readScope(timeframe,market){return transaction("readonly",store=>new Promise((resolve,reject)=>{const req=store.index("scope").getAll([timeframe,market]);req.onsuccess=()=>resolve(req.result||[]);req.onerror=()=>reject(req.error);}));}
  function readRecent(limit=500){return transaction("readonly",store=>new Promise((resolve,reject)=>{
    const rows=[],req=store.index("createdAt").openCursor(null,"prev");
    req.onsuccess=()=>{const cursor=req.result;if(!cursor||rows.length>=limit){resolve(rows);return;}rows.push(cursor.value);cursor.continue();};
    req.onerror=()=>reject(req.error);
  }));}

  function persistMany(rows){return transaction("readwrite",store=>{(Array.isArray(rows)?rows:[]).forEach(row=>store.put(row));return rows.length;});}
  function readAll(){return transaction("readonly",store=>{const req=store.getAll();return new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result||[]);req.onerror=()=>reject(req.error);});});}
  function canonicalPeriod(value){const s=String(value==null?"":value).trim();if(!/^\d+$/.test(s))return"";try{return BigInt(s).toString();}catch(_){return"";}}
  function scopeKey(tf,market,period){return [tf,market,period].join("|");}
  function emit(data){if(typeof root.dispatchEvent==="function"&&typeof root.CustomEvent==="function")root.dispatchEvent(new root.CustomEvent("wingo-agent-result",{detail:data}));}
  async function buildPerformance(tf,market){
    const rows=(await readScope(tf,market)).filter(r=>r.evaluationSet==="LIVE_OOS"&&(r.status==="HIT"||r.status==="MISS"));
    const metrics=AGENT_IDS.map(agentId=>{
      const own=rows.filter(r=>r.agentId===agentId).sort((a,b)=>BigInt(a.period)<BigInt(b.period)?-1:1).slice(-1200);
      const scored=root.WingoEvaluation?root.WingoEvaluation.score(own.map(r=>({predicted:r.hit?"H":"M",actual:"H",baseline:r.baseline})),(own.length?own.map(r=>r.baseline):(market==="NUMBER"?.1:.5))):null;
      return {agentId,...(scored||{sampleSize:0,wilsonLower:null,baseline:market==="NUMBER"?.1:.5,pValue:1}),lastSettledAt:own.reduce((m,r)=>Math.max(m,Date.parse(r.settledAt)||0),0)};
    });
    const adjusted=root.WingoEvaluation?root.WingoEvaluation.holmAdjust(metrics.map(m=>({p:m.pValue==null?1:m.pValue})),200):metrics.map(()=>1);
    metrics.forEach((m,i)=>{m.adjustedP=adjusted[i];});
    return Object.fromEntries(metrics.map(m=>[m.agentId,m]));
  }
  async function saveResult(result,job){
    const prediction=result&&result.prediction!=null?String(result.prediction):null;
    const row={id:job.timeframe+"|"+job.market+"|"+job.period+"|"+job.agentId,
      timeframe:job.timeframe,market:job.market,period:job.period,agentId:job.agentId,
      predicted:prediction,confidence:Number.isFinite(result.confidence)?result.confidence:null,
      confidenceType:result.confidenceType||"MODEL_ESTIMATE",baseline:prediction&&root.WingoAgentModels?root.WingoAgentModels.baseline(prediction,job.market):null,
      action:result.action||"SKIP",agentStatus:result.status||"NO_EDGE",reason:result.reason||"",
      signals:result.signals||[],patternBadge:result.patternBadge||null,
      status:prediction?"PENDING":"SKIP",evaluationSet:"LIVE_OOS",
      createdAt:new Date().toISOString(),settledAt:null};
    await persist(row);return row;
  }
  async function finishBatch(key){
    const batch=batches.get(key);if(!batch||batch.results.size<AGENT_IDS.length)return;
    batches.delete(key);
    const performance=await buildPerformance(batch.timeframe,batch.market);
    const votes=[...batch.results.values()];
    const master=root.WingoAgentModels?root.WingoAgentModels.judge(votes,performance,batch.market,Date.now()):
      {agentId:"master",prediction:null,confidence:null,status:"NO_EDGE",action:"SKIP",reason:"JUDGE_UNAVAILABLE"};
    master.patternBadge=batch.results.get("pattern-echo")?.patternBadge||null;
    const row={id:key+"|master",timeframe:batch.timeframe,market:batch.market,period:batch.period,agentId:"master",
      predicted:master.prediction,confidence:master.confidence,confidenceType:"OOS_WEIGHTED_VOTE",
      baseline:master.prediction&&root.WingoAgentModels?root.WingoAgentModels.baseline(master.prediction,batch.market):null,
      action:master.action,status:master.prediction?"PENDING":"SKIP",agentStatus:master.status,
      reason:master.reason,signals:{votes,weights:master.weights||{}},evaluationSet:"LIVE_OOS",createdAt:new Date().toISOString(),settledAt:null};
    await persist(row);scheduledScopes.delete(key);emit({...master,timeframe:batch.timeframe,market:batch.market,period:batch.period,performance});
  }
  function failCurrentJob(slot,reason){
    const job=slot.currentJob;slot.currentJob=null;slot.busy=false;
    if(job){
      const result={id:job.id,agentId:job.agentId,timeframe:job.timeframe,market:job.market,period:job.period,
        prediction:null,confidence:null,status:"PAUSED",action:"SKIP",reason:String(reason||"WORKER_FAILED"),signals:{}};
      const key=scopeKey(job.timeframe,job.market,job.period),batch=batches.get(key);
      if(batch)batch.results.set(job.agentId,result);
      saveResult(result,job).then(()=>finishBatch(key)).catch(error=>emit({status:"ERROR",reason:String(error)}));
      emit(result);
    }
    pump();
  }
  function pump(){
    if(paused||root.document&&root.document.hidden)return;
    for(const slot of workers){
      if(slot.busy||!queue.length)continue;
      const job=queue.shift();slot.busy=true;slot.currentJob=job;
      try{slot.worker.postMessage(job);}catch(error){failCurrentJob(slot,error&&error.message||"WORKER_POST_FAILED");}
    }
  }
  function stopWorkers(){workers.forEach(s=>{try{s.worker.terminate();}catch(_){}});workers=[];queue=[];batches.clear();}
  function create(workerUrl,count=MAX_WORKERS){
    stopWorkers();if(!root.Worker||!workerUrl)return{ok:false,reason:"WEB_WORKERS_UNAVAILABLE"};
    try{
      workers=Array.from({length:Math.max(1,Math.min(MAX_WORKERS,Math.floor(count)||1))},()=>{
        const worker=new root.Worker(workerUrl),slot={worker,busy:false,currentJob:null};
        worker.onmessage=event=>{
          const job=slot.currentJob;slot.currentJob=null;slot.busy=false;
          const data=event.data||{};
          const result={...data,
            timeframe:data.timeframe||(job&&job.timeframe),
            market:data.market||(job&&job.market),
            period:data.period||(job&&job.period),
            agentId:data.agentId||(job&&job.agentId)};
          const key=result.timeframe&&result.market&&result.period?scopeKey(result.timeframe,result.market,result.period):"";
          if(key&&AGENT_IDS.includes(result.agentId)){
            const batch=batches.get(key);
            if(batch)batch.results.set(result.agentId,result);
            const pending=batch&&batch.jobs.get(result.agentId);
            if(pending)saveResult(result,pending).then(()=>finishBatch(key)).catch(error=>emit({status:"ERROR",reason:String(error)}));
          }
          emit(result);pump();
        };
        worker.onerror=error=>failCurrentJob(slot,error&&error.message||"WORKER_ERROR");
        return slot;
      });
      paused=Boolean(root.document&&root.document.hidden);pump();return{ok:true,workers:workers.length};
    }catch(error){stopWorkers();return{ok:false,reason:String(error&&error.message||error)};}
  }
  async function enqueue({timeframe,market,period,history,trustedAdvance}){
    const target=canonicalPeriod(period),registry=root.WingoAgentRegistry;
    if(!registry||!registry.validScope(market,timeframe)||!target||trustedAdvance!==true)return{queued:0,skipped:true,reason:"UNVERIFIED_SCOPE_OR_PERIOD"};
    if(root.document&&root.document.hidden)return{queued:0,skipped:true,reason:"TAB_HIDDEN"};
    const key=scopeKey(timeframe,market,target);
    if(batches.has(key)||scheduledScopes.has(key))return{queued:0,skipped:true,reason:"DUPLICATE_PERIOD"};
    const existing=await readScope(timeframe,market);
    if(existing.some(row=>row.period===target&&row.agentId!=="__seal__"))return{queued:0,skipped:true,reason:"PERIOD_ALREADY_RECORDED"};
    const seal=await readById("HOLDOUT_SEAL|"+timeframe+"|"+market);
    if(!seal||!seal.cutoffs||!seal.cutoffs.holdoutStartPeriod||!seal.cutoffs.holdoutEndPeriod)return{queued:0,skipped:true,reason:"FINAL_HOLDOUT_NOT_SEALED"};
    const performance=await buildPerformance(timeframe,market);
    const rows=root.WingoAgentModels?root.WingoAgentModels.normalize(history).filter(row=>{
      const period=BigInt(row.period),start=BigInt(seal.cutoffs.holdoutStartPeriod),end=BigInt(seal.cutoffs.holdoutEndPeriod);
      return period<start||period>end;
    }):[];
    const batch={timeframe,market,period:target,results:new Map(),jobs:new Map()};
    const jobs=AGENT_IDS.map(agentId=>({id:++requestId,type:"PREDICT",agentId,timeframe,market,period:target,history:rows,performance}));
    jobs.forEach(job=>batch.jobs.set(job.agentId,job));
    if(queue.length+jobs.length>32)return{queued:0,skipped:true,reason:"QUEUE_LIMIT"};
    batches.set(key,batch);scheduledScopes.add(key);queue.push(...jobs);pump();return{queued:jobs.length,skipped:false};
  }
  async function settle({timeframe,market,period,actualNumber,verified}){
    if(verified!==true||!["30s","1m"].includes(timeframe)||!["BIG_SMALL","NUMBER","COLOUR"].includes(market)||!Number.isInteger(actualNumber)||actualNumber<0||actualNumber>9)return{settled:0,skipped:true,reason:"UNVERIFIED_RESULT"};
    const target=canonicalPeriod(period);if(!target)return{settled:0,skipped:true,reason:"INVALID_PERIOD"};
    const all=await readScope(timeframe,market),matches=all.filter(r=>r.period===target&&r.status==="PENDING");
    for(const row of matches){
      const hit=root.WingoAgentModels?root.WingoAgentModels.hit(row.predicted,actualNumber,market):
        (market==="NUMBER"?Number(row.predicted)===actualNumber:market==="BIG_SMALL"?row.predicted===(actualNumber>=5?"BIG":"SMALL"):row.predicted==="VIOLET"?(actualNumber===0||actualNumber===5):row.predicted==="RED"?actualNumber%2===0:actualNumber%2===1);
      const actual=root.WingoDataContract?root.WingoDataContract.actualLabel(actualNumber,market):(market==="NUMBER"?String(actualNumber):market==="BIG_SMALL"?(actualNumber>=5?"BIG":"SMALL"):actualNumber===0?"RED/VIOLET":actualNumber===5?"GREEN/VIOLET":actualNumber%2===0?"RED":"GREEN");
      const prior=all.filter(x=>x.agentId===row.agentId&&x.timeframe===timeframe&&x.market===market&&x.period!==target&&(x.status==="HIT"||x.status==="MISS"))
        .sort((a,b)=>BigInt(a.period)>BigInt(b.period)?-1:1)[0];
      const notes=[],signals=row.signals||{};
      const dist=signals.distribution||{},topClass=Object.entries(dist).sort((a,b)=>Number(b[1])-Number(a[1]))[0];
      if(row.agentId==="frequency")notes.push("Frequency evidence: "+(signals.posterior?.type||"Bayesian frequency posterior")+
        (topClass?" selected "+topClass[0]+" with model share "+(Number(topClass[1])*100).toFixed(1)+"%":"; no ranked posterior class")+".");
      else if(row.agentId==="markov")notes.push("Markov evidence: order "+(signals.orderUsed||"backoff")+", context support "+(signals.support||0)+
        "; existing Markov/PPM primitives contributed to the candidate.");
      else if(row.agentId==="pattern-echo")notes.push("Pattern evidence: "+(signals.exactCount||0)+" exact and "+(signals.fuzzyCount||0)+
        " fuzzy matches; label "+(row.patternBadge||"NAYA")+".");
      else if(row.agentId==="streak")notes.push("Sequence evidence: run length "+(signals.runLength||0)+", alternation length "+(signals.alternationLength||0)+
        (signals.staircase?" and staircase candidate "+signals.staircase:"")+(signals.mirror?" and mirror candidate "+signals.mirror:"")+".");
      else if(row.agentId==="indicator")notes.push("Indicator evidence: RSI "+(Number.isFinite(signals.rsi)?signals.rsi.toFixed(1):"—")+
        ", DEMA "+(Number.isFinite(signals.dema)?signals.dema.toFixed(2):"—")+", Bollinger z "+(Number.isFinite(signals.bollingerZ)?signals.bollingerZ.toFixed(2):"—")+
        ", MACD "+(signals.macd??"—")+".");
      else if(row.agentId==="regime")notes.push("Regime evidence: "+(signals.regime||"unclassified")+", Hurst "+(Number.isFinite(signals.hurst)?signals.hurst.toFixed(2):"—")+
        ", entropy "+(Number.isFinite(signals.entropy)?signals.entropy.toFixed(2):"—")+", autocorrelation "+(Number.isFinite(signals.autocorrelation)?signals.autocorrelation.toFixed(2):"—")+".");
      else if(row.agentId==="gap")notes.push("Gap evidence: selected-class gap score "+(Number.isFinite(signals.gaps?.[row.predicted])?signals.gaps[row.predicted].toFixed(2):"—")+".");
      else if(row.agentId==="ml")notes.push("ML evidence: "+(Array.isArray(signals.models)?signals.models.join(", "):"online classifier ensemble")+" produced the candidate.");
      else if(row.agentId==="period-math")notes.push("Period evidence: digit sum "+(signals.periodFeatures?.digitSum??"—")+", last digit "+(signals.periodFeatures?.lastDigit??"—")+
        ", parity "+(signals.periodFeatures?.parity??"—")+", mod3 "+(signals.periodFeatures?.mod3??"—")+", mod5 "+(signals.periodFeatures?.mod5??"—")+".");
      else if(row.agentId==="master"){
        const votes=Array.isArray(signals.votes)?signals.votes:[];
        const supporting=votes.filter(v=>String(v.prediction)===String(row.predicted)).map(v=>v.agentId);
        const other=votes.filter(v=>String(v.prediction)!==String(row.predicted)).map(v=>v.agentId);
        notes.push("Master vote audit: "+supporting.length+" eligible vote(s) supported "+row.predicted+" ("+supporting.join(", ")+"); "+other.length+" eligible vote(s) disagreed ("+other.join(", ")+").");
      }
      if(row.patternBadge==="NAYA")notes.push("NAYA warning: no exact prior echo was found when this candidate was generated.");
      if(row.agentId==="streak"&&signals.runLength>1&&!hit)notes.push("The observed run did not continue as the streak candidate expected.");
      if(row.agentId==="regime"&&prior?.signals?.regime&&signals.regime&&prior.signals.regime!==signals.regime)
        notes.push("Regime label changed from "+prior.signals.regime+" to "+signals.regime+" between predictions.");
      notes.push("Observed outcome "+(hit?"matched":"did not match")+" the candidate; this is a factual result, not a causal claim.");
      const postMortem={prediction:row.predicted,actual,actualNumber,outcome:hit?"HIT":"MISS",signals,notes,
        summary:notes.join(" "),learningSummary:"One fresh out-of-sample observation recorded; agent reliability and Master vote weights adapt only through accumulated baseline-adjusted evidence."};
      await persist({...row,actual,actualNumber,hit,status:hit?"HIT":"MISS",postMortem,settledAt:new Date().toISOString()});
    }
    emit({type:"SETTLED",timeframe,market,period:target,settled:matches.length});return{settled:matches.length,skipped:false};
  }
  const dailyEvaluationInFlight=new Map(),dailyEvaluationAttemptAt=new Map();
  async function dailyEvaluate({timeframe,market,history},workerUrl){
    if(!["30s","1m"].includes(timeframe)||!["BIG_SMALL","NUMBER","COLOUR"].includes(market))return{skipped:true,reason:"INVALID_SCOPE"};
    if(root.document&&root.document.hidden)return{skipped:true,reason:"TAB_HIDDEN"};
    const scope=timeframe+"|"+market,now=Date.now(),day=new Date().toISOString().slice(0,10),dayKey="wingo_agent_selection_day_v2|"+scope;
    if(dailyEvaluationInFlight.has(scope))return dailyEvaluationInFlight.get(scope);
    try{if(root.localStorage.getItem(dayKey)===day)return{skipped:true,reason:"ALREADY_SELECTED_TODAY"};}catch(_){}
    if(now-(dailyEvaluationAttemptAt.get(scope)||0)<60000)return{skipped:true,reason:"RETRY_COOLDOWN"};
    dailyEvaluationAttemptAt.set(scope,now);
    const task=(async()=>{
      if(queue.length||workers.some(slot=>slot.busy))return{skipped:true,reason:"AGENT_POOL_BUSY"};
      const workerCount=workers.length||MAX_WORKERS;
      stopWorkers();
      try{
        const sealId="HOLDOUT_SEAL|"+scope;
        const seal=await readById(sealId);
        const snapshot=seal&&Array.isArray(seal.snapshotRecords)?seal.snapshotRecords:
          (root.WingoEvaluation?root.WingoEvaluation.normalizeRecords(history):[]);
        if(snapshot.length<500)return{skipped:true,reason:"INSUFFICIENT_HISTORY",sampleSize:snapshot.length};
        if(!root.Worker)return{skipped:true,reason:"WEB_WORKERS_UNAVAILABLE"};
        const result=await new Promise(resolve=>{
          const worker=new root.Worker(workerUrl||"./engine/selection-worker.js"),id=++requestId;
          selectionWorker=worker;
          const finish=value=>{
            root.clearTimeout(timeout);worker.terminate();
            if(selectionWorker===worker)selectionWorker=null;
            if(selectionResolve===finish)selectionResolve=null;
            resolve(value);
          };
          selectionResolve=finish;
          const timeout=root.setTimeout(()=>finish({error:"SELECTION_TIMEOUT"}),45000);
          worker.onmessage=event=>finish(event.data||{});
          worker.onerror=()=>finish({error:"SELECTION_WORKER_ERROR"});
          worker.postMessage({id,type:"DAILY_EVALUATION",timeframe,market,history:snapshot,includeHoldout:!seal});
        });
        if(result.error||result.type!=="DAILY_EVALUATION")return{skipped:true,reason:result.error||"INVALID_SELECTION_RESULT"};
        const writes=[];
        if(!seal){
          writes.push({id:sealId,agentId:"__seal__",timeframe,market,evaluationSet:"HOLDOUT_SEAL",status:"SEALED",
            snapshotRecords:snapshot,signature:result.signature,cutoffs:result.cutoffs,counts:result.counts,
            createdAt:new Date().toISOString(),selected:result.selected||[]});
          (result.holdoutRows||[]).forEach(row=>writes.push({...row,id:"FINAL_HOLDOUT|"+scope+"|"+result.signature+"|"+row.agentId+"|"+row.period,
            timeframe,market,action:"SHADOW",agentStatus:row.holdoutEligible?"ACTIVE":"NO_EDGE",
            confidenceType:"MODEL_ESTIMATE_NOT_PROBABILITY_GUARANTEE",createdAt:new Date().toISOString(),settledAt:new Date().toISOString()}));
        }else{
          writes.push({...seal,selected:result.selected||[],lastSelectionAt:new Date().toISOString(),validationScores:result.validationScores||[]});
        }
        if(writes.length)await persistMany(writes);
        try{root.localStorage.setItem(dayKey,day);}catch(_){}
        emit({type:"DAILY_SELECTION_COMPLETE",timeframe,market,counts:result.counts,selected:result.selected||[],holdoutSealed:!seal});
        return{skipped:false,holdoutSealed:!seal,counts:result.counts,selected:result.selected||[],holdoutScores:result.holdoutScores||[]};
      }finally{
        if(!workers.length)create("./agent-worker.js",workerCount);
      }
    })();
    dailyEvaluationInFlight.set(scope,task);
    try{return await task;}finally{dailyEvaluationInFlight.delete(scope);}
  }
  async function dailySelect(payload,workerUrl){
    const day=new Date().toISOString().slice(0,10),key="wingo_strategy_selection_day_v1";
    try{if(root.localStorage.getItem(key)===day)return{skipped:true,reason:"ALREADY_SELECTED_TODAY"};}catch(_){}
    if(!root.Worker)return{skipped:true,reason:"WEB_WORKERS_UNAVAILABLE"};
    return new Promise(resolve=>{
      const worker=new root.Worker(workerUrl||"./engine/selection-worker.js"),id=++requestId;
      const timeout=root.setTimeout(()=>{worker.terminate();resolve({skipped:true,reason:"SELECTION_TIMEOUT"});},30000);
      worker.onmessage=event=>{root.clearTimeout(timeout);worker.terminate();const data=event.data||{};if(!data.error){try{root.localStorage.setItem(key,day);}catch(_){} }resolve(data);};
      worker.onerror=()=>{root.clearTimeout(timeout);worker.terminate();resolve({skipped:true,reason:"SELECTION_WORKER_ERROR"});};
      worker.postMessage({...payload,id,type:"SELECT_STRATEGIES"});
    });
  }
  function setPaused(value){paused=Boolean(value);if(!paused)pump();}
  if(root.document){root.document.addEventListener("visibilitychange",()=>setPaused(root.document.hidden));root.addEventListener("pagehide",()=>{stopWorkers();if(selectionResolve)selectionResolve({error:"PAGE_HIDDEN"});});}
  root.WingoAgentOrchestrator=Object.freeze({create,enqueue,settle,persist,readAll,readById,readScope,readRecent,buildPerformance,dailySelect,dailyEvaluate,setPaused,stop:stopWorkers,maxWorkers:MAX_WORKERS});
})(typeof window!=="undefined"?window:globalThis);
