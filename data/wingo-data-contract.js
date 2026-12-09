(function(root){
"use strict";
function canonicalPeriod(value){const s=String(value==null?"":value).trim();if(!/^\d+$/.test(s))return"";try{return BigInt(s).toString();}catch(_){return"";}}
function normalizeRecords(records){
 const by=new Map(),conflicts=new Set();
 (Array.isArray(records)?records:[]).forEach(row=>{const period=canonicalPeriod(row&&row.period),number=Number(row&&row.number);if(!period||!Number.isInteger(number)||number<0||number>9)return;if(by.has(period)&&by.get(period).number!==number){conflicts.add(period);return;}if(!by.has(period))by.set(period,{period,number});});
 conflicts.forEach(p=>by.delete(p));
 return [...by.values()].sort((a,b)=>BigInt(a.period)<BigInt(b.period)?-1:BigInt(a.period)>BigInt(b.period)?1:0);
}
function actualLabel(number,market){if(!Number.isInteger(number)||number<0||number>9)return null;if(market==="NUMBER")return String(number);if(market==="BIG_SMALL")return number>=5?"BIG":"SMALL";return number===0?"RED/VIOLET":number===5?"GREEN/VIOLET":number%2===0?"RED":"GREEN";}
function predictionHit(prediction,number,market){
 if(!Number.isInteger(number)||number<0||number>9||prediction==null)return false;
 if(market==="NUMBER")return Number(prediction)===number;
 if(market==="BIG_SMALL")return String(prediction)===(number>=5?"BIG":"SMALL");
 if(prediction==="VIOLET")return number===0||number===5;
 if(prediction==="RED/VIOLET")return number===0;
 if(prediction==="GREEN/VIOLET")return number===5;
 if(prediction==="RED")return number%2===0;
 return prediction==="GREEN"&&number%2===1;
}
function baselineFor(prediction,market){if(market==="NUMBER")return .1;if(market==="BIG_SMALL")return .5;return prediction==="VIOLET"?.2:prediction==="RED/VIOLET"||prediction==="GREEN/VIOLET"?.1:.5;}
root.WingoDataContract=Object.freeze({canonicalPeriod,normalizeRecords,actualLabel,predictionHit,baselineFor});
})(typeof self!=="undefined"?self:globalThis);
