const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const registryContext = { globalThis:{} };
vm.runInNewContext(fs.readFileSync(path.join(root, "agent-registry.js"), "utf8"), registryContext);
const registry = registryContext.globalThis.WingoAgentRegistry;
assert.equal(registry.AGENTS.length, 10);
assert.deepEqual(Array.from(registry.MARKETS), ["BIG_SMALL","NUMBER","COLOUR"]);
assert.deepEqual(Array.from(registry.TIMEFRAMES), ["30s","1m"]);
assert.equal(registry.getAgent("master").name, "Master Agent (Judge)");
assert.equal(registry.validScope("NUMBER","30s"), true);
assert.equal(registry.validScope("NUMBER","5m"), false);
const workerContext = {
  addEventListener(name, fn){ this.handler=fn; },
  postMessage(value){ this.last=value; }
};
workerContext.self=workerContext;
workerContext.importScripts=(...files)=>files.forEach(file=>{
  const source=fs.readFileSync(path.join(root,file.replace(/^\.\//,"")),"utf8");
  vm.runInNewContext(source,workerContext);
});
vm.runInNewContext(fs.readFileSync(path.join(root, "agent-worker.js"), "utf8"), workerContext);
workerContext.handler({data:{id:1,type:"PREDICT",agentId:"frequency",timeframe:"30s",market:"NUMBER",period:"123",history:[]}});
assert.equal(workerContext.last.status, "WARMUP");
assert.equal(workerContext.last.action, "SKIP");
assert.equal(workerContext.last.prediction, null);
assert.equal(workerContext.last.confidence, null);
workerContext.handler({data:{id:2,type:"PREDICT",agentId:"frequency",timeframe:"3m",market:"NUMBER",period:"123"}});
assert.equal(workerContext.last.status, "PAUSED");
console.log("AGENT FOUNDATION TESTS PASSED");
