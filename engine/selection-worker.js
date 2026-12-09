"use strict";
importScripts("../agent-registry.js","../data/wingo-data-contract.js","../engine/strategy-algorithms.js","../agents/pattern-match.js","../agents/agent-engine.js","./evaluation.js");
function runDaily(data){
 const split=self.WingoEvaluation.chronologicalSplit(data.history);
 if(split.train.length<40||split.validation.length<100||split.holdout.length<100)
  return {type:"DAILY_EVALUATION",error:"INSUFFICIENT_CHRONOLOGICAL_DATA",counts:{train:split.train.length,validation:split.validation.length,holdout:split.holdout.length}};
 const market=data.market,timeframe=data.timeframe;
 if(!["30s","1m"].includes(timeframe)||!["BIG_SMALL","NUMBER","COLOUR"].includes(market))
  return {type:"DAILY_EVALUATION",error:"INVALID_SCOPE"};
 const agents=self.WingoAgentRegistry.AGENTS.filter(a=>a.id!=="master");
 const baseline=market==="NUMBER"?.1:.5;
 const actualValidation=new Map(split.validation.map(r=>[r.period,String(r.number)]));
 const candidates=agents.map(agent=>{
  const predictions=[],seen=split.train.slice();
  split.validation.forEach(target=>{
   const result=self.WingoAgentModels.predict({agentId:agent.id,timeframe,market,period:target.period,history:seen,performance:{}});
   if(result.prediction!==null&&result.prediction!==undefined)
    predictions.push({period:target.period,predicted:String(result.prediction),confidence:result.confidence,hit:self.WingoAgentModels.hit(result.prediction,target.number,market),baseline:self.WingoAgentModels.baseline(result.prediction,market)});
   seen.push(target);
  });
  return {id:agent.id,predictions};
 });
 const validationScores=self.WingoEvaluation.scoreValidationCandidates(candidates,actualValidation,baseline,{minSignals:100,priorStrength:20,alpha:.05,familySize:200});
 const ranked=validationScores.slice(0,25),holdoutActual=data.includeHoldout===false?new Map():new Map(split.holdout.map(r=>[r.period,String(r.number)]));
 const fixedHistory=split.train.concat(split.validation);
 const holdoutScores=(data.includeHoldout===false?[]:ranked).map(selected=>{
  const predictions=[];
  split.holdout.forEach(target=>{
   const result=self.WingoAgentModels.predict({agentId:selected.id,timeframe,market,period:target.period,history:fixedHistory,performance:{}});
   if(result.prediction!==null&&result.prediction!==undefined)
    predictions.push({period:target.period,predicted:String(result.prediction),confidence:result.confidence,hit:self.WingoAgentModels.hit(result.prediction,target.number,market),baseline:self.WingoAgentModels.baseline(result.prediction,market)});
  });
  return {selected,predictions,score:self.WingoEvaluation.evaluateFinalHoldout({id:selected.id,adjustedP:selected.adjustedP},predictions,holdoutActual,baseline,{minSignals:100,priorStrength:20,alpha:.05})};
 });
 if(data.includeHoldout!==false){
  const validationPerformance=Object.fromEntries(validationScores.map(x=>[x.id,{sampleSize:x.sampleSize,wilsonLower:x.wilsonLower,baseline:x.baseline,adjustedP:x.adjustedP,lastSettledAt:Date.now()}]));
  const masterPredictions=[];
  split.holdout.forEach(target=>{
   const votes=agents.map(agent=>self.WingoAgentModels.predict({agentId:agent.id,timeframe,market,period:target.period,history:fixedHistory,performance:{}}));
   const master=self.WingoAgentModels.judge(votes,validationPerformance,market,Date.now());
   if(master.prediction!==null&&master.prediction!==undefined)
    masterPredictions.push({period:target.period,predicted:String(master.prediction),confidence:master.confidence,hit:self.WingoAgentModels.hit(master.prediction,target.number,market),baseline:self.WingoAgentModels.baseline(master.prediction,market)});
  });
  holdoutScores.push({selected:{id:"master",adjustedP:0},predictions:masterPredictions,
   score:self.WingoEvaluation.evaluateFinalHoldout({id:"master",adjustedP:0},masterPredictions,holdoutActual,baseline,{minSignals:100,priorStrength:20,alpha:.05})});
 }
 const adjusted=self.WingoEvaluation.holmAdjust(holdoutScores.map(x=>({p:x.score.pValue==null?1:x.score.pValue})),200);
 const holdoutRows=[];
 holdoutScores.forEach((item,i)=>{
  const score=item.score;score.adjustedP=adjusted[i];
  score.validationAdjustedP=item.selected.adjustedP;
  score.eligible=score.sampleSize>=100&&score.wilsonLower!==null&&score.wilsonLower>score.baseline&&score.adjustedP<.05&&item.selected.adjustedP<.05;
  item.predictions.forEach(p=>holdoutRows.push({period:p.period,agentId:item.selected.id,predicted:p.predicted,actual:holdoutActual.get(p.period),hit:p.hit,baseline:p.baseline,confidence:p.confidence??null,evaluationSet:"FINAL_HOLDOUT",status:p.hit?"HIT":"MISS",validationAdjustedP:item.selected.adjustedP,holdoutAdjustedP:score.adjustedP,holdoutEligible:score.eligible}));
 });
 const signature=[timeframe,market,split.cutoffs.trainEndPeriod,split.cutoffs.validationEndPeriod,split.cutoffs.holdoutStartPeriod,split.cutoffs.holdoutEndPeriod].join("|");
 return {type:"DAILY_EVALUATION",timeframe,market,signature,counts:{train:split.train.length,validation:split.validation.length,holdout:split.holdout.length},
  cutoffs:split.cutoffs,validationScores,holdoutScores:holdoutScores.map(x=>({agentId:x.selected.id,...x.score})),holdoutRows,
  selected:ranked.filter(x=>x.sampleSize>=100).slice(0,25).map(x=>({id:x.id,validationAdjustedP:x.adjustedP,sampleSize:x.sampleSize,validationWilsonLower:x.wilsonLower}))};
}
self.addEventListener("message",event=>{
 const data=event.data||{};
 try{
  if(data.type==="DAILY_EVALUATION"){const result=runDaily(data);result.id=data.id;self.postMessage(result);return;}
  if(data.type==="SELECT_STRATEGIES"){
   const actual=new Map((Array.isArray(data.validation)?data.validation:[]).map(row=>[String(row.period),String(row.actual)]));
   const scored=self.WingoEvaluation.scoreValidationCandidates(data.strategies,actual,Number(data.baseline),{minSignals:Math.max(1,Number(data.minSignals)||100),priorStrength:20,alpha:.05,familySize:200});
   self.postMessage({id:data.id,type:"SELECTION_COMPLETE",selected:scored.filter(x=>x.eligible).slice(0,25),ranked:scored.slice(0,25),tested:scored.length,at:new Date().toISOString()});return;
  }
  self.postMessage({id:data.id,error:"UNKNOWN_JOB"});
 }catch(error){self.postMessage({id:data.id,error:String(error&&error.message||error)});}
});
