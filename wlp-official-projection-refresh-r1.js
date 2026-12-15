/* WLP Official Projection automatic refresh R1 — existing Home foreground transport only.
 * Pure orchestration; the existing P1 verified installer remains the sole projection writer.
 * No study/history/Cloud data writes; no first-browser installation; no changes to transport.
 */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.WLPOfficialProjectionRefresh=api;})(typeof window!=='undefined'?window:this,function(){
'use strict';
const TABLES=Object.freeze(['cards','card_content','card_classification']);
const check=(ok,msg)=>{if(!ok)throw Error(msg);};
const sha=/^[a-f0-9]{64}$/i;
function eligible(active,pin){
 if(!active)return 'not-installed';
 check(active.source==='cloud'&&active.accountKey===pin.accountKey&&active.authorityKey===pin.authorityKey,'Official Projection account/Authority mismatch');
 check(typeof active.generation==='string'&&active.generation.length>10&&Number.isSafeInteger(active.count)&&active.count>=6660&&Number.isSafeInteger(active.cursor)&&active.cursor>=614&&sha.test(active.libraryManifestHash||''),'Unverified active Official Projection');
 check(active.cursor<=pin.cursor,'Official Projection is ahead of the Mirror');
 return active.cursor===pin.cursor?'current':'stale';
}
function relevant(changes,cards,prior,from,to){
 check(Array.isArray(changes),'Missing core change feed');
 let found=false,previous=from;
 for(const row of changes){
  check(TABLES.includes(row.table_name)&&typeof row.row_key==='string'&&row.row_key&&Number.isSafeInteger(Number(row.change_seq))&&Number(row.change_seq)>previous&&Number(row.change_seq)<=to,'Unverified core change feed');
  previous=Number(row.change_seq);
  const card=cards.get(row.row_key);
  // Known personal Draft-only changes do not warrant a full Official rebuild.
  // Unknown or removed rows are conservatively passed to the existing removal guard.
  if(prior.has(row.row_key)||!card||card.tombstone||card.payload?.status!=='draft'||card.payload?.origin_kind!=='personal')found=true;
 }
 return found;
}
async function run(d){
 if(!d.foreground())return {status:'not-foreground'};
 const pin=await d.pin();
 if(!pin)return {status:'not-ready'};
 const active=await d.active();
 const verdict=eligible(active,pin);
 if(verdict!=='stale')return {status:verdict,cursor:active?.cursor??null,count:active?.count??null};
 const changes=await d.changes(active.cursor,pin.cursor);
 if(!changes.length)return {status:'no-official-change',cursor:active.cursor,count:active.count};
 const ids=[...new Set(changes.map(x=>x.row_key))];
 const [cards,prior]=await Promise.all([d.cards(ids),d.prior(active.generation,ids)]);
 if(!relevant(changes,cards,prior,active.cursor,pin.cursor))return {status:'no-official-change',cursor:active.cursor,count:active.count};
 const pinned={...pin,generation:active.generation};
 await d.guard(pinned);
 const receipt=await d.install(pinned,library=>d.guard(pinned,library));
 check(receipt?.status==='PASS'&&receipt.cursor===pin.cursor&&Number.isSafeInteger(receipt.officialCount)&&receipt.officialCount>=active.count&&receipt.readback===receipt.officialCount,'Verified activation receipt missing');
 return {status:'updated',cursor:receipt.cursor,count:receipt.officialCount,added:receipt.delta?.added??null,changed:receipt.delta?.changed??null,retainedLegacyEdits:receipt.retainedLegacyEdits??0};
}
return Object.freeze({run,eligible,relevant,TABLES});
});
