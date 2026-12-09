(function(root){
"use strict";
const registry=root.WingoAgentRegistry,orchestrator=root.WingoAgentOrchestrator,evaluation=root.WingoEvaluation;
if(!root.document||!registry||!orchestrator)return;
const $=id=>root.document.getElementById(id);
const esc=value=>String(value==null?"—":value).replace(/[&<>"']/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
let selectedAgent="frequency",detailStatusFilter="",scope={timeframe:"30s",market:"BIG_SMALL"},cachedRows=[],lastStats=[],liveMetricsCache={};
function fallbackBaseline(market){return market==="NUMBER"?.1:.5;}
function holdoutStats(rows){
 const stats=registry.AGENTS.map(agent=>{
  const own=rows.filter(r=>r.agentId===agent.id&&r.timeframe===scope.timeframe&&r.market===scope.market&&r.evaluationSet==="FINAL_HOLDOUT"&&(r.status==="HIT"||r.status==="MISS")).sort((a,b)=>BigInt(a.period)<BigInt(b.period)?-1:1).slice(-1200);
  const score=evaluation?evaluation.score(own.map(r=>({hit:r.hit===true,baseline:r.baseline})),own.length?own.map(r=>r.baseline??fallbackBaseline(scope.market)):fallbackBaseline(scope.market)):null;
  return{id:agent.id,name:agent.name,rows:own,score};
 });
 const adjusted=evaluation?evaluation.holmAdjust(stats.map(s=>({p:s.score?.pValue??1})),200):stats.map(()=>1);
 stats.forEach((s,i)=>{
  if(!s.score)return;
  s.score.adjustedP=adjusted[i];
  const validationPassed=s.rows.length>0&&s.rows.every(row=>Number(row.validationAdjustedP)<.05);
  s.score.eligible=s.score.sampleSize>=100&&s.score.wilsonLower!==null&&s.score.wilsonLower>s.score.baseline&&adjusted[i]<.05&&validationPassed;
 });
 return stats;
}
function streakSummary(rows){
 const ordered=rows.slice().sort((a,b)=>BigInt(a.period)<BigInt(b.period)?-1:1);
 let bestWin=0,worstMiss=0,run=0,last=null;
 ordered.forEach(row=>{const hit=row.hit===true;if(hit===last)run++;else run=1;last=hit;if(hit)bestWin=Math.max(bestWin,run);else worstMiss=Math.max(worstMiss,run);});
 let current=0,currentHit=null;
 if(ordered.length){currentHit=ordered[ordered.length-1].hit===true;for(let i=ordered.length-1;i>=0&&((ordered[i].hit===true)===currentHit);i--)current++;}
 return{current,currentHit,bestWin,worstMiss};
}
function rollingChart(rows,baseline){
 const data=evaluation?evaluation.rolling(rows.map(r=>({hit:r.hit===true,baseline:r.baseline})),100,baseline):[];
 if(!data.length)return '<div class="py-8 text-center text-[10px] text-slate-500">FINAL HOLDOUT NOT SCORED · NEED 100+ SETTLED SAMPLES</div>';
 const width=600,height=150,pad=12;
 const points=data.map((d,i)=>(pad+i*(width-2*pad)/Math.max(1,data.length-1))+","+(height-pad-d.hitRate*(height-2*pad))).join(" ");
 const baselinePoints=data.map((d,i)=>(pad+i*(width-2*pad)/Math.max(1,data.length-1))+","+(height-pad-d.baseline*(height-2*pad))).join(" ");
 return '<svg viewBox="0 0 '+width+' '+height+'" role="img" aria-label="Rolling final holdout hit rate and per-window random baseline" class="h-36 w-full"><polyline fill="none" stroke="#f59e0b" stroke-dasharray="5 4" stroke-width="2" points="'+baselinePoints+'"/><polyline fill="none" stroke="#34d399" stroke-width="2.5" points="'+points+'"/><text x="'+pad+'" y="12" fill="#94a3b8" font-size="10">FINAL HOLDOUT · LAST '+data.length+'</text><text x="'+(width-pad)+'" y="12" text-anchor="end" fill="#fbbf24" font-size="10">BASELINE '+(baseline*100).toFixed(1)+'% AVG</text></svg>';
}
function renderLeaderboard(live){
 const host=$("agentLeaderboard");if(!host)return;host.replaceChildren();
 const stats=lastStats;
 stats.forEach(item=>{
  const p=live[item.id],active=Boolean(p&&p.sampleSize>=100&&p.wilsonLower!==null&&p.wilsonLower>p.baseline&&p.adjustedP<.05),paused=Boolean(root.document.hidden);
  const rate=item.score&&item.score.sampleSize?item.score.hitRate:null;
  const button=root.document.createElement("button");button.type="button";
  button.className="min-w-0 rounded-lg border border-emerald-900 bg-slate-950 p-2 text-left hover:border-cyan-500";
  const title=root.document.createElement("span");title.className="block truncate text-[10px] font-bold text-emerald-300";title.textContent=item.name;
  const state=root.document.createElement("span");state.className="mt-1 block text-[9px] "+(active?"text-emerald-300":"text-amber-300");state.textContent=paused?"PAUSED":active?"ACTIVE · PREDICT":"NO EDGE · SKIP";
  const metric=root.document.createElement("span");metric.className="mt-1 block text-[9px] text-slate-500";metric.textContent="RAW "+(rate===null?"—":(rate*100).toFixed(1)+"%")+" · SHRUNK "+(item.score?.shrunkHitRate==null?"—":(item.score.shrunkHitRate*100).toFixed(1)+"%")+" · n="+(item.score?.sampleSize||0);
  button.append(title,state,metric);button.addEventListener("click",()=>openAgent(item.id));host.appendChild(button);
 });
 const status=$("agentSystemStatus");
 if(status){const active=Object.values(live).filter(p=>p.sampleSize>=100&&p.wilsonLower!==null&&p.wilsonLower>p.baseline&&p.adjustedP<.05).length;status.textContent=active+" LIVE OOS QUALIFIED · ACCURACY DISPLAY = HOLDOUT";}
 const top=$("agentTopThree");
 const qualified=stats.filter(s=>s.score?.eligible).sort((a,b)=>(b.score.shrunkHitRate||0)-(a.score.shrunkHitRate||0)).slice(0,3);
 if(top)top.textContent=qualified.length?qualified.map(s=>s.name+" "+(s.score.shrunkHitRate*100).toFixed(1)+"% shrunk").join(" · "):"No statistically verified holdout edge yet";
}
function openAgent(id){
 selectedAgent=id;const agent=registry.getAgent(id),host=$("agentDetail");if(!agent||!host)return;
 const rows=cachedRows.filter(r=>r.agentId===id&&r.timeframe===scope.timeframe&&r.market===scope.market);
 const hold=rows.filter(r=>r.evaluationSet==="FINAL_HOLDOUT"&&(r.status==="HIT"||r.status==="MISS")).sort((a,b)=>BigInt(a.period)<BigInt(b.period)?-1:1);
 const baseline=hold.length?hold.reduce((s,r)=>s+(Number(r.baseline)||fallbackBaseline(scope.market)),0)/hold.length:fallbackBaseline(scope.market);
 const hits=hold.filter(r=>r.hit===true).length,misses=hold.length-hits,rate=hold.length?hits/hold.length:null;
 const stat=lastStats.find(s=>s.id===id),metrics=stat&&stat.score,liveMetric=liveMetricsCache[id],active=Boolean(liveMetric&&liveMetric.sampleSize>=100&&liveMetric.wilsonLower!==null&&liveMetric.wilsonLower>liveMetric.baseline&&liveMetric.adjustedP<.05),nextRow=rows.filter(r=>r.predicted!==null&&r.predicted!==undefined&&(r.status==="PENDING"||r.status==="SKIP")).sort((a,b)=>(Date.parse(b.createdAt)||0)-(Date.parse(a.createdAt)||0))[0],liveN=rows.filter(r=>r.evaluationSet==="LIVE_OOS"&&(r.status==="HIT"||r.status==="MISS")).length;
 const streak=streakSummary(hold),windowRate=n=>{const sample=hold.slice(-n);return sample.length?(sample.filter(r=>r.hit===true).length/sample.length*100).toFixed(1)+"% · n="+sample.length:"—";};
 const history=rows.slice().sort((a,b)=>BigInt(a.period)<BigInt(b.period)?1:-1).slice(0,100).filter(r=>!detailStatusFilter||r.status===detailStatusFilter);
 const post=history.find(r=>r.postMortem)?.postMortem;
 const table=history.map(r=>'<tr class="border-t border-slate-800"><td class="p-2 text-[9px]">'+esc(r.period)+'</td><td class="p-2 text-[10px]">'+esc(r.predicted)+'</td><td class="p-2 text-[10px]">'+esc(r.actual)+'</td><td class="p-2 text-[9px]">'+esc(r.status)+'</td><td class="p-2 text-[9px]">'+esc(r.patternBadge||"—")+'</td><td class="p-2 text-[9px]">'+esc(r.action)+'</td><td class="p-2 text-[9px]">'+(r.confidence==null?"—":(r.confidence*100).toFixed(1)+"%")+'</td></tr>').join("");
 host.innerHTML=
 '<div class="flex flex-wrap items-start justify-between gap-2"><div><h3 class="text-xs font-extrabold text-cyan-300">'+esc(agent.name)+'</h3><p class="mt-1 text-[9px] text-slate-500">'+esc(scope.market)+' · '+esc(scope.timeframe)+'</p></div><span class="text-[10px] '+(root.document.hidden||!active?"text-amber-300":"text-emerald-300")+'">'+(root.document.hidden?"PAUSED":active?"ACTIVE · PREDICT":"NO EDGE · SKIP")+'</span></div>'+
 '<div class="mt-3 rounded-lg border border-cyan-900 bg-slate-950 p-3"><div class="flex items-center justify-between gap-2"><span class="text-[9px] font-bold text-cyan-300">NEXT CANDIDATE</span><span class="text-[9px] font-bold '+(nextRow?.action==="PREDICT"?"text-emerald-300":"text-amber-300")+'">'+esc(nextRow?.action||"SKIP")+'</span></div><div class="mt-1 text-base font-black text-emerald-300">'+esc(nextRow?.predicted||"—")+'</div><p class="mt-1 text-[9px] text-slate-400">Model estimate '+(nextRow?.confidence==null?"—":(nextRow.confidence*100).toFixed(1)+"%")+' · not accuracy · Pattern '+esc(nextRow?.patternBadge||"—")+'</p></div>'+
 '<div class="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">'+
 '<div class="rounded bg-slate-900 p-2"><div class="text-[9px] text-slate-500">HOLDOUT HIT RATE</div><b class="text-sm text-emerald-300">'+(rate===null?"—":(rate*100).toFixed(1)+"%")+'</b></div>'+
 '<div class="rounded bg-slate-900 p-2"><div class="text-[9px] text-slate-500">HIT / MISS</div><b class="text-sm">'+hits+' / '+misses+'</b></div>'+
 '<div class="rounded bg-slate-900 p-2"><div class="text-[9px] text-slate-500">HOLDOUT n</div><b class="text-sm">'+hold.length+'</b></div>'+
 '<div class="rounded bg-slate-900 p-2"><div class="text-[9px] text-slate-500">LIVE OOS n</div><b class="text-sm">'+liveN+'</b></div></div>'+
 '<div class="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">'+
 '<div class="rounded bg-slate-900 p-2"><div class="text-[9px] text-slate-500">LAST 20 HOLDOUT</div><b class="text-xs">'+windowRate(20)+'</b></div>'+
 '<div class="rounded bg-slate-900 p-2"><div class="text-[9px] text-slate-500">LAST 50 HOLDOUT</div><b class="text-xs">'+windowRate(50)+'</b></div>'+
 '<div class="rounded bg-slate-900 p-2"><div class="text-[9px] text-slate-500">LAST 100 HOLDOUT</div><b class="text-xs">'+windowRate(100)+'</b></div>'+
 '<div class="rounded bg-slate-900 p-2"><div class="text-[9px] text-slate-500">CURRENT STREAK</div><b class="text-xs">'+(streak.current?(streak.currentHit?"HIT ":"MISS ")+streak.current:"—")+'</b></div></div>'+
 '<p class="mt-2 text-[9px] text-slate-400">Best hit streak '+streak.bestWin+' · Worst miss streak '+streak.worstMiss+'</p>'+
 '<div class="mt-3 rounded border border-slate-800 bg-slate-950 p-2">'+rollingChart(hold,baseline)+'</div>'+
 '<p class="mt-2 text-[9px] text-slate-400">Shrink-adjusted holdout estimate: '+(metrics?.shrunkHitRate==null?"—":(metrics.shrunkHitRate*100).toFixed(1)+"%")+'</p><p class="mt-2 text-[9px] text-slate-400">Wilson 95%: '+(metrics?.wilsonLower==null?"—":(metrics.wilsonLower*100).toFixed(1)+"% – "+(metrics.wilsonUpper*100).toFixed(1)+"%")+' · Baseline '+(baseline*100).toFixed(1)+'% · Holm-adjusted p '+(metrics?.adjustedP==null?"—":metrics.adjustedP.toFixed(4))+'</p>'+
 '<p class="mt-2 text-[9px] text-slate-400">Methods: '+esc(agent.methods.join(" · "))+'</p>'+
 '<p class="mt-2 text-[9px] text-cyan-300">POST-MORTEM: '+esc(post?.summary||"No settled prediction post-mortem yet.")+'</p>'+
 '<p class="mt-1 text-[9px] text-slate-500">LEARNED: '+esc(post?.learningSummary||"No learning update until a trusted result settles.")+'</p>'+'<p class="mt-1 text-[9px] text-slate-500">SIGNALS: '+esc(post?.signals?JSON.stringify(post.signals).slice(0,500):"No signal audit yet.")+'</p>'+
 '<div class="mt-3 flex items-center justify-between gap-2"><label for="agentDetailFilterStatus" class="text-[9px] text-slate-400">HISTORY FILTER</label><select id="agentDetailFilterStatus" class="rounded border border-slate-700 bg-slate-900 p-1 text-[9px] text-slate-200"><option value="">ALL</option><option value="HIT">HIT</option><option value="MISS">MISS</option><option value="PENDING">PENDING</option><option value="SKIP">SKIP</option></select></div>'+
 '<div class="mt-2 overflow-x-auto"><table class="w-full min-w-[500px] text-left"><thead><tr class="text-slate-500 text-[9px]"><th class="p-2">PERIOD</th><th class="p-2">PREDICTED</th><th class="p-2">ACTUAL</th><th class="p-2">RESULT</th><th class="p-2">PATTERN</th><th class="p-2">ACTION</th><th class="p-2">MODEL EST.</th></tr></thead><tbody>'+table+'</tbody></table></div>';
 const filter=$("agentDetailFilterStatus");if(filter){filter.value=detailStatusFilter;filter.addEventListener("change",()=>{detailStatusFilter=filter.value;openAgent(id);});}
}
function appendLog(message){
 const host=$("agentLog");if(!host)return;
 const line=root.document.createElement("div");
 line.textContent="["+new Date().toLocaleTimeString()+"] "+message;
 host.prepend(line);while(host.childElementCount>40)host.lastElementChild.remove();
}
function renderHistory(){
 const host=$("agentHistoryRows");if(!host)return;
 const agentFilter=$("agentHistoryFilterAgent")?.value||"",statusFilter=$("agentHistoryFilterStatus")?.value||"";
 const rows=cachedRows.filter(r=>r.agentId!=="__seal__"&&r.evaluationSet!=="HOLDOUT_SEAL"&&(!agentFilter||r.agentId===agentFilter)&&(!statusFilter||r.status===statusFilter))
  .sort((a,b)=>(Date.parse(b.createdAt)||0)-(Date.parse(a.createdAt)||0)).slice(0,500);
 if(!rows.length){host.innerHTML='<p class="p-3 text-[10px] text-slate-500">No agent prediction rows match these filters.</p>';return;}
 host.innerHTML='<table class="w-full min-w-[680px] text-left"><thead><tr class="text-[9px] text-slate-500"><th class="p-2">PERIOD</th><th class="p-2">AGENT</th><th class="p-2">SCOPE</th><th class="p-2">PREDICTED</th><th class="p-2">ACTUAL</th><th class="p-2">RESULT</th><th class="p-2">PATTERN</th><th class="p-2">ACTION</th><th class="p-2">MODEL EST.</th></tr></thead><tbody>'+
 rows.map(r=>'<tr class="border-t border-slate-800" title="'+esc(r.postMortem?.summary||r.reason||"")+'"><td class="p-2 text-[9px]">'+esc(r.period)+'</td><td class="p-2 text-[9px]">'+esc(registry.getAgent(r.agentId)?.name||r.agentId)+'</td><td class="p-2 text-[9px]">'+esc(r.timeframe+" · "+r.market)+'</td><td class="p-2 text-[10px]">'+esc(r.predicted)+'</td><td class="p-2 text-[10px]">'+esc(r.actual)+'</td><td class="p-2 text-[9px]">'+esc(r.status)+'</td><td class="p-2 text-[9px]">'+esc(r.patternBadge||"—")+'</td><td class="p-2 text-[9px]">'+esc(r.action)+'</td><td class="p-2 text-[9px]">'+(r.confidence==null?"—":(r.confidence*100).toFixed(1)+"%")+'</td></tr>').join("")+
 '</tbody></table><p class="mt-2 text-[9px] text-slate-500">Showing '+rows.length+' latest raw records. Aggregate accuracy and rolling rates use FINAL HOLDOUT only.</p>';
}
async function refresh(){
 try{
  const [scopeRows,recentRows]=await Promise.all([orchestrator.readScope(scope.timeframe,scope.market),orchestrator.readRecent(500)]);
  const merged=new Map();
  [...scopeRows,...recentRows].filter(row=>row.agentId!=="__seal__"&&row.evaluationSet!=="HOLDOUT_SEAL").forEach(row=>merged.set(row.id,row));
  cachedRows=[...merged.values()];lastStats=holdoutStats(cachedRows);
  const live=await orchestrator.buildPerformance(scope.timeframe,scope.market);liveMetricsCache=live;
  renderLeaderboard(live);openAgent(selectedAgent);renderHistory();
 }catch(error){const log=$("agentLog");if(log)log.textContent="Agent ledger unavailable: "+String(error.message||error);}
}
function downloadCsv(rows,filename){
 const cols=["period","timeframe","market","agentId","predicted","actual","status","action","confidence","patternBadge","evaluationSet","postMortem"];
 const csv=[cols.join(","),...(rows||[]).map(r=>cols.map(k=>'"'+String(k==="postMortem"?(r.postMortem?.summary||""):(r[k]??"")).replace(/"/g,'""')+'"').join(","))].join("\n");
 const blob=new Blob([csv],{type:"text/csv"}),url=URL.createObjectURL(blob),a=root.document.createElement("a");
 a.href=url;a.download=filename;a.click();URL.revokeObjectURL(url);
}
function init(){
 const tf=$("agentTimeframe"),market=$("agentMarket"),exportBtn=$("agentExportCsv");
 if(tf)tf.addEventListener("change",()=>{scope.timeframe=tf.value;refresh();});
 if(market)market.addEventListener("change",()=>{scope.market=market.value;refresh();});
 if(exportBtn)exportBtn.addEventListener("click",()=>downloadCsv(cachedRows.filter(r=>r.agentId===selectedAgent&&r.timeframe===scope.timeframe&&r.market===scope.market),"agent-"+selectedAgent+"-"+scope.timeframe+"-"+scope.market+".csv"));
 const historyAgent=$("agentHistoryFilterAgent"),historyStatus=$("agentHistoryFilterStatus"),historyExport=$("agentHistoryExportCsv");
 if(historyAgent){registry.AGENTS.forEach(agent=>{const option=root.document.createElement("option");option.value=agent.id;option.textContent=agent.name;historyAgent.appendChild(option);});historyAgent.addEventListener("change",renderHistory);}
 if(historyStatus)historyStatus.addEventListener("change",renderHistory);
 if(historyExport)historyExport.addEventListener("click",async()=>{const all=await orchestrator.readAll();downloadCsv(all.filter(r=>r.agentId!=="__seal__"&&r.evaluationSet!=="HOLDOUT_SEAL"),"wingo-agent-history.csv");});
 root.addEventListener("wingo-agent-result",event=>{
  const data=event.detail||{};
  if(data.agentId==="master")appendLog("MASTER "+(data.action||"SKIP")+" · "+(data.prediction||"NO EDGE")+" · "+data.timeframe+" "+data.market+" #"+data.period);
  else if(data.agentId)appendLog(data.agentId+" candidate "+(data.prediction||"SKIP")+" · "+(data.action||"SKIP"));
  else if(data.type==="SETTLED")appendLog("SETTLED "+data.timeframe+" "+data.market+" #"+data.period+" · rows "+data.settled);
  else if(data.type==="DAILY_SELECTION_COMPLETE")appendLog("DAILY VALIDATION "+data.timeframe+" "+data.market+" · holdout sealed "+Boolean(data.holdoutSealed));
  else if(data.status==="ERROR")appendLog("ERROR "+(data.reason||"unknown"));
  if(data.agentId==="master"||data.type==="SETTLED"||data.type==="DAILY_SELECTION_COMPLETE")refresh();
 });
 root.document.addEventListener("visibilitychange",()=>refresh());
 orchestrator.create("./agent-worker.js",2);refresh();
}
if(root.document.readyState==="loading")root.document.addEventListener("DOMContentLoaded",init,{once:true});else init();
root.WingoAgentDashboard=Object.freeze({refresh,openAgent,renderHistory});
})(typeof window!=="undefined"?window:globalThis);
