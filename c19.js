(function(){
"use strict";
if(typeof stateB==="undefined"||typeof renderB!=="function"||typeof normAscB!=="function"||typeof readJsonB!=="function"||typeof writeJsonB!=="function"){console.warn("C19: base functions nahi mile, module off");return;}
const LEDGER_KEY="wingo91_ledger_c19_v1";
const WINDOW=100,MIN_ROWS=30,MIN_VOTERS=5;
const STRATS=[["ema_5_15","EMA(5/15) Trend"],["ema_10_30","EMA(10/30) Trend"],["ema_8_21","EMA(8/21) Trend"],["sma_5_20","SMA(5/20) Cross"],["macd","MACD(12,26,9)"],["bb20","Bollinger(20,2) Rev"],["bb10","Bollinger(10,1.5) Rev"],["don20","Donchian(20) Breakout"],["don10","Donchian(10) Breakout"],["rsi14","RSI(14) Rev"],["rsi7","RSI(7) Rev"],["stoch14","Stoch(14) Rev"],["roc10","ROC(10) Momentum"],["z20","Z-Score(20) Rev"],["stk3r","Streak>=3 Reverse"],["stk4f","Streak>=4 Follow"],["alt2","Alternating Chop"],["cbody","10-Rd Candle Body Fade"],["cwick","10-Rd Candle Wick"]];
let lastReport="";
function ema(arr,p){const a=2/(p+1),out=[];let e=0;for(let i=0;i<arr.length;i++){e=i===0?arr[i]:arr[i]*a+e*(1-a);out.push(e);}return out;}
function wilson(h,n){if(!n)return [0,1];const z=1.96,p=h/n,d=1+z*z/n,c=p+z*z/(2*n),m=z*Math.sqrt((p*(1-p)+z*z/(4*n))/n);return [Math.max(0,(c-m)/d),Math.min(1,(c+m)/d)];}
function pTwo(z){const t=1/(1+0.3275911*(z/Math.SQRT2));return Math.min(1,t*(0.254829592+t*(-0.284496736+t*(1.421413741+t*(-1.453152027+t*1.061405429))))*Math.exp(-z*z/2));}
function getRows(){const tf=stateB.tf,ch=stateB.cloudHist&&stateB.cloudHist[tf];return (ch&&ch.length)?normAscB(ch):((stateB.hist&&stateB.hist[tf])||[]);}
function liveOk(){const tf=stateB.tf,m=stateB.meta&&stateB.meta[tf];return Boolean((m&&m.stale===false&&m.live===true&&m.signalAllowed===true)||(!m&&stateB.lastLiveAt&&stateB.lastLiveAt[tf]&&Date.now()-stateB.lastLiveAt[tf]<25000));}
function signalsAt(wb,end){
  const out={};STRATS.forEach(s=>{out[s[0]]=null;});
  if(end<30)return {sig:out,walks:[],e10:[],e30:[]};
  const start=Math.max(0,end-WINDOW),walks=[];let acc=0;
  for(let i=start;i<end;i++){acc+=wb[i]?1:-1;walks.push(acc);}
  const n=walks.length,cur=walks[n-1];
  const mean=k=>{const sl=walks.slice(-k);return sl.reduce((a,b)=>a+b,0)/sl.length;};
  const sd=(k,m)=>{const sl=walks.slice(-k);return Math.sqrt(sl.reduce((a,b)=>a+(b-m)*(b-m),0)/sl.length);};
  const dir=(a,b)=>a>b?"BIG":(a<b?"SMALL":null);
  const e5=ema(walks,5),e8=ema(walks,8),e10=ema(walks,10),e12=ema(walks,12),e15=ema(walks,15),e21=ema(walks,21),e26=ema(walks,26),e30=ema(walks,30);
  const macd=e12.map((v,i)=>v-e26[i]),sig9=ema(macd,9);
  out.ema_5_15=dir(e5[n-1],e15[n-1]);
  out.ema_10_30=dir(e10[n-1],e30[n-1]);
  out.ema_8_21=dir(e8[n-1],e21[n-1]);
  out.sma_5_20=dir(mean(5),mean(20));
  out.macd=dir(macd[n-1],sig9[n-1]);
  const m20=mean(20),s20=sd(20,m20);
  out.bb20=cur>=m20+2*s20?"SMALL":(cur<=m20-2*s20?"BIG":null);
  const m10=mean(10),s10=sd(10,m10);
  out.bb10=cur>=m10+1.5*s10?"SMALL":(cur<=m10-1.5*s10?"BIG":null);
  const p20=walks.slice(-21,-1),p10=walks.slice(-11,-1);
  out.don20=p20.length?(cur>Math.max(...p20)?"BIG":(cur<Math.min(...p20)?"SMALL":null)):null;
  out.don10=p10.length?(cur>Math.max(...p10)?"BIG":(cur<Math.min(...p10)?"SMALL":null)):null;
  const rsi=k=>{let u=0,d=0;for(let i=Math.max(0,end-k);i<end;i++){if(wb[i])u++;else d++;}return 100*u/((u+d)||1);};
  const r14=rsi(14),r7=rsi(7);
  out.rsi14=r14>=65?"SMALL":(r14<=35?"BIG":null);
  out.rsi7=r7>=70?"SMALL":(r7<=30?"BIG":null);
  const k14=walks.slice(-14),hi=Math.max(...k14),lo=Math.min(...k14),stoch=hi===lo?50:100*(cur-lo)/(hi-lo);
  out.stoch14=stoch>=80?"SMALL":(stoch<=20?"BIG":null);
  out.roc10=n>10?dir(cur,walks[n-11]):null;
  const z=s20>0?(cur-m20)/s20:0;
  out.z20=z>=1.5?"SMALL":(z<=-1.5?"BIG":null);
  const lb=wb[end-1];let stk=1;for(let j=end-2;j>=0&&wb[j]===lb;j--)stk++;
  out.stk3r=stk>=3?(lb?"SMALL":"BIG"):null;
  out.stk4f=stk>=4?(lb?"BIG":"SMALL"):null;
  out.alt2=(end>=3&&wb[end-1]!==wb[end-2]&&wb[end-2]!==wb[end-3])?(lb?"SMALL":"BIG"):null;
  if(n>=10){
    const c=walks.slice(-10),o=c[0],cl=c[c.length-1],h=Math.max(...c),l=Math.min(...c),body=cl-o;
    out.cbody=Math.abs(body)>=4?(body>0?"SMALL":"BIG"):null;
    const up=h-Math.max(o,cl),dn=Math.min(o,cl)-l;
    out.cwick=up>dn+2?"SMALL":(dn>up+2?"BIG":null);
  }
  return {sig:out,walks:walks,e10:e10,e30:e30};
}
function run(rows){
  const w=rows.slice(-WINDOW);
  const res={ready:false,call:null,big:0,small:0,list:[],walks:[],e10:[],e30:[],target:null};
  if(w.length<MIN_ROWS)return res;
  const wb=w.map(r=>r.number>=5?1:0);
  const wf={};STRATS.forEach(s=>{wf[s[0]]={n:0,w:0};});
  for(let i=Math.max(30,Math.floor(w.length*0.3));i<w.length;i++){
    const o=signalsAt(wb,i),act=wb[i]?"BIG":"SMALL";
    STRATS.forEach(s=>{const g=o.sig[s[0]];if(g){wf[s[0]].n++;if(g===act)wf[s[0]].w++;}});
  }
  const cur=signalsAt(wb,w.length);
  let big=0,small=0;
  res.list=STRATS.map((s,i)=>{const g=cur.sig[s[0]];if(g==="BIG")big++;else if(g==="SMALL")small++;const f=wf[s[0]];return {i:i+1,name:s[1],sig:g||"—",n:f.n,acc:f.n?f.w/f.n:0,net:f.w*0.9-(f.n-f.w)};});
  res.ready=true;res.big=big;res.small=small;res.walks=cur.walks;res.e10=cur.e10;res.e30=cur.e30;
  res.target=String(BigInt(w[w.length-1].period)+1n);
  res.call=((big+small)>=MIN_VOTERS&&big!==small)?(big>small?"BIG":"SMALL"):null;
  return res;
}
function settleAndLog(rows,target,call,live){
  const tf=stateB.tf,all=readJsonB(LEDGER_KEY,{}),map=(all[tf]&&typeof all[tf]==="object")?all[tf]:{};
  const byP=new Map(rows.map(r=>[r.period,r]));
  for(const [k,e] of Object.entries(map)){
    if(!e||e.status!=="PENDING")continue;
    const act=byP.get(k);
    if(act){const s=act.number>=5?"BIG":"SMALL";e.actual=act.number;e.status=(e.call===s)?"MATCH":"MISS";if(e.coinCall)e.coinHit=(e.coinCall===s);}
    else if(rows.length&&/^\d+$/.test(k)&&(BigInt(rows[rows.length-1].period)-BigInt(k))>60n)e.status="EXPIRED";
  }
  if(live&&call&&target&&!map[target])map[target]={period:target,call:call,feed:tf,ts:Date.now(),coinCall:(Math.random()<0.5?"BIG":"SMALL"),status:"PENDING"};
  const keys=Object.keys(map).sort((a,b)=>(BigInt(a)<BigInt(b)?1:-1)).slice(0,1500),tr={};
  keys.forEach(k=>{tr[k]=map[k];});
  all[tf]=tr;writeJsonB(LEDGER_KEY,all);
  return tr;
}
function stats(map){
  let n=0,w=0,cn=0,cw=0;
  for(const e of Object.values(map)){if(!e)continue;if(e.status==="MATCH"||e.status==="MISS"){n++;if(e.status==="MATCH")w++;if(typeof e.coinHit==="boolean"){cn++;if(e.coinHit)cw++;}}}
  const z=n?Math.abs(w-n/2)/Math.sqrt(n/4):0;
  return {n:n,w:w,acc:n?w/n:0,ci:wilson(w,n),p:n?pTwo(z):1,net:w*0.9-(n-w),cn:cn,cw:cw};
}
function ensureUI(){
  if(document.getElementById("c19Card"))return;
  const st=document.createElement("style");st.id="c19Style";
  st.textContent=".c19kpi{background:var(--b-surface2,#f8fafc);border:1px solid var(--b-line,#e2e8f0);border-radius:8px;padding:8px 10px;text-align:center}.c19lbl{font-size:10px;color:var(--b-muted,#64748b);text-transform:uppercase}.c19val{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:18px;font-weight:700;margin-top:2px}.c19big{color:var(--b-accent,#2563eb)}.c19small{color:var(--b-accent2,#d97706)}.c19wait{color:var(--b-muted,#64748b)}#c19Card table{width:100%;border-collapse:collapse;font-size:11px}#c19Card th,#c19Card td{padding:5px;border-bottom:1px solid var(--b-line,#e2e8f0);text-align:left;white-space:nowrap}";
  document.head.appendChild(st);
  const sec=document.createElement("section");sec.id="c19Card";sec.className="b-panel";sec.style.marginBottom="12px";
  sec.innerHTML='<div class="b-head"><span class="b-title">Chart-19 · Trend Strategies (last 100 live)</span><span id="c19Pill" class="b-pill">SHADOW ONLY</span></div>'
   +'<div id="c19Note" class="b-meta" style="margin-bottom:8px"></div>'
   +'<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px"><div class="c19kpi"><div class="c19lbl">Vote Call</div><div id="c19Call" class="c19val c19wait">—</div></div><div class="c19kpi"><div class="c19lbl">Votes BIG / SMALL</div><div id="c19Votes" class="c19val c19wait">—</div></div></div>'
   +'<div id="c19Chart" style="overflow-x:auto;margin:6px 0"></div>'
   +'<div id="c19Stats" class="b-meta" style="margin-bottom:6px"></div>'
   +'<div class="b-meta" style="margin-bottom:6px">19 indicators ek hi BIG/SMALL walk se bane hain, isliye ye 19 alag sabut nahi hain. Vote count probability nahi hai.</div>'
   +'<details><summary style="cursor:pointer;font-size:11px;font-weight:700">Sabhi 19 strategies (last-100 walk-forward)</summary><div style="overflow-x:auto;max-height:240px;margin-top:6px"><table><thead><tr><th>#</th><th>Strategy</th><th>Signal</th><th>Acc (N)</th><th>@1.9x</th></tr></thead><tbody id="c19Rows"></tbody></table></div></details>'
   +'<div style="margin-top:8px"><button id="c19Copy" class="b-btn" type="button">COPY C19 REPORT</button> <span id="c19Err" class="b-meta" style="color:#b91c1c"></span></div>';
  const col=document.querySelector(".b-col")||document.body;
  col.insertBefore(sec,col.firstChild);
  document.getElementById("c19Copy").onclick=function(){
    try{
      if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(lastReport);}
      else{const ta=document.createElement("textarea");ta.value=lastReport;document.body.appendChild(ta);ta.select();document.execCommand("copy");document.body.removeChild(ta);}
    }catch(e){document.getElementById("c19Err").textContent="Copy error: "+(e&&e.message||e);}
  };
}
function render(){
  ensureUI();
  const $=id=>document.getElementById(id),pc=x=>(x*100).toFixed(1)+"%";
  const rows=getRows(),live=liveOk(),res=run(rows),map=settleAndLog(rows,res.target,res.call,live),st=stats(map);
  const pass=st.n>=500&&st.ci[0]>0.5263&&st.net>0&&st.p<0.05;
  $("c19Pill").textContent=pass?"GATE PASSED":"SHADOW ONLY";
  $("c19Note").textContent=pass?"Gate pass hua. Naye data par dobara confirm karo.":"NO PROVEN EDGE: ye shadow estimate hai, bet lagane ka signal nahi.";
  const c=$("c19Call");
  if(!res.ready){c.textContent="WAIT (N<30)";c.className="c19val c19wait";}
  else if(!res.call){c.textContent="NO SIGNAL";c.className="c19val c19wait";}
  else{c.textContent=res.call;c.className="c19val "+(res.call==="BIG"?"c19big":"c19small");}
  $("c19Votes").textContent=res.ready?(res.big+" / "+res.small):"—";
  const sTxt=st.n?("Live N="+st.n+", W="+st.w+" ("+pc(st.acc)+"), 95%CI ["+pc(st.ci[0])+"–"+pc(st.ci[1])+"], p="+st.p.toFixed(3)+", @1.9x "+(st.net>=0?"+":"")+st.net.toFixed(1)+"u, breakeven 52.6%, coin-flip "+(st.cn?pc(st.cw/st.cn):"—")):"Live N=0 (abhi koi settled call nahi). Breakeven 52.6%.";
  $("c19Stats").textContent=sTxt;
  $("c19Rows").innerHTML=res.list.map(r=>"<tr><td>"+r.i+"</td><td>"+r.name+"</td><td>"+r.sig+"</td><td>"+(r.n?pc(r.acc)+" ("+r.n+")":"—")+"</td><td>"+(r.n?((r.net>=0?"+":"")+r.net.toFixed(1)+"u"):"—")+"</td></tr>").join("");
  const box=$("c19Chart");
  if(res.walks.length>=10){
    const W=340,H=90,pad=8,all=res.walks.concat(res.e10,res.e30),mn=Math.min.apply(null,all)-1,mx=Math.max.apply(null,all)+1,rng=(mx-mn)||1;
    const pts=a=>a.map((v,i)=>(pad+i*(W-2*pad)/Math.max(1,a.length-1)).toFixed(1)+","+(H-pad-((v-mn)/rng)*(H-2*pad)).toFixed(1)).join(" ");
    box.innerHTML='<svg viewBox="0 0 '+W+' '+H+'" style="width:100%;max-width:460px;height:86px;border:1px solid var(--b-line,#e2e8f0);border-radius:8px"><polyline fill="none" stroke="var(--b-ink,#0f172a)" stroke-width="1.5" points="'+pts(res.walks)+'"/><polyline fill="none" stroke="var(--b-accent,#2563eb)" stroke-width="1.2" stroke-dasharray="3,2" points="'+pts(res.e10)+'"/><polyline fill="none" stroke="var(--b-accent2,#d97706)" stroke-width="1.2" stroke-dasharray="3,2" points="'+pts(res.e30)+'"/></svg>';
  }else{box.textContent="";}
  lastReport="C19 REPORT ("+stateB.tf+")\n"+sTxt+"\nVote BIG/SMALL: "+res.big+"/"+res.small+" -> "+(res.call||"NO SIGNAL")+"\n"+res.list.map(r=>r.i+". "+r.name+" | "+r.sig+" | "+(r.n?pc(r.acc)+" ("+r.n+")":"-")).join("\n");
}
function showErr(e){const el=document.getElementById("c19Err");if(el)el.textContent="C19 error: "+(e&&e.message||e);}
const orig=renderB;
window.renderB=function(){let r;try{r=orig.apply(this,arguments);}finally{try{render();}catch(e){showErr(e);}}return r;};
try{render();}catch(e){showErr(e);}
})();
