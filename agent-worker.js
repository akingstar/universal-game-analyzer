"use strict";
importScripts("./agent-registry.js","./data/wingo-data-contract.js","./engine/strategy-algorithms.js","./agents/pattern-match.js","./agents/agent-engine.js");
self.addEventListener("message",event=>{
 const job=event.data||{};
 try{
  if(job.type==="JUDGE"){
   if(!["30s","1m"].includes(job.timeframe)||!["BIG_SMALL","NUMBER","COLOUR"].includes(job.market)||!/^\\d+$/.test(String(job.period||""))){
    self.postMessage({id:job.id,agentId:"master",timeframe:job.timeframe,market:job.market,period:job.period,type:"MASTER_RESULT",status:"PAUSED",action:"SKIP",prediction:null,confidence:null,reason:"INVALID_JUDGE_JOB"});return;
   }
   const result=self.WingoAgentModels.judge(job.votes||[],job.performance||{},job.market,job.now||Date.now());
   self.postMessage({...result,id:job.id,type:"MASTER_RESULT",timeframe:job.timeframe,market:job.market,period:String(job.period)});
   return;
  }
  if(job.type!=="PREDICT"){
   self.postMessage({id:job.id,agentId:job.agentId,status:"PAUSED",action:"SKIP",reason:"INVALID_JOB"});return;
  }
  const result=self.WingoAgentModels.predict(job);
  self.postMessage({...result,id:job.id,type:"PREDICTION_RESULT"});
 }catch(error){
  self.postMessage({id:job.id,agentId:job.type==="JUDGE"?"master":job.agentId,timeframe:job.timeframe,market:job.market,period:job.period,
   type:job.type==="JUDGE"?"MASTER_RESULT":"PREDICTION_RESULT",prediction:null,confidence:null,status:"PAUSED",action:"SKIP",signals:{},reason:String(error&&error.message||error)});
 }
});
