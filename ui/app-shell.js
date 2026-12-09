(function(root){
"use strict";
if(!root.document)return;
const $=id=>root.document.getElementById(id);
function moveToHistory(id){
 const element=$(id),target=$("historyScreen");
 if(!element||!target)return;
 const section=element.closest("section");
 if(section&&section.parentElement!==target)target.appendChild(section);
}
function showScreen(name){
 ["home","agents","history"].forEach(key=>{
  const panel=$(key+"Screen");if(panel)panel.hidden=key!==name;
 });
 root.document.querySelectorAll(".app-nav-button").forEach(button=>{
  const active=button.dataset.screen===name;
  button.className="app-nav-button rounded-lg border p-2 text-[10px] font-extrabold "+(active?"border-emerald-500 bg-emerald-500/15 text-emerald-300":"border-slate-800 bg-slate-950 text-slate-400");
  button.setAttribute("aria-current",active?"page":"false");
 });
 try{root.sessionStorage.setItem("wingo_active_screen",name);}catch(_){}
}
function init(){
 moveToHistory("predictionHistory");
 moveToHistory("wingoPatternMatchResults");
 moveToHistory("strategyPredictionStatus");
 moveToHistory("strategyHistory");
 const liveAnalysis=$("homeLiveAnalysis"),history=$("historyScreen");
 if(liveAnalysis&&history&&liveAnalysis.parentElement!==history)history.appendChild(liveAnalysis);
 root.document.querySelectorAll(".app-nav-button").forEach(button=>button.addEventListener("click",()=>showScreen(button.dataset.screen)));
 let initial="home";try{const saved=root.sessionStorage.getItem("wingo_active_screen");if(["home","agents","history"].includes(saved))initial=saved;}catch(_){}
 showScreen(initial);
 root.addEventListener("wingo-agent-result",event=>{
  const result=event.detail||{};if(result.agentId!=="master")return;
  const action=$("masterAgentAction"),prediction=$("masterAgentPrediction"),confidence=$("masterAgentConfidence"),badge=$("agentPatternBadge");
  if(action){action.textContent=result.action==="PREDICT"?"PREDICT":"SKIP";action.className="text-[10px] font-extrabold "+(result.action==="PREDICT"?"text-emerald-300":"text-amber-300");}
  if(prediction)prediction.textContent=result.prediction==null?"NO VERIFIED EDGE":String(result.prediction);
  if(confidence)confidence.textContent="Model estimate: "+(Number.isFinite(result.confidence)?(result.confidence*100).toFixed(1)+"%":"—")+" · Not accuracy";
  if(badge)badge.textContent="PATTERN: "+(result.patternBadge||"—");
 });
}
if(root.document.readyState==="loading")root.document.addEventListener("DOMContentLoaded",init,{once:true});else init();
root.WingoAppShell=Object.freeze({showScreen});
})(typeof window!=="undefined"?window:globalThis);
