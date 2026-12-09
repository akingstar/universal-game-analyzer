"use strict";

/*
 * Agent worker contract. Algorithm adapters are added in subsequent phases.
 * Until an adapter is implemented and walk-forward validated, the worker emits
 * NO_EDGE rather than manufacturing a prediction or confidence score.
 */
const implemented = Object.create(null);

function respond(job) {
  if (!job || job.type !== "PREDICT" ||
      !["30s","1m"].includes(job.timeframe) ||
      !["BIG_SMALL","NUMBER","COLOUR"].includes(job.market) ||
      !/^\\d+$/.test(String(job.period || ""))) {
    return { id:job && job.id, agentId:job && job.agentId, status:"PAUSED", reason:"INVALID_JOB" };
  }
  const adapter = implemented[job.agentId];
  if (typeof adapter !== "function") {
    return {
      id:job.id, agentId:job.agentId, timeframe:job.timeframe, market:job.market,
      period:String(job.period), prediction:null, confidence:null,
      status:"NO_EDGE", reason:"AGENT_NOT_IMPLEMENTED_OR_NOT_VALIDATED",
      signals:[], sampleSize:0
    };
  }
  return adapter(job);
}

self.addEventListener("message", event => {
  const result = respond(event.data);
  self.postMessage(result);
});
