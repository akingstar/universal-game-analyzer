(function(root){
"use strict";
const registry=root.WingoAgentRegistry,orchestrator=root.WingoAgentOrchestrator,evalApi=root.WingoEvaluation;
if(!root.document||!registry||!orchestrator)return;
const $=id=>root.document.getElementById(id);
let selectedAgent="frequency",scope={timeframe:"30s",market:"BIG_SMALL"},cachedRows=[];
const esc=v=>String(v==null?"—":v).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
function baseline(agent,market){return market==="NUMBER"?.1:market==="BIG_SMALL"?.5:.5;}
function holdoutStats(rows,market){
 const stats=registry.AGENTS.map(agent=>{
  const own=rows.filter(r=>r.agentId===agent.id&&r.timeframe===scope.timeframe&&r.market===market&&r.evaluationSet==="FINAL_HOLDOUT"&&(r.status==="HIT"||r.status==="MISS")).slice(-1200);
  const score=evalApi?evalApi.score(own.map(r=>({predicted:r.hit?"H":"M",actual:"H",baseline:r.baseline??baseline(agent.id,market)})),own.map(r=>r.baseline??baseline(agent.id,market))):null;
  return {id:agent.id,name:agent.name,rows:own,score};
 });
 const adjusted=evalApi?evalApi.holmAdjust(stats.map(s=>({p:s.score?.pValue??1}))):stats.map(()=>1);
 stats.forEach((s,i)=>{if(s.score){s.score.adjustedP=adjusted[i];s.score.eligible=s.score.sampleSize>=100&&s.score.wilsonLower>s.score.baseline&&adjusted[i]<.05;}});
 return stats;
}
function drawRolling(rows,base){
 const data=(evalApi?evalApi.rolling(rows.map(r=>({hit:r.hit===true})),100,base):[]);
 if(!data.length)return '<div class="text-[10px] text-slate-500 py-8 text-center">FINAL HOLDOUT DATA NOT AVAILABLE</div>';
 const w=600,h=150,pad=12;
 const pts=data.map((d,i)=>String(pad+i*(w-2*pad)/Math.max(1,data.length-1))+","+String(h-pad-d.hitRate*(h-2*pad))).join(" ");
 const y=h-pad-base*(h-2*pad);
 return '<svg viewBox="0 0 '+w+' '+h+'" role="img" aria-label="Rolling holdout hit rate with random baseline" class="w-full h-36"><line x1="'+pad+'" y1="'+y+'" x2="'+(w-pad)+'" y2="'+y+'" stroke="#f59e0b" stroke-dasharray="5 4" stroke-width="2"/><polyline fill="none" stroke="#34d399" stroke-width="2.5" points="'+pts+'"/><text x="'+pad+'" y="12" fill="#94a3b8" font-size="10">ROLLING HOLDOUT · LAST '+data.length+'</text><text x="'+(w-pad)+'" y="'+(y-5)+'" text-anchor="end" fill="#fbbf24" font-size="10">BASELINE '+(base*100).toFixed(1)+'%</text></svg>';
}
function renderLeaderboard(stats,live){
 const host=$("agentLeaderboard");if(!host)return;host.replaceChildren();
 stats.forEach(item=>{
  const status=live[item.id],active=status&&status.sampleSize>=100&&status.wilsonLower>status.baseline&&status.adjustedP<.05;
  const hold=item.score&&item.score.sampleSize?item.score.hitRate:null;
  const button=root.document.createElement("button");button.type="button";button.className="min-w-0 rounded-lg border border-emerald-900 bg-slate-950 p-2 text-left hover:border-cyan-500";
  const title=root.document.createElement("span");title.className="block truncate text-[10px] font-bold text-emerald-300";title.textContent=item.name;
  const state=root.document.createElement("span");state.className="mt-1 block text-[9px] "+(active?"text-emerald-300":"text-amber-300");state.textContent=active?"ACTIVE · PREDICT":"NO EDGE · SKIP";
  const sample=root.document.createElement("span");sample.className="mt-1 block text-[9px] text-slate-500";sample.textContent="HOLDOUT "+(hold===null?"—":(hold*100).toFixed(1)+"%")+" · n="+(item.score?.sampleSize||0);
  button.append(title,state,sample);button.addEventListener("click",()=>openAgent(item.id));host.appendChild(button);
 });
}
function openAgent(id){
 selectedAgent=id;const agent=registry.getAgent(id);if(!agent)return;
 const host=$("agentDetail");if(!host)return;
 const rows=cachedRows.filter(r=>r.agentId===id&&r.timeframe===scope.timeframe&&r.market===scope.market);
 const hold=rows.filter(r=>r.evaluationSet==="FINAL_HOLDOUT"&&(r.status==="HIT"||r.status==="MISS"));
 const base=hold.length?hold.reduce((s,r)=>s+(Number(r.baseline)||baseline(id,scope.market)),0)/hold.length:baseline(id,scope.market);
 const hits=hold.filter(r=>r.hit===true).length,miss=hold.length-hits,rate=hold.length?hits/hold.length:null;
 const metrics=evalApi?evalApi.score(hold.map(r=>({predicted:r.hit?"H":"M",actual:"H",baseline:r.baseline??base})),hold.map(r=>r.baseline??base)):null;
 const live=rows.filter(r=>r.evaluationSet==="LIVE_OOS"&&(r.status==="HIT"||r.status==="MISS")).length;
 const history=rows.slice().sort((a,b)=>BigInt(a.period)<BigInt(b.period)?1:-1).slice(0,100);
 const trs=history.map(r=>'<tr class="border-t border-slate-800"><td class="p-2 text-[9px]">'+esc(r.period)+'</td><td class="p-2 text-[10px]">'+esc(r.predicted)+'</td><td class="p-2 text-[10px]">'+esc(r.actual)+'</td><td class="p-2 text-[9px]">'+esc(r.status)+'</td><td class="p-2 text-[9px]">'+(r.confidence==null?"—":(r.confidence*100).toFixed(1)+"%")+'</td></tr>').join("");
 const post=history.find(r=>r.postMortem)?.postMortem;
 host.innerHTML='<div class="flex flex-wrap items-start justify-between gap-2"><div><h3 class="text-xs font-extrabold text-cyan-300">'+esc(agent.name)+'</h3><p class="mt-1 text-[9px] text-slate-500">'+esc(scope.market)+' · '+esc(scope.timeframe)+'</p></div><span class="text-[10px] text-amber-300">'+(metrics?.eligible?"ACTIVE":"NO EDGE · SKIP")+'</span></div>'+
 '<div class="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3 text-center">'+
 '<div class="rounded bg-slate-900 p-2"><div class="text-[9px] text-slate-500">HOLDOUT HIT</div><b class="text-sm text-emerald-300">'+(rate===null?"—":(rate*100).toFixed(1)+"%")+'</b></div>'+
 '<div class="rounded bg-slate-900 p-2"><div class="text-[9px] text-slate-500">HIT / MISS</div><b class="text-sm">'+hits+' / '+miss+'</b></div>'+
 '<div class="rounded bg-slate-900 p-2"><div class="text-[9px] text-slate-500">HOLDOUT n</div><b class="text-sm">'+hold.length+'</b></div>'+
 '<div class="rounded bg-slate-900 p-2"><div class="text-[9px] text-slate-500">LIVE OOS n</div><b class="text-sm">'+live+'</b></div></div>'+
 '<div class="mt-3 rounded border border-slate-800 bg-slate-950 p-2">'+drawRolling(hold,base)+'</div>'+
 '<p class="mt-2 text-[9px] text-slate-400">Wilson 95%: '+(metrics?.wilsonLower==null?"—":(metrics.wilsonLower*100).toFixed(1)+"% – "+(metrics.wilsonUpper*100).toFixed(1)+"%")+' · Baseline '+(base*100).toFixed(1)+'% · Adjusted p '+(metrics?.adjustedP==null?"—":metrics.adjustedP.toFixed(4))+'</p>'+
 '<p class="mt-2 text-[9px] text-slate-400">Methods: '+esc(agent.methods.join(" · "))+'</p>'+
 '<p class="mt-2 text-[9px] text-cyan-300">POST-MORTEM: '+esc(post?.summary||"No settled agent prediction post-mortem yet.")+'</p>'+
 '<div class="mt-3 overflow-x-auto"><table class="w-full min-w-[420px] text-left"><thead><tr class="text-slate-500 text-[9px]"><th class="p-2">PERIOD</th><th class="p-2">PREDICTED</th><th class="p-2">ACTUAL</th><th class="p-2">RESULT</th><th class="p-2">MODEL EST.</th></tr></thead><tbody>'+trs+'</tbody></table></div>';
}
async function refresh(){
 try{
  cachedRows=await orchestrator.readAll();
  const stats=holdoutStats(cachedRows,scope.market);
  const live=await orchestrator.buildPerformance(scope.timeframe,scope.market);
  renderLeaderboard(stats,live);openAgent(selectedAgent);
  const active=stats.filter(s=>s.score?.eligible).sort((a,b)=>(b.score.hitRate||0)-(a.score.hitRate||0)).slice(0,3);
  const top=$("agentTopThree");if(top)top.textContent=active.length?active.map(s=>s.name+" "+(s.score.hitRate*100).toFixed(1)+"%").join(" · "):"No statistically verified holdout edge yet";
 }catch(error){const log=$("agentLog");if(log)log.textContent="Agent ledger unavailable: "+String(error.message||error);}
}
function exportCsv(){
 const rows=cachedRows.filter(r=>r.agentId===selectedAgent&&r.timeframe===scope.timeframe&&r.market===scope.market);
 const cols=["period","timeframe","market","agentId","predicted","actual","status","confidence","action","patternBadge","evaluationSet"];
 const csv=[cols.join(","),...rows.map(r=>cols.map(k=>'"'+String(r[k]??"").replace(/"/g,'""')+'"').join(","))].join("\\n");
 const blob=new Blob([csv],{type:"text/csv"}),url=URL.createObjectURL(blob),a=root.document.createElement("a");
 a.href=url;a.download="agent-"+selectedAgent+"-"+scope.timeframe+"-"+scope.market+".csv";a.click();URL.revokeObjectURL(url);
}
function init(){
 const tf=$("agentTimeframe"),market=$("agentMarket"),exportBtn=$("agentExportCsv");
 if(tf)tf.addEventListener("change",()=>{scope.timeframe=tf.value;refresh();});
 if(market)market.addEventListener("change",()=>{scope.market=market.value;refresh();});
 if(exportBtn)exportBtn.addEventListener("click",exportCsv);
 root.addEventListener("wingo-agent-result",()=>refresh());
 orchestrator.create("./agent-worker.js",2);refresh();
}
if(root.document.readyState==="loading")root.document.addEventListener("DOMContentLoaded",init,{once:true});else init();
root.WingoAgentDashboard=Object.freeze({refresh,openAgent,exportCsv});
})(typeof window!=="undefined"?window:globalThis);
