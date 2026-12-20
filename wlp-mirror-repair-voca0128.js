/* Targeted one-time repair, no Cloud writes. */
(()=>{'use strict';
const PIN={"deviceHash":"512d63fe418a38c524aeca6d4ea88fb992db41862e72e8f74b2d7f10f1901eea","authority":{"candidateKey":"v3:79a35fbf0c693e5f6fddfbfbb778180b0f4da14ac5f9fc57456d7c7f12636fdc","headVersion":3,"snapshotManifestHash":"2ed3ad8fb1b9dfecfe9b66095f92ae644f8d0f88c5da5b752d06b26ca5897d63"},"cursor":2685,"beforeRowCount":23788,"beforeManifest":"914e115bb38c08c698ef7a6171691d14cc770bbee0bcad640735ac633a3cdcc9","newWids":["7663","7664","7665","7666","7667","7668","7669","7670","7671","7672","7673","7674","7675","7676","7677","7678","7679","7680","7681","7682","7683","7684","7685","7686","7687","7688","7689","7690","7691","7692","7693","7694","7695","7696","7697"],"updates":[{"wordId":4895,"cardId":"beff9eba-ea8a-5ade-b95a-5e5b71d7091a"},{"wordId":5173,"cardId":"cc9d5e4c-3231-5a7e-a886-4816eb8226c1"},{"wordId":3640,"cardId":"16fe9ce8-2692-53e1-93aa-1b784aba55da"},{"wordId":1529,"cardId":"1c56ee3f-73fa-53cc-8039-61024fc88154"},{"wordId":122,"cardId":"0779c128-5767-5074-9e03-2fa5ceb4b44e"}]};
const TABLES=['card_classification','card_content','card_learning_metadata','cards','learner_profile','learner_route_state','learning_alternative_situations','learning_alternatives','learning_events','learning_sessions','learning_situations','learning_state','study_build_cards','study_builds','study_context_cards','study_contexts','user_preferences'];
const STORES=[...TABLES,'sync_meta','sync_outbox'],META='authority_mirror',CURSOR='sync_cursor';
const $=id=>document.getElementById(id),assert=(v,m)=>{if(!v)throw Error(m);};
const stable=v=>Array.isArray(v)?v.map(stable):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().filter(k=>v[k]!==undefined).map(k=>[k,stable(v[k])])):v;
const str=v=>JSON.stringify(stable(v)),id=(t,k)=>t+'\u0000'+k,eq=(a,b)=>str(a)===str(b);
const sha=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,'0')).join('');
const req=r=>new Promise((ok,no)=>{r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});
const done=t=>new Promise((ok,no)=>{t.oncomplete=ok;t.onabort=()=>no(t.error||Error('Transaction aborted'));t.onerror=()=>no(t.error||Error('Transaction failed'));});
function open(name){return new Promise((ok,no)=>{const r=indexedDB.open(name,1);r.onupgradeneeded=()=>r.transaction.abort();r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error||Error(name+' missing'));r.onblocked=()=>no(Error(name+' blocked'));});}
function readStores(tx){return Promise.all(STORES.map(n=>req(tx.objectStore(n).getAll()))).then(a=>Object.fromEntries(STORES.map((n,i)=>[n,a[i]])));}
async function snapshot(db){const tx=db.transaction(STORES,'readonly'),end=done(tx);const [data]=await Promise.all([readStores(tx),end]);return data;}
function meta(data){return [data.sync_meta.find(r=>r.key===META),data.sync_meta.find(r=>r.key===CURSOR)];}
const clean=r=>({rowKey:String(r.rowKey),payloadHash:String(r.payloadHash),tombstone:Boolean(r.tombstone),payload:r.payload});
function mapLocal(data){const m=new Map();for(const t of TABLES)for(const r of data[t]){assert(!m.has(id(t,r.rowKey)),'Duplicate local identity');m.set(id(t,r.rowKey),{tableName:t,...clean(r)});}return m;}
function mapCloud(s){assert(s.recordCount===s.records.length,'Cloud record count mismatch');const m=new Map();for(const r of s.records){if(r.tableName==='card_local_overrides')continue;assert(TABLES.includes(r.tableName),'Unexpected Cloud table '+r.tableName);const k=id(r.tableName,r.rowKey);assert(!m.has(k),'Duplicate Cloud identity');m.set(k,{tableName:r.tableName,...clean(r)});}return m;}
async function manifest(map){const a=[...map.values()].map(({tableName,rowKey,tombstone,payloadHash})=>({tableName,rowKey,tombstone,payloadHash}));a.sort((a,b)=>id(a.tableName,a.rowKey).localeCompare(id(b.tableName,b.rowKey)));return sha(str(a));}
function authOK(a){return Object.keys(PIN.authority).every(k=>a?.[k]===PIN.authority[k]);}
function isOfficial(c){return c&&!c.tombstone&&c.payload?.status==='active'&&c.payload?.origin_kind==='official'&&c.payload?.card_id===c.rowKey&&/^wid:\d+$/.test(String(c.payload?.legacy_key||''));}
async function officialProjection(){const db=await open('wlp-official-shadow-p1-v1');try{const tx=db.transaction('meta','readonly'),end=done(tx);const [active]=await Promise.all([req(tx.objectStore('meta').get('active')),end]);return active?.value;}finally{db.close();}}
function assertDevice(expected){assert(expected&&localStorage.getItem('wlp:device-id:v1')===expected,'Not the pinned affected browser/device.');}
async function verifyDevice(){const d=localStorage.getItem('wlp:device-id:v1');assert(d&&await sha(d)===PIN.deviceHash,'Not the pinned affected browser/device.');return d;}
async function verifyBoundary(s){const b=await window.WLPCanonicalLibraryShadowReader.boundary();assert(b.accountKey===s.accountKey&&authOK(b.authority)&&b.cursor===PIN.cursor,'Cloud boundary changed. Do not apply.');await verifyDevice();assertDevice(s.deviceKey);const p=await officialProjection();assert(p?.accountKey===s.accountKey&&Number(p.cursor)===PIN.cursor&&Number(p.count)===7245,'Official projection account/count/cursor mismatch.');}
async function plan(data,s){
 await verifyDevice();assertDevice(s.deviceKey);assert(s.userId&&/^[a-f0-9]{64}$/i.test(s.accountKey)&&authOK(s.authority)&&s.cursor===PIN.cursor,'Unexpected device, account, Authority or cursor.');
 const [m,c]=meta(data);assert(m&&c&&m.deviceKey===s.deviceKey&&m.userId===s.userId,'Local Mirror identity mismatch');
 assert(authOK(m)&&authOK(c)&&m.lastSyncCursor===PIN.cursor&&m.materializedSyncCursor===PIN.cursor&&c.lastSyncCursor===PIN.cursor,'Local Mirror Authority/cursor mismatch.');
 assert(data.sync_outbox.length===0,'Pending Outbox is not empty.');
 const local=mapLocal(data),cloud=mapCloud(s),before=await manifest(local),after=await manifest(cloud);
 assert(before===m.materializedManifestHash&&before===c.materializedManifestHash&&local.size===m.materializedCanonicalRowCount&&local.size===c.materializedCanonicalRowCount,'Local Mirror receipt mismatch.');
 const expected=new Map(),newIds=new Set();
 for(const row of cloud.values())if(row.tableName==='cards'&&isOfficial(row)&&PIN.newWids.includes(row.payload.legacy_key.slice(4)))newIds.add(row.rowKey);
 assert(newIds.size===35,'Reviewed new Official card identities differ.');
 for(const cardId of newIds)for(const table of ['cards','card_content','card_classification'])expected.set(id(table,cardId),'added');
 for(const row of PIN.updates){const card=cloud.get(id('cards',row.cardId));assert(isOfficial(card)&&card.payload.legacy_key==='wid:'+row.wordId,'Reviewed update identity differs');expected.set(id('card_content',row.cardId),'changed');}
 const evidence=new Map(s.records.map(r=>[id(r.tableName,r.rowKey),r]));
 const seqs=new Set();
 for(const [k] of expected){const r=evidence.get(k);assert(r&&!r.tombstone&&r.lastOperation==='restore'&&Number.isSafeInteger(r.lastChangeSeq)&&r.lastChangeSeq>2574&&r.lastChangeSeq<=2684,'Reviewed publication evidence differs: '+k);seqs.add(r.lastChangeSeq);}
 assert(seqs.size===110,'Publication sequence evidence is incomplete.');
 const changes=[];
 for(const [k,r] of local)assert(cloud.has(k),'Local-only Canonical row: '+r.tableName+'/'+r.rowKey);
 for(const [k,r] of cloud){
   const old=local.get(k);if(eq(old,r))continue;
   const kind=expected.get(k);
   assert(kind&&((kind==='added'&&!old)||(kind==='changed'&&old&&!old.tombstone)),'Unexpected difference: '+r.tableName+'/'+r.rowKey);
   assert(!r.tombstone&&r.payload?.card_id===r.rowKey&&await sha(str(r.payload))===r.payloadHash,'Invalid target payload: '+r.rowKey);
   if(old)assert(await sha(str(old.payload))===old.payloadHash&&old.payload?.card_id===r.rowKey,'Invalid prior content: '+r.rowKey);
   changes.push({table:r.tableName,key:r.rowKey,kind,before:old?clean(old):null,after:clean(r)});
 }
 const officialCount=[...cloud.values()].filter(r=>r.tableName==='cards'&&isOfficial(r)).length;
 assert(officialCount===7245,'Unexpected Cloud Official count');
 assert(changes.length===0||(changes.length===110&&local.size===PIN.beforeRowCount&&before===PIN.beforeManifest&&cloud.size===local.size+105),'Mirror differs from the pinned 110-row incident; no write allowed.');
 return {data,s,changes,before,after,beforeCount:local.size,afterCount:cloud.size,officialCount};
}
let candidate=null,report=null,busy=false,saved=false;
function ui(){ $('preview').disabled=busy;$('report').disabled=busy||!report;$('backup').disabled=busy||!candidate?.changes.length;$('confirm').disabled=busy||!saved;$('apply').disabled=busy||!saved||!candidate?.changes.length||$('confirm').value!=='REPAIR LOCAL MIRROR'; }
function status(x){$('status').textContent=JSON.stringify(x,null,2);}
function download(x,name){const u=URL.createObjectURL(new Blob([JSON.stringify(x,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=u;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),2000);}
function summary(p,status){return {status,cursor:PIN.cursor,localRowsBefore:p.beforeCount,cloudRows:p.afterCount,added:p.changes.filter(x=>x.kind==='added').length,changed:p.changes.filter(x=>x.kind==='changed').length,removed:0,officialCards:p.officialCount,pendingOutbox:0,localManifestBefore:p.before,targetManifest:p.after,learningDraftLocalEditWrites:0,cloudWrites:0};}
async function preview(){busy=true;candidate=null;report=null;saved=false;$('confirm').value='';ui();let db;try{status({status:'CHECKING — authenticated Cloud snapshot; please wait'});await verifyDevice();const reader=window.WLPCanonicalLibraryShadowReader;assert(reader?.readMirrorBootstrap,'Verified reader unavailable');db=await open('wlp-cloud-v1');const data=await snapshot(db),s=await reader.readMirrorBootstrap();await verifyBoundary(s);candidate=await plan(data,s);report=summary(candidate,candidate.changes.length?'PREVIEW_PASS_NO_WRITES':'ALREADY_CONVERGED_NO_WRITES');status(report);}catch(e){candidate=null;report={status:'BLOCKED_NO_WRITES',reason:String(e.message||e)};status(report);}finally{db?.close();busy=false;ui();}}
async function apply(){if(!candidate||!saved||busy||$('confirm').value!=='REPAIR LOCAL MIRROR')return;busy=true;ui();let db,committed=false;try{
 const p=candidate;status({status:'RECHECKING — local receipt and Cloud boundary'});await verifyBoundary(p.s);db=await open('wlp-cloud-v1');
 const tx=db.transaction(STORES,'readwrite'),end=done(tx);
 try{
   const live=await readStores(tx);assertDevice(p.s.deviceKey);assert(eq(live,p.data),'Local Mirror/Outbox changed since preview.');
   for(const x of p.changes)tx.objectStore(x.table).put(x.after);
   const [m,c]=meta(live),stamp=new Date().toISOString();
   tx.objectStore('sync_meta').put({...m,materializedManifestHash:p.after,materializedCanonicalRowCount:p.afterCount,materializedAt:stamp,revisionSource:'voca0128-targeted-local-mirror-repair-r4'});
   tx.objectStore('sync_meta').put({...c,materializedManifestHash:p.after,materializedCanonicalRowCount:p.afterCount});
 }catch(e){try{tx.abort();}catch(_){}await end.catch(()=>{});throw e;}
 await end;committed=true;
 const readback=await snapshot(db),remaining=await plan(readback,p.s);assert(remaining.changes.length===0&&remaining.before===p.after,'Post-commit validation failed.');
 await verifyBoundary(p.s);report={...summary(p,'REPAIR_PASS'),verifiedLocalRows:remaining.beforeCount,verifiedManifest:remaining.before,verifiedOutbox:0};status(report);
 }catch(e){report={status:committed?'COMMITTED_RECHECK_REQUIRED':'BLOCKED_NO_WRITES',reason:String(e.message||e)};status(report);}finally{db?.close();candidate=null;saved=false;busy=false;ui();}}
$('preview').addEventListener('click',preview);$('report').addEventListener('click',()=>download(report,'wlp-voca0128-mirror-repair-result.json'));
$('backup').addEventListener('click',()=>{if(!candidate||busy)return;download({format:'WLP_TARGETED_MIRROR_BACKUP_VOCA0128',cursor:PIN.cursor,meta:candidate.data.sync_meta,rows:candidate.changes.map(x=>({table:x.table,key:x.key,before:x.before})),manifest:candidate.before},'wlp-voca0128-local-repair-backup-PRIVATE.json');saved=true;ui();});
$('confirm').addEventListener('input',ui);$('apply').addEventListener('click',apply);ui();
})();
