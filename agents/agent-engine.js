(function(root){
"use strict";
const registry=root.WingoAgentRegistry;
const alg=root.WingoStrategyAlgorithms||{};
const ids=["frequency","markov","pattern-echo","streak","indicator","regime","gap","ml","period-math"];
const classesFor=market=>market==="NUMBER"?Array.from({length:10},(_,i)=>String(i)):market==="BIG_SMALL"?["BIG","SMALL"]:["RED","GREEN","VIOLET","RED/VIOLET","GREEN/VIOLET"];
function normalize(history){return root.WingoDataContract?root.WingoDataContract.normalizeRecords(history):[];}
function label(n,market){return root.WingoDataContract?root.WingoDataContract.actualLabel(n,market):null;}
function hit(pred,n,market){return root.WingoDataContract?root.WingoDataContract.predictionHit(pred,n,market):false;}
function baseline(pred,market){return root.WingoDataContract?root.WingoDataContract.baselineFor(pred,market):.5;}
function ranked(scores){return Object.entries(scores).filter(([,v])=>Number.isFinite(v)&&v>=0).sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]));}
function choose(scores){const x=ranked(scores);if(!x.length)return null;const total=x.reduce((s,v)=>s+v[1],0);return {prediction:x[0][0],confidence:total?x[0][1]/total:0,distribution:Object.fromEntries(x)};}
function weightedCounts(rows,market,decay=.985){
 const classes=classesFor(market),out=Object.fromEntries(classes.map(c=>[c,0]));
 rows.forEach((r,i)=>{const age=rows.length-1-i,w=Math.pow(decay,age),l=label(r.number,market);if(l in out)out[l]+=w;if(market==="COLOUR"){if(r.number===0){out.RED+=w;out.VIOLET+=w;}else if(r.number===5){out.GREEN+=w;out.VIOLET+=w;}}});
 return out;
}
function frequency(rows,market){
 const counts=weightedCounts(rows,market),classes=classesFor(market),n=rows.length,scores={};
 if(market==="BIG_SMALL"){
  const big=counts.BIG,small=counts.SMALL,total=big+small+2;
  scores.BIG=(big+1)/total;scores.SMALL=(small+1)/total;
  return {...choose(scores),posterior:{type:"BETA",alpha:big+1,beta:small+1}};
 }
 if(market==="COLOUR"){
  const red=counts.RED,green=counts.GREEN,total=red+green+2;
  scores.RED=(red+1)/total;scores.GREEN=(green+1)/total;
  scores.VIOLET=(counts.VIOLET+1)/(n+5);
  scores["RED/VIOLET"]=(counts["RED/VIOLET"]+1)/(n+10);
  scores["GREEN/VIOLET"]=(counts["GREEN/VIOLET"]+1)/(n+10);
  return {...choose(scores),posterior:{type:"BETA+EVENT_BETA",redAlpha:red+1,greenBeta:green+1,violetAlpha:counts.VIOLET+1,violetBeta:n-counts.VIOLET+4}};
 }
 const prior=.5,total=classes.reduce((s,k)=>s+counts[k]+prior,0);
 classes.forEach(k=>scores[k]=(counts[k]+prior)/total);
 return {...choose(scores),posterior:{type:"DIRICHLET",prior:.5,classes:classes.length}};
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
 const external=[alg.variableOrderMarkov&&alg.variableOrderMarkov(seq,5,2),alg.ppmContext&&alg.ppmContext(seq,5)];
 for(let order=1;order<=5;order++)if(alg.markovOrder)external.push(alg.markovOrder(seq,order,2));
 external.filter(value=>value!==null&&value!==undefined).forEach(value=>{if(value in scores)scores[value]+=.35;});
 if(!support&&!external.some(value=>value!==null&&value!==undefined))return null;
 return {...choose(scores),support,orderUsed:Math.min(5,seq.length-2),reused:["markovOrder","variableOrderMarkov","ppmContext"]};
}
function patternEcho(rows,market){
 const seq=rows.map(r=>label(r.number,market));
 if(!root.WingoPatternMatch||typeof root.WingoPatternMatch.analyze!=="function")return null;
 const votes={};let exact=0,fuzzy=0,support=0,bestN=0;
 for(let n=3;n<=8;n++){
  const result=root.WingoPatternMatch.analyze(rows,market,n);
  if(!result||!result.sampleSize)continue;
  const weight=result.exactCount>0?1:.35;
  Object.entries(result.breakdown||{}).forEach(([value,count])=>{votes[value]=(votes[value]||0)+count*weight;});
  exact+=result.exactCount||0;fuzzy+=result.fuzzyCount||0;support+=result.sampleSize;
  if(result.exactCount>0)bestN=n;
  if(alg.dtwMatch){const dtw=alg.dtwMatch(seq,n,5);if(dtw!==null&&dtw!==undefined)votes[dtw]=(votes[dtw]||0)+.2;}
 }
 const chosen=choose(votes);
 if(!chosen)return{prediction:null,confidence:null,badge:"NAYA",exactCount:0,fuzzyCount:0,support:0};
 return {...chosen,badge:exact>0?"PURANA":"NAYA",exactCount:exact,fuzzyCount:fuzzy,patternLength:bestN,support};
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
 let staircase=null,mirror=null;
 if(market==="NUMBER"&&rows.length>=3){
  const a=rows.at(-3).number,b=rows.at(-2).number,d=rows.at(-1).number;
  if(b-a===d-b&&Math.abs(d-b)===1){staircase=String((d+(d-b)+10)%10);scores[staircase]+=.3;}
  if(a===d&&a!==b){mirror=String(b);scores[mirror]+=.25;}
 }
 return {...choose(scores),runLength:run,alternationLength:alternations,staircase,mirror,support:following};
}
function indicator(rows,market){
 if(rows.length<30)return null;
 const values=rows.map(r=>r.number),mean=a=>a.reduce((s,v)=>s+v,0)/Math.max(1,a.length);
 const emaSeries=(a,p)=>{if(!a.length)return[];let v=a[0],k=2/(p+1),out=[v];for(let i=1;i<a.length;i++){v=a[i]*k+v*(1-k);out.push(v);}return out;};
 const ema=(a,p)=>emaSeries(a,p).at(-1)||0;
 const last=values.at(-1),sma5=mean(values.slice(-5)),sma14=mean(values.slice(-14));
 const series=values.slice(-40),fastSeries=emaSeries(series,9),fast=fastSeries.at(-1),slow=ema(series,21);
 const dema=2*fast-ema(fastSeries,9);
 const deltas=values.slice(-15).slice(1).map((v,i)=>v-values.slice(-15)[i]);
 const gains=deltas.filter(v=>v>0).reduce((s,v)=>s+v,0),losses=-deltas.filter(v=>v<0).reduce((s,v)=>s+v,0);
 const rsi=losses?100-100/(1+gains/losses):50;
 const last20=values.slice(-20),bbMean=mean(last20),bbStd=Math.sqrt(mean(last20.map(v=>(v-bbMean)**2))),bollingerZ=bbStd?(last-bbMean)/bbStd:0;
 const range=values.slice(-30),low=Math.min(...range),high=Math.max(...range),fib618=low+(high-low)*.618;
 const momentum=sma5-sma14+(fast-slow)*.5+(dema-fast)*.25;
 const sequence=rows.map(r=>label(r.number,market));
 const macd=alg.macdSignal&&alg.macdSignal(sequence,12,26,9);
 const autocorrelation=alg.autocorrelationLag&&alg.autocorrelationLag(sequence,1);
 if(market==="NUMBER"){
  let target=Math.round(last+momentum*.35+(bollingerZ>1.5?-.5:bollingerZ< -1.5?.5:0));
  if(Number.isFinite(fib618)&&high>low&&Math.abs(target-fib618)<1)target=Math.round(fib618);
  target=Math.max(0,Math.min(9,target));
  const scores={};classesFor(market).forEach(k=>scores[k]=Math.exp(-Math.abs(Number(k)-target)/1.8));
  [macd,autocorrelation].filter(v=>v!==null&&v!==undefined).forEach(v=>{if(v in scores)scores[v]+=.2;});
  return {...choose(scores),rsi,momentum,dema,bollingerZ,fib618,macd,autocorrelation,support:rows.length,reused:["macdSignal","autocorrelationLag"]};
 }
 const binary=rows.map(r=>market==="BIG_SMALL"?(r.number>=5?1:0):(r.number%2===0?1:0));
 const trend=ema(binary.slice(-30),8)-ema(binary.slice(-30),21);
 let one=(binary.at(-1)+trend*.7+(rsi-50)/100+(dema-last)/20)>0.5?1:0;
 if(Math.abs(momentum)<.15)one=mean(binary.slice(-10))>=.5?1:0;
 const pred=market==="BIG_SMALL"?(one?"BIG":"SMALL"):(one?"RED":"GREEN");
 const scores=Object.fromEntries(classesFor(market).map(k=>[k,k===pred?.62:k==="VIOLET"?.12:.26]));
 [macd,autocorrelation].filter(v=>v!==null&&v!==undefined).forEach(v=>{if(v in scores)scores[v]+=.2;});
 return {...choose(scores),rsi,momentum,dema,bollingerZ,fib618,macd,autocorrelation,support:rows.length,reused:["RSI","EMA","SMA","DEMA","MACD","Bollinger","Fibonacci","momentum"]};
}
function regime(rows,market){
 if(rows.length<40)return null;
 const values=rows.map(r=>r.number),recent=values.slice(-100),mean=recent.reduce((s,v)=>s+v,0)/recent.length;
 const variance=recent.reduce((s,v)=>s+(v-mean)**2,0)/recent.length,volatility=Math.sqrt(variance);
 const seq=rows.map(r=>market==="NUMBER"?r.number:(market==="BIG_SMALL"?(r.number>=5?1:0):(r.number%2===0?1:0)));
 const last=seq.at(-1),sample=seq.slice(-60),sampleMean=sample.reduce((s,v)=>s+v,0)/sample.length;
 const sampleVariance=sample.reduce((s,v)=>s+(v-sampleMean)**2,0)/sample.length;
 let covariance=0;for(let i=1;i<sample.length;i++)covariance+=(sample[i]-sampleMean)*(sample[i-1]-sampleMean);
 const autocorr=sampleVariance?covariance/((sample.length-1)*sampleVariance):0;
 const entropy=market==="NUMBER"?(()=>{const counts=Array(10).fill(0);sample.forEach(v=>counts[v]++);return -counts.reduce((s,n)=>n?s+(n/sample.length)*Math.log2(n/sample.length):s,0)/Math.log2(10);})():(()=>{const p=sampleMean;return p===0||p===1?0:-(p*Math.log2(p)+(1-p)*Math.log2(1-p));})();
 const zScore=volatility?(values.at(-1)-mean)/volatility:0;
 const centered=recent.map(v=>v-mean);let cumulative=0,cusum=0;centered.forEach(v=>{cumulative+=v;cusum=Math.max(cusum,Math.abs(cumulative));});
 let kalman=recent[0],kalmanVariance=1;recent.slice(1).forEach(obs=>{kalmanVariance+=.01;const gain=kalmanVariance/(kalmanVariance+1);kalman+=gain*(obs-kalman);kalmanVariance*=1-gain;});
 const bins=Array(10).fill(0);recent.forEach(v=>bins[v]++);const expected=recent.length/10;
 const chiSquare=bins.reduce((s,n)=>s+(n-expected)**2/Math.max(.001,expected),0);
 let mk=0;for(let i=0;i<sample.length;i++)for(let j=i+1;j<sample.length;j++)mk+=Math.sign(sample[j]-sample[i]);
 const mannKendall=mk/Math.max(1,sample.length*(sample.length-1)/2);
 const binary=sample.map(v=>v>=sampleMean?1:0);let runs=0;for(let i=0;i<binary.length;i++)if(i===0||binary[i]!==binary[i-1])runs++;
 const n1=binary.filter(v=>v===1).length,n0=binary.length-n1;
 const expectedRuns=n1&&n0?1+2*n1*n0/(n1+n0):0;
 const runVariance=n1&&n0?2*n1*n0*(2*n1*n0-n1-n0)/(((n1+n0)**2)*(n1+n0-1)):0;
 const runsZ=runVariance>0?(runs-expectedRuns)/Math.sqrt(runVariance):0;
 const lags=[1,2,3,4,5].map(lag=>alg.autocorrelationLag?alg.autocorrelationLag(seq,lag):null).filter(v=>v!==null&&v!==undefined);
 const libraryVote=lags.length?lags[0]:null;
 const returns=recent.slice(1).map((v,i)=>v-recent[i]);
 const rs=[];
 [5,10,20].forEach(window=>{if(returns.length<window)return;const part=returns.slice(-window),m=part.reduce((s,v)=>s+v,0)/part.length;let sum=0,min=0,max=0;part.forEach(v=>{sum+=v-m;min=Math.min(min,sum);max=Math.max(max,sum);});const sd=Math.sqrt(part.reduce((s,v)=>s+(v-m)**2,0)/part.length);if(sd>0)rs.push({x:Math.log(window),y:Math.log(Math.max(1e-6,(max-min)/sd))});});
 let hurst=.5;if(rs.length>=2){const mx=rs.reduce((s,p)=>s+p.x,0)/rs.length,my=rs.reduce((s,p)=>s+p.y,0)/rs.length;const den=rs.reduce((s,p)=>s+(p.x-mx)**2,0);if(den)hurst=rs.reduce((s,p)=>s+(p.x-mx)*(p.y-my),0)/den;hurst=Math.max(0,Math.min(1,hurst));}
 const regimeName=entropy>.97&&Math.abs(autocorr)<.08?"RANDOM_HIGH_ENTROPY":hurst>.6&&mannKendall>.08?"TREND":hurst<.4&&autocorr<-.08?"MEAN_REVERTING":cusum>volatility*8?"SHIFT_DETECTED":"CHOPPY";
 if(regimeName==="RANDOM_HIGH_ENTROPY"&&Math.abs(mannKendall)<.05)return null;
 const scores=Object.fromEntries(classesFor(market).map(k=>[k,0]));
 if(market==="NUMBER"){
  const target=Math.max(0,Math.min(9,Math.round(kalman+(hurst>.6?mannKendall*2:autocorr<0?-zScore*.2:0))));
  scores[String(target)]=.7;scores[String(Math.max(0,Math.min(9,target+(mannKendall>=0?1:-1))))]+=.2;
 }else{
  const trend=mannKendall>.08||autocorr>.12?last:mannKendall<-.08||autocorr<-.12?1-last:(sampleMean>=.5?1:0);
  const predicted=market==="BIG_SMALL"?(trend?"BIG":"SMALL"):(trend?"RED":"GREEN");
  scores[predicted]=.7;scores[predicted==="RED"?"GREEN":predicted==="GREEN"?"RED":"SMALL"]+=.15;
  if(market==="COLOUR")scores.VIOLET=.1;
 }
 if(libraryVote!==null&&libraryVote!==undefined&&libraryVote in scores)scores[libraryVote]+=.15;
 return {...choose(scores),entropy,autocorrelation:autocorr,hurst,kalman,volatility,cusum,chiSquare,zScore,mannKendall,runs,runsZ,regime:regimeName,support:sample.length,reused:["Hurst","entropy","Kalman","volatility","CUSUM","Chi-Square","Z-score","Mann-Kendall","runs-test","autocorrelationLag"]};
}
function gap(rows,market){
 if(!rows.length)return null;const classes=classesFor(market),scores={};
 classes.forEach(c=>{let gap=rows.length;for(let i=rows.length-1;i>=0;i--){if(hit(c,rows[i].number,market)){gap=rows.length-1-i;break;}}const expected=1/baseline(c,market);scores[c]=Math.log1p(gap)/Math.sqrt(expected);});
 return {...choose(scores),gaps:scores,support:rows.length};
}
function ml(rows,market){
 if(rows.length<40||!alg.naiveBayesProbability)return null;
 const scores={},classes=classesFor(market);
 classes.forEach(k=>{
  const seq=rows.map(r=>hit(k,r.number,market)?1:0),index=seq.length;
  const p1=alg.naiveBayesProbability(seq,index),p2=alg.decisionStumpProbability(seq,index),p3=alg.onlinePerceptronProbability(seq,index);
  const p4=alg.stackingProbability?alg.stackingProbability(seq,index):.5;
  scores[k]=(p1+p2+p3+p4)/4;
 });
 return {...choose(scores),models:["Logistic/Stacking","Naive Bayes","Decision Stump","Online Perceptron"],support:rows.length};
}
function periodMath(rows,market,targetPeriod){
 if(rows.length<20||!alg.periodCycle)return null;
 const seq=rows.map(r=>label(r.number,market)),periods=rows.map(r=>r.period),classes=classesFor(market),votes={};
 ["digitSumExact","lastDigit","parity","mod2","mod3","mod5"].forEach(mode=>{const p=alg.periodCycle(seq,periods,targetPeriod,mode);if(p!=null)votes[p]=(votes[p]||0)+1;});
 if(!Object.keys(votes).length)return null;
 const scores=Object.fromEntries(classes.map(c=>[c,votes[c]||0]));
 return {...choose(scores),periodFeatures:{digitSum:String(targetPeriod).split("").reduce((s,d)=>s+Number(d),0),lastDigit:String(targetPeriod).slice(-1),parity:Number(targetPeriod)%2?"ODD":"EVEN",mod3:Number(targetPeriod)%3,mod5:Number(targetPeriod)%5},support:Object.values(votes).reduce((s,v)=>s+v,0)};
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
 const raw=adapters[agentId](rows,market,job.period);
 if(!raw||raw.prediction==null)return {agentId,status:"NO_EDGE",action:"SKIP",prediction:null,confidence:null,sampleSize:rows.length,reason:"NO_MODEL_SIGNAL"};
 const evidence=job.performance&&job.performance[agentId]||{},priorN=Number(evidence.sampleSize)||0;
 const priorHit=Number.isFinite(Number(evidence.hitRate))?Number(evidence.hitRate):null;
 const priorBaseline=Number.isFinite(Number(evidence.baseline))?Number(evidence.baseline):baseline(raw.prediction,market);
 const priorEdge=priorHit===null?0:priorHit-priorBaseline;
 const age=Number(evidence.lastSettledAt)>0?Math.max(0,Date.now()-Number(evidence.lastSettledAt)):0;
 const freshness=Math.max(.25,Math.exp(-age/(7*86400000)));
 const learningWeight=priorN>=20?Math.max(.25,Math.min(1.5,(.5+priorEdge*4)*freshness)):.5;
 const adjustedScores={};
 Object.entries(raw.distribution||{[raw.prediction]:1}).forEach(([candidate,probability])=>{
  const p=Math.max(0,Math.min(1,Number(probability)||0)),baseRate=baseline(candidate,market);
  adjustedScores[candidate]=Math.max(.0001,baseRate+(p-baseRate)*learningWeight);
 });
 const adjusted=choose(adjustedScores)||raw,candidate=adjusted.prediction||raw.prediction;
 const base=baseline(candidate,market),eligible=baselineMetrics(agentId,market,job.performance);
 const signals={...raw,rawDistribution:raw.distribution||{},distribution:adjusted.distribution||raw.distribution,
   learningWeight,priorOosSampleSize:priorN,priorOosHitRate:priorHit,priorOosEdge:priorHit===null?null:priorEdge,freshness};
 return {agentId,timeframe:job.timeframe,market,period:String(job.period),prediction:candidate,candidate,
   confidence:adjusted.confidence??raw.confidence,confidenceType:"MODEL_ESTIMATE_NOT_PROBABILITY_GUARANTEE",
   baseline:base,status:eligible?"ACTIVE":"NO_EDGE",action:eligible?"PREDICT":"SKIP",
   reason:eligible?"WILSON_GATED_FRESH_OOS_EDGE":"EDGE_NOT_PROVEN",
   patternBadge:raw.badge||null,signals, sampleSize:rows.length};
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
