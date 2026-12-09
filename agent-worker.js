"use strict";
importScripts("./agent-registry.js","./data/wingo-data-contract.js","./engine/strategy-algorithms.js","./agents/pattern-match.js","./agents/agent-engine.js");
self.addEventListener("message",event=>{
 const job=event.data||{};
 if(job.type!=="PREDICT"){self.postMessage({id:job.id,status:"PAUSED",action:"SKIP",reason:"INVALID_JOB"});return;}
 try{const result=self.WingoAgentModels.predict(job);result.id=job.id;self.postMessage(result);}
 catch(error){self.postMessage({id:job.id,agentId:job.agentId,timeframe:job.timeframe,market:job.market,period:job.period,prediction:null,confidence:null,status:"PAUSED",action:"SKIP",signals:{},reason:String(error&&error.message||error)});}
});
