(function(root){
"use strict";
const registry=root.WingoAgentRegistry;
const alg=root.WingoStrategyAlgorithms||{};
const ids=["frequency","markov","pattern-echo","streak","indicator","regime","gap","ml","period-math"];
const classesFor=market=>market==="NUMBER"?Array.from({length:10},(_,i)=>String(i)):market==="BIG_SMALL"?["BIG","SMALL"]:["RED","GREEN","VIOLET"];
function periodOf(row){const s=String(row&&row.period||"");return /^\d+$/.test(s)?s:"";}
function numberOf(row){const n=Number(row&&row.number);return Number.isInteger(n)&&n>=0&&n<=9?n:null;}
function normalize(history){
 const by=new Map();
 (Array.isArray(history)?history:[]).forEach(r=>{const p=periodOf(r),n=numberOf(r);if(!p||n===null)return;const k=BigInt(p).toString();if(!by.has(k))by.set(k,{period:k,number:n});});
 return [...by.values()].sort((a,b)=>BigInt(a.period)<BigInt(b.period)?-1:BigInt(a.period)>BigInt(b.period)?1:0);
}
function label(n,market){if(market==="NUMBER")return String(n);if(market==="BIG_SMALL")return n>=5?"BIG":"SMALL";return n%2===0?"RED":"GREEN";}
function hit(pred,n,market){if(pred==null)return false;if(market==="NUMBER")return Number(pred)===n;if(market==="BIG_SMALL")return pred===(n>=5?"BIG":"SMALL");if(pred==="VIOLET")return n===0||n===5;if(pred==="RED")return n%2===0;return pred==="GREEN"&&n%2===1;}
function baseline(pred,market){if(market==="NUMBER")return .1;if(market==="BIG_SMALL")return .5;return pred==="VIOLET"?.2:.5;}
function ranked(scores){return Object.entries(scores).filter(([,v])=>Number.isFinite(v)&&v>=0).sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]));}
function choose(scores){const x=ranked(scores);if(!x.length)return null;const total=x.reduce((s,v)=>s+v[1],0);return {prediction:x[0][0],confidence:total?x[0][1]/total:0,distribution:Object.fromEntries(x)};}
function weightedCounts(rows,market,decay=.985){
 const classes=classesFor(market),out=Object.fromEntries(classes.map(c=>[c,0]));
 rows.forEach((r,i)=>{const age=rows.length-1-i,w=Math.pow(decay,age),l=label(r.number,market);out[l]+=w;if(market==="COLOUR"&&(r.number===0||r.number===5))out.VIOLET+=w;});
 return out;
}
function frequency(rows,market){
 const counts=weightedCounts(rows,market),classes=classesFor(market),n=rows.length;
 const priors=Object.fromEntries(classes.map(c=>[c,market==="NUMBER"?.5:market==="BIG_SMALL"?1: c==="VIOLET"?.5:1]));
 const scores={};classes.forEach(c=>scores[c]=(counts[c]+priors[c])/(n+classes.reduce((s,k)=>s+priors[k],0)));
 return choose(scores);
}
function markov(rows,market){
 const seq=rows.map(r=>label(r.number,market)),classes=classesFor(market),scores=Object.fromEntries(classes.map(c=>[c,0]));
 let support=0;
 for(let order=Math.min(5,seq.length-2);order>=1;order--){
  const key=seq.slice(-order).join("|"),counts={};
  for(let i=0;i+order<seq.length;i++)if(seq.slice(i,i+order).join("|")===key){const next=seq[i+order];counts[next]=(counts[next]||0)+1;}
  const total=Object.values(counts).reduce((a,b)=>a+b,0);if(!total)continue;
  support+=total;const weight=1/(order*order);
  Object.entries(counts).forEach(([k,v])=>{if(k in scores)scores[k]+=weight*v/(total+classes.length);});
 }
 if(market==="COLOUR"){const violet=frequency(rows,market);scores.VIOLET+=violet?.distribution?.VIOLET||0;}
 if(!support)return null;
 return {...choose(scores),support,orderUsed:Math.min(5,seq.length-2)};
}
function patternEcho(rows,market){
 const seq=rows.map(r=>label(r.number,market));let votes={},exact=0,fuzzy=0,bestN=0;
 for(let n=3;n<=8;n++){
  if(seq.length<n+2)continue;
  const target=seq.slice(-n);
  for(let i=0;i+n<seq.length-1;i++){
   const candidate=seq.slice(i,i+n);let dist=0;
   for(let j=0;j<n;j++)if(candidate[j]!==target[j])dist++;
   if(dist===0){exact++;const next=seq[i+n];votes[next]=(votes[next]||0)+1;bestN=n;}
   else if(dist===1){fuzzy++;const next=seq[i+n];votes[next]=(votes[next]||0)+.35;}
  }
 }
 const result=choose(votes);if(!result)return {prediction:null,confidence:null,badge:"NAYA",exactCount:0,fuzzyCount:fuzzy,support:0};
 return {...result,badge:exact?"PURANA":"NAYA",exactCount:exact,fuzzyCount:fuzzy,patternLength:bestN,support:exact+fuzzy};
}
function streak(rows,market){
 const seq=rows.map(r=>label(r.number,market));if(seq.length<5)return null;
 const last=seq.at(-1);let run=1;for(let i=seq.length-2;i>=0&&seq[i]===last;i--)run++;
 const counts={};let following=0;
 for(let i=1;i<seq.length;i++)if(seq[i-1]===last){const next=seq[i];counts[next]=(counts[next]||0)+1;following++;}
 const scores=Object.fromEntries(classesFor(market).map(c=>[c,0]));
 if(following)Object.entries(counts).forEach(([k,v])=>scores[k]=v/following);
 if(run>=2){const others=Object.keys(scores).filter(k=>k!==last);if(others.length){scores[last]*=1/Math.sqrt(run);others.forEach(k=>scores[k]+=Math.min(.25,run*.025)/others.length);}}
 let alternations=0;for(let i=seq.length-1;i>0&&seq[i]!==seq[i-1];i--)alternations++;
 if(alternations>=3){const candidate=seq.at(-2);scores[candidate]=(scores[candidate]||0)+.15;}
 return {...choose(scores),runLength:run,alternationLength:alternations,support:following};
}
function indicator(rows,market){
 if(rows.length<20)return null;
 const values=rows.map(r=>r.number),mean=a=>a.reduce((s,v)=>s+v,0)/Math.max(1,a.length);
 const last=values.at(-1),sma5=mean(values.slice(-5)),sma14=mean(values.slice(-14));
 const ema=(a,p)=>{let v=a[0],k=2/(p+1);for(let i=1;i<a.length;i++)v=a[i]*k+v*(1-k);return v;};
 const fast=ema(values.slice(-30),9),slow=ema(values.slice(-30),21);
 const deltas=values.slice(-15).slice(1).map((v,i)=>v-values.slice(-15)[i]);
 const gains=deltas.filter(v=>v>0).reduce((s,v)=>s+v,0),losses=-deltas.filter(v=>v<0).reduce((s,v)=>s+v,0);
 const rsi=losses?100-100/(1+gains/losses):50;
 const momentum=sma5-sma14+(fast-slow)*.5;
 if(market==="NUMBER"){const target=Math.max(0,Math.min(9,Math.round(last+momentum*.35)));const scores={};classesFor(market).forEach(c=>scores[c]=Math.exp(-Math.abs(Number(c)-target)/1.8));return {...choose(scores),rsi,momentum,support:rows.length};}
 const binary=rows.map(r=>market==="BIG_SMALL"?(r.number>=5?1:0):(r.number%2===0?1:0));
 const trend=ema(binary.slice(-30),8)-ema(binary.slice(-30),21);
 let one=(binary.at(-1)+trend*.7+(rsi-50)/100)>0.5?1:0;
 if(Math.abs(momentum)<.15)one=mean(binary.slice(-10))>=.5?1:0;
 const pred=market==="BIG_SMALL"?(one?"BIG":"SMALL"):(one?"RED":"GREEN");
 const scores=Object.fromEntries(classesFor(market).map(c=>[c,c===pred?.62:c==="VIOLET"?.12:.26]));
 return {...choose(scores),rsi,momentum,support:rows.length};
}
function regime(rows,market){
 if(rows.length<30)return null;
 const seq=rows.map(r=>market==="NUMBER"?r.number:(market==="BIG_SMALL"?(r.number>=5?1:0):(r.number%2===0?1:0)));
 const last=seq.at(-1),recent=seq.slice(-50),mean=recent.reduce((s,v)=>s+v,0)/recent.length;
 const variance=recent.reduce((s,v)=>s+(v-mean)**2,0)/recent.length;
 let cov=0;for(let i=1;i<recent.length;i++)cov+=(recent[i]-mean)*(recent[i-1]-mean);
 const autocorr=variance?cov/((recent.length-1)*variance):0;
 const entropy=market==="NUMBER"?(()=>{const c=Array(10).fill(0);recent.forEach(v=>c[v]++);return -c.reduce((s,n)=>n?s+(n/recent.length)*Math.log2(n/recent.length):s,0)/Math.log2(10);})():(()=>{const p=mean;return p===0||p===1?0:-(p*Math.log2(p)+(1-p)*Math.log2(1-p));})();
 if(entropy>.96&&Math.abs(autocorr)<.08)return null;
 const scores=Object.fromEntries(classesFor(market).map(c=>[c,0]));
 if(market==="NUMBER"){scores[String(Math.round(mean))]=.6;scores[String(Math.max(0,Math.min(9,Math.round(mean+(autocorr>0?last-mean:0)))))]+=.4;}
 else {const trend=autocorr>.08?last:autocorr<-.08?1-last:(mean>=.5?1:0);const pred=market==="BIG_SMALL"?(trend?"BIG":"SMALL"):(trend?"RED":"GREEN");scores[pred]=.8;scores[pred==="RED"?"GREEN":pred==="GREEN"?"RED":"SMALL"]+=.1;scores.VIOLET=.1;}
 return {...choose(scores),entropy,autocorrelation:autocorr,regime:Math.abs(autocorr)>.2?"TREND":"CHOPPY",support:recent.length};
}
function gap(rows,market){
 if(!rows.length)return null;const classes=classesFor(market),scores={};
 classes.forEach(c=>{let gap=rows.length;for(let i=rows.length-1;i>=0;i--){if(hit(c,rows[i].number,market)){gap=rows.length-1-i;break;}}const expected=1/baseline(c,market);scores[c]=Math.log1p(gap)/Math.sqrt(expected);});
 return {...choose(scores),gaps:scores,support:rows.length};
}
function ml(rows,market){
 if(rows.length<40||!alg.naiveBayesProbability)return null;
 const scores={};const classes=classesFor(market);
 classes.forEach(c=>{
  const seq=rows.map(r=>hit(c,r.number,market)?1:0);
  const p1=alg.naiveBayesProbability(seq,seq.length),p2=alg.decisionStumpProbability(seq,seq.length),p3=alg.onlinePerceptronProbability(seq,seq.length);
  scores[c]=(p1+p2+p3)/3;
 });
 return {...choose(scores),models:["Naive Bayes","Decision Stump","Online Perceptron"],support:rows.length};
}
function periodMath(rows,market,targetPeriod){
 if(rows.length<20||!alg.periodCycle)return null;
 const seq=rows.map(r=>label(r.number,market)),periods=rows.map(r=>r.period),classes=classesFor(market),votes={};
 ["digitSum","lastDigit","parity"].forEach(mode=>{const p=alg.periodCycle(seq,periods,targetPeriod,mode);if(p!=null)votes[p]=(votes[p]||0)+1;});
 if(!Object.keys(votes).length)return null;
 const scores=Object.fromEntries(classes.map(c=>[c,votes[c]||0]));
 return {...choose(scores),periodFeatures:{digitSum:String(targetPeriod).split("").reduce((s,d)=>s+Number(d),0),lastDigit:String(targetPeriod).slice(-1),parity:Number(String(targetPeriod).slice(-1))%2?"ODD":"EVEN"},support:Object.values(votes).reduce((s,v)=>s+v,0)};
}
function baselineMetrics(agentId,market,performance){
 const p=performance&&performance[agentId];if(!p)return false;
 return Number(p.sampleSize)>=100&&Number.isFinite(p.wilsonLower)&&p.wilsonLower>Number(p.baseline)&&Number.isFinite(p.adjustedP)&&p.adjustedP<.05;
}
const adapters={frequency,markov,"pattern-echo":patternEcho,streak,indicator,regime,gap,ml,"period-math":periodMath};
function predict(job){
 const rows=normalize(job.history),market=job.market,agentId=job.agentId;
 if(!registry||!registry.validScope(market,job.timeframe)||!adapters[agentId])return {agentId,status:"PAUSED",action:"SKIP",reason:"INVALID_SCOPE_OR_AGENT"};
 if(rows.length<20)return {agentId,status:"WARMUP",action:"SKIP",prediction:null,confidence:null,sampleSize:rows.length,reason:"INSUFFICIENT_HISTORY"};
 const raw=adapters[agentId](rows,market,job.period),candidate=raw&&raw.prediction;
 if(candidate==null)return {agentId,status:"NO_EDGE",action:"SKIP",prediction:null,confidence:null,sampleSize:rows.length,reason:"NO_MODEL_SIGNAL"};
 const base=baseline(candidate,market),eligible=baselineMetrics(agentId,market,job.performance);
 return {agentId,timeframe:job.timeframe,market,period:String(job.period),prediction:candidate,candidate,
   confidence:raw.confidence,confidenceType:"MODEL_ESTIMATE_NOT_PROBABILITY_GUARANTEE",
   baseline:base,status:eligible?"ACTIVE":"NO_EDGE",action:eligible?"PREDICT":"SKIP",
   reason:eligible?"HOLDOUT_AND_FRESH_OOS_GATE_PASSED":"EDGE_NOT_PROVEN",
   patternBadge:raw.badge||null,signals:raw, sampleSize:rows.length};
}
function judge(votes,performance,market,now){
 const valid=(Array.isArray(votes)?votes:[]).filter(v=>v&&v.prediction!=null&&baselineMetrics(v.agentId,market,performance));
 const weights={};valid.forEach(v=>{const p=performance[v.agentId],n=Number(p.sampleSize)||0,edge=Math.max(0,Number(p.wilsonLower)-Number(p.baseline)),age=Math.max(0,now-(Number(p.lastSettledAt)||0)),fresh=Math.exp(-age/(7*86400000));weights[v.agentId]=(n/(n+100))*edge/Math.max(.001,1-Number(p.baseline))*fresh;});
 const scores={};valid.forEach(v=>{scores[v.prediction]=(scores[v.prediction]||0)+(weights[v.agentId]||0);});
 const best=ranked(scores)[0],total=Object.values(scores).reduce((s,v)=>s+v,0);
 if(!best||!total||best[1]/total<.6)return {agentId:"master",prediction:null,confidence:null,status:"NO_EDGE",action:"SKIP",reason:"NO_STATISTICALLY_ELIGIBLE_CONSENSUS",votes:valid.length,weights};
 return {agentId:"master",prediction:best[0],confidence:best[1]/total,status:"ACTIVE",action:"PREDICT",reason:"WILSON_GATED_WEIGHTED_CONSENSUS",votes:valid.length,weights};
}
root.WingoAgentModels=Object.freeze({normalize,classesFor,label,hit,baseline,predict,judge,adapters});
})(typeof self!=="undefined"?self:globalThis);
