(function (root) {
  "use strict";
  const DEFAULTS = Object.freeze({ train:0.6, validation:0.2, holdout:0.2, minSignals:100, priorStrength:20, alpha:0.05, familySize:200 });
  const finite = n => Number.isFinite(Number(n));
  function canonicalPeriod(value) {
    const s=String(value==null?"":value).trim();
    if(!/^\d+$/.test(s)) return "";
    try{return BigInt(s).toString();}catch(_){return "";}
  }
  function normalizeRecords(records) {
    const byPeriod=new Map(), conflicts=new Set();
    (Array.isArray(records)?records:[]).forEach(row=>{
      const period=canonicalPeriod(row&&row.period), number=Number(row&&row.number);
      if(!period||!Number.isInteger(number)||number<0||number>9) return;
      if(byPeriod.has(period)&&Number(byPeriod.get(period).number)!==number){conflicts.add(period);return;}
      if(!byPeriod.has(period)) byPeriod.set(period,{...row,period,number});
    });
    conflicts.forEach(period=>byPeriod.delete(period));
    return [...byPeriod.values()].sort((a,b)=>BigInt(a.period)<BigInt(b.period)?-1:BigInt(a.period)>BigInt(b.period)?1:0);
  }
  function chronologicalSplit(records, options={}) {
    const cfg={...DEFAULTS,...options}, rows=normalizeRecords(records);
    const trainEnd=Math.floor(rows.length*cfg.train);
    const validationEnd=trainEnd+Math.floor(rows.length*cfg.validation);
    return Object.freeze({
      total:rows.length,
      train:Object.freeze(rows.slice(0,trainEnd)),
      validation:Object.freeze(rows.slice(trainEnd,validationEnd)),
      holdout:Object.freeze(rows.slice(validationEnd)),
      cutoffs:Object.freeze({
        trainEndPeriod:rows[trainEnd-1]?.period||null,
        validationEndPeriod:rows[validationEnd-1]?.period||null,
        holdoutStartPeriod:rows[validationEnd]?.period||null,
        holdoutEndPeriod:rows[rows.length-1]?.period||null
      })
    });
  }
  function wilson(successes,total,z=1.959963984540054) {
    if(!Number.isFinite(successes)||!Number.isFinite(total)||total<=0||successes<0||successes>total)return {lower:null,upper:null};
    const p=successes/total,z2=z*z,d=1+z2/total,c=p+z2/(2*total),m=z*Math.sqrt((p*(1-p)+z2/(4*total))/total);
    return {lower:Math.max(0,(c-m)/d),upper:Math.min(1,(c+m)/d)};
  }
  function logGamma(z) {
    const p=[676.5203681218851,-1259.1392167224028,771.32342877765313,-176.61502916214059,12.507343278686905,-0.13857109526572012,9.9843695780195716e-6,1.5056327351493116e-7];
    if(z<0.5)return Math.log(Math.PI)-Math.log(Math.sin(Math.PI*z))-logGamma(1-z);
    z-=1;let x=0.99999999999980993;
    for(let i=0;i<p.length;i++)x+=p[i]/(z+i+1);
    const t=z+p.length-0.5;
    return 0.5*Math.log(2*Math.PI)+(z+0.5)*Math.log(t)-t+Math.log(x);
  }
  function binomialTail(successes,total,baseline) {
    if(!Number.isInteger(successes)||!Number.isInteger(total)||total<=0||!finite(baseline)||baseline<0||baseline>1)return null;
    if(successes<=total*baseline)return 1;
    const p=baseline, logs=[];
    for(let k=successes;k<=total;k++) {
      const logC=logGamma(total+1)-logGamma(k+1)-logGamma(total-k+1);
      logs.push(logC+(k? k*Math.log(Math.max(p,1e-300)):0)+(total-k? (total-k)*Math.log(Math.max(1-p,1e-300)):0));
    }
    const max=Math.max(...logs);
    return Math.min(1,Math.exp(max)*logs.reduce((sum,x)=>sum+Math.exp(x-max),0));
  }
  function holmAdjust(items, familySize) {
    const sorted=items.map((x,i)=>({i,p:Math.max(0,Math.min(1,Number(x.p)))})).sort((a,b)=>a.p-b.p);
    const out=new Array(items.length);let running=0,m=Math.max(sorted.length,Number(familySize)||sorted.length);
    sorted.forEach((x,rank)=>{running=Math.max(running,Math.min(1,(m-rank)*x.p));out[x.i]=running;});
    return out;
  }
  function poissonBinomialTail(successes, probabilities) {
    const probs=(Array.isArray(probabilities)?probabilities:[]).filter(p=>Number.isFinite(Number(p))).map(p=>Math.max(0,Math.min(1,Number(p))));
    if(!probs.length)return null;
    if(probs.length>1200)return binomialTail(successes,probs.length,probs.reduce((s,p)=>s+p,0)/probs.length);
    const dp=new Array(probs.length+1).fill(0);dp[0]=1;let used=0;
    probs.forEach(p=>{used++;for(let k=used;k>=0;k--){dp[k]=(k<=used-1?dp[k]*(1-p):0)+(k>0?dp[k-1]*p:0);}});
    return Math.min(1,dp.slice(Math.max(0,successes)).reduce((s,p)=>s+p,0));
  }
  function score(rows, baseline, options={}) {
    const cfg={...DEFAULTS,...options};
    const valid=(Array.isArray(rows)?rows:[]).filter(x=>x&&(typeof x.hit==="boolean"||(x.predicted!==null&&x.predicted!==undefined&&x.actual!==null&&x.actual!==undefined)));
    const wins=valid.reduce((n,x)=>n+((typeof x.hit==="boolean"?x.hit:String(x.predicted)===String(x.actual))?1:0),0),n=valid.length;
    const interval=wilson(wins,n);
    const baselineValues=valid.map((row,i)=>row.baseline!==null&&row.baseline!==undefined&&Number.isFinite(Number(row.baseline))?Number(row.baseline):(Array.isArray(baseline)?Number(baseline[i]):Number(baseline)));
    const baselineMean=baselineValues.length?baselineValues.reduce((s,p)=>s+Math.max(0,Math.min(1,p)),0)/baselineValues.length:(Array.isArray(baseline)?0.5:Number(baseline));
    const prior=cfg.priorStrength, shrunk=n?(wins+prior*baselineMean)/(n+prior):baselineMean;
    return {sampleSize:n,wins,losses:n-wins,hitRate:n?wins/n:null,shrunkHitRate:shrunk,
      baseline:baselineMean,edge:n?wins/n-baselineMean:null,wilsonLower:interval.lower,wilsonUpper:interval.upper,
      pValue:Array.isArray(baseline)?poissonBinomialTail(wins,baselineValues):binomialTail(wins,n,baselineMean),adjustedP:null,eligible:false};
  }
  function scoreValidationCandidates(candidates, actualByPeriod, baseline, options={}) {
    const actual=actualByPeriod instanceof Map?actualByPeriod:new Map(Object.entries(actualByPeriod||{}));
    const scored=(Array.isArray(candidates)?candidates:[]).map(candidate=>{
      const rows=(Array.isArray(candidate.predictions)?candidate.predictions:[]).map(p=>({predicted:p.predicted,actual:actual.get(String(p.period)),hit:p.hit,baseline:p.baseline})).filter(x=>x.actual!==undefined);
      const priors=rows.some(x=>Number.isFinite(Number(x.baseline)))?rows.map(x=>x.baseline):baseline;
      return {id:String(candidate.id),...score(rows,priors,options)};
    });
    const adjusted=holmAdjust(scored.map(x=>({p:x.pValue==null?1:x.pValue})),options.familySize||DEFAULTS.familySize);
    scored.forEach((x,i)=>{x.adjustedP=adjusted[i];x.eligible=x.sampleSize>=(options.minSignals||DEFAULTS.minSignals)&&x.wilsonLower!==null&&x.wilsonLower>x.baseline&&x.adjustedP<(options.alpha||DEFAULTS.alpha);});
    return scored.sort((a,b)=>(Number(b.eligible)-Number(a.eligible))||((b.wilsonLower??-1)-(a.wilsonLower??-1))||((b.shrunkHitRate??0)-(a.shrunkHitRate??0)));
  }
  function evaluateFinalHoldout(selected, holdoutPredictions, actualByPeriod, baseline, options={}) {
    const actual=actualByPeriod instanceof Map?actualByPeriod:new Map(Object.entries(actualByPeriod||{}));
    const predictions=Array.isArray(holdoutPredictions)?holdoutPredictions:[];
    const rows=predictions.map(p=>({predicted:p.predicted,actual:actual.get(String(p.period)),hit:p.hit,baseline:p.baseline,period:String(p.period)})).filter(x=>x.actual!==undefined);
    const result=score(rows,rows.some(x=>Number.isFinite(Number(x.baseline)))?rows.map(x=>x.baseline):baseline,options);
    result.dataset="FINAL_HOLDOUT";
    result.strategyId=String(selected&&selected.id||"");
    result.holdoutStart=rows[0]?.period||null;
    result.holdoutEnd=rows[rows.length-1]?.period||null;
    result.multipleTestingCorrected=selected&&Number.isFinite(selected.adjustedP)?selected.adjustedP:null;
    result.eligible=result.sampleSize>=(options.minSignals||DEFAULTS.minSignals)&&result.wilsonLower!==null&&result.wilsonLower>result.baseline&&result.multipleTestingCorrected!==null&&result.multipleTestingCorrected<(options.alpha||DEFAULTS.alpha);
    return result;
  }
  function selectQualified(candidates, limit=25) {
    const count=Math.max(0,Math.min(30,Math.floor(Number(limit)||25)));
    return (Array.isArray(candidates)?candidates:[]).filter(item=>item&&item.eligible===true).slice(0,count);
  }
  function rolling(rows, limit=100, baseline=0.5, windowSize=20) {
    const valid=(Array.isArray(rows)?rows:[]).filter(x=>x&&typeof x.hit==="boolean").slice(-Math.max(1,limit));
    return valid.map((row,i,arr)=>{
      const sample=arr.slice(Math.max(0,i-Math.max(1,windowSize)+1),i+1);
      const hits=sample.filter(x=>x.hit).length;
      const bases=sample.map(x=>Number(x.baseline)).filter(Number.isFinite);
      const base=bases.length?bases.reduce((sum,value)=>sum+value,0)/bases.length:baseline;
      return {index:i+1,hitRate:hits/sample.length,baseline:base};
    });
  }
  function agentWeight(metrics, baseline, now=Date.now()) {
    if(!metrics||metrics.wilsonLower===null||metrics.wilsonLower<=baseline||metrics.adjustedP===null||metrics.adjustedP>=0.05)return 0;
    const n=Math.max(0,Number(metrics.sampleSize)||0),freshAt=Number(metrics.lastSettledAt)||0;
    const freshness=freshAt>0?Math.exp(-Math.max(0,now-freshAt)/(7*86400000)):0;
    return Math.max(0,(n/(n+100))*((metrics.wilsonLower-baseline)/(1-baseline))*freshness);
  }
  root.WingoEvaluation=Object.freeze({DEFAULTS,normalizeRecords,chronologicalSplit,wilson,binomialTail,holmAdjust,poissonBinomialTail,score,scoreValidationCandidates,evaluateFinalHoldout,selectQualified,rolling,agentWeight});
})(typeof self!=="undefined"?self:globalThis);
