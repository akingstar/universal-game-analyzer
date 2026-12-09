const assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
const root=path.resolve(__dirname,".."),context={globalThis:{}};
for(const file of ["data/wingo-data-contract.js","agent-registry.js","engine/strategy-algorithms.js","agents/pattern-match.js","agents/agent-engine.js"])vm.runInNewContext(fs.readFileSync(path.join(root,file),"utf8"),context);
const models=context.globalThis.WingoAgentModels,registry=context.globalThis.WingoAgentRegistry;
assert.equal(registry.AGENTS.length,10);
assert.equal(context.globalThis.WingoDataContract.baselineFor("VIOLET","COLOUR"),0.2);
assert.equal(context.globalThis.WingoDataContract.baselineFor("RED/VIOLET","COLOUR"),0.1);
const history=Array.from({length:240},(_,i)=>({period:String(i+1),number:(i*7+3)%10}));
const echoHistory=Array.from({length:180},(_,i)=>({period:String(i+1),number:[1,2,3,4,5,6,7,8,9,0][i%10]}));
const echoEvidence=context.globalThis.WingoPatternMatch.analyze(echoHistory,"NUMBER",5);
assert.ok(echoEvidence.sampleSize>0,"Repeated sequence should produce exact Pattern Echo evidence");
const echoPrediction=models.predict({agentId:"pattern-echo",timeframe:"30s",market:"NUMBER",period:"181",history:echoHistory,performance:{}});
assert.ok(echoPrediction.prediction===null||/^[0-9]$/.test(echoPrediction.prediction));

for(const agentId of ["frequency","markov","pattern-echo","streak","indicator","regime","gap","ml","period-math"]){
 const result=models.predict({agentId,timeframe:"30s",market:"NUMBER",period:"241",history,performance:{}});
 assert.equal(result.agentId,agentId);
 assert.equal(result.action,"SKIP","No statistically eligible OOS evidence must never predict");
 assert.equal(result.status,"NO_EDGE");
 if(agentId==="frequency"&&result.signals.posterior)assert.ok(["BETA","DIRICHLET","BETA+EVENT_BETA"].includes(result.signals.posterior.type));
 assert.ok(result.prediction===null||/^[0-9]$/.test(result.prediction));
 assert.ok(result.confidence===null||Number.isFinite(result.confidence));
}
const now=Date.now(),metrics={frequency:{sampleSize:300,wilsonLower:.57,baseline:.5,adjustedP:.001,lastSettledAt:now},markov:{sampleSize:300,wilsonLower:.57,baseline:.5,adjustedP:.001,lastSettledAt:now}};
const judge=models.judge([{agentId:"frequency",prediction:"BIG"},{agentId:"markov",prediction:"BIG"}],metrics,"BIG_SMALL",now);
assert.equal(judge.action,"PREDICT");
assert.equal(judge.prediction,"BIG");
const lowWeight=models.predict({agentId:"frequency",timeframe:"30s",market:"NUMBER",period:"242",history,performance:{}});
const highWeight=models.predict({agentId:"frequency",timeframe:"30s",market:"NUMBER",period:"242",history,performance:{frequency:{sampleSize:300,hitRate:.7,baseline:.1,lastSettledAt:Date.now()}}});
assert.ok(highWeight.signals.learningWeight>lowWeight.signals.learningWeight);
const noJudge=models.judge([{agentId:"frequency",prediction:"BIG"}],{},"BIG_SMALL",now);
assert.equal(noJudge.action,"SKIP");
const colourGap=models.predict({agentId:"gap",timeframe:"1m",market:"COLOUR",period:"242",history,performance:{}});
assert.ok(colourGap.prediction===null||["RED","GREEN","VIOLET","RED/VIOLET","GREEN/VIOLET"].includes(colourGap.prediction));
console.log("TEN AGENT ENGINE TESTS PASSED");
