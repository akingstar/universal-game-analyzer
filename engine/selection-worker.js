"use strict";
importScripts("./evaluation.js");
self.addEventListener("message",event=>{
  const data=event.data||{};
  if(data.type!=="SELECT_STRATEGIES"){self.postMessage({id:data.id,error:"UNKNOWN_JOB"});return;}
  try{
    const actual=new Map((Array.isArray(data.validation)?data.validation:[]).map(row=>[String(row.period),String(row.actual)]));
    const scored=self.WingoEvaluation.scoreValidationCandidates(data.strategies,actual,Number(data.baseline),{
      minSignals:Math.max(1,Number(data.minSignals)||100),
      priorStrength:Math.max(1,Number(data.priorStrength)||20),
      alpha:0.05
    });
    self.postMessage({id:data.id,type:"SELECTION_COMPLETE",selected:scored.filter(x=>x.eligible).slice(0,Math.max(20,Math.min(30,Number(data.topN)||25))),ranked:scored.slice(0,Math.max(20,Math.min(30,Number(data.topN)||25))),tested:scored.length,at:new Date().toISOString()});
  }catch(error){self.postMessage({id:data.id,error:String(error&&error.message||error)});}
});
