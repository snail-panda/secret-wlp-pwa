/* WLP v1.8.6.400 — Account Restore receiver + Draft-to-Official/Local Edit/Draft CRUD + proven foreground Canonical transport.
   Production scope:
   - foreground source auto-push is enabled for the already-proven Study / Review action shapes;
   - state + event: studied, studied_removed, review, review_removed, attention_set;
   - event-only: attention_suggestion_kept, Card Study encounter/interaction events, completed Standard Practice events, interpreted AI Practice events, and append-only Standard rating corrections;
   - session-only: one completed Standard or query-gated AI Practice learning_sessions insert;
   - normal Home, Review, Study-card, Progress, Study Hub, Deck Browser, and Learning Metadata pages perform foreground checks on page load and debounced foreground resume;
   - a pre-existing pending outbox is auto-retried only when every row is transportEligible production data and every action group independently forms an already-proven supported shape;
   - multiple independent supported actionIds are recovered one action at a time, preserving each original actionId/mutationId and clearing only the acknowledged action rows after atomic local commit;
   - unsupported, diagnostic/candidate, non-pending, or malformed action groups are never auto-pushed and continue to defer to manual Cloud Shadow fallback;
   - single-flight is preserved; a receiver request queued during another sync runs only after any queued source action;
   - normal successful/no-op/deferred sync is silent; ?wlpAutoSyncAudit=1 exposes diagnostics/export;
   - the last successful material sync receipt is persisted locally so audit can inspect/export it even after a later no-op;
   - exporting diagnostics temporarily suppresses focus/visibility resume checks so Safari download UI cannot trigger a redundant receiver pull;
   - transient receiver-only network failures are deferred without replacing the safe Last Sync receipt; true blocking failures still surface diagnostics automatically;
   - ?wlpAutoSyncReceiver=0 disables default page-load and foreground-resume receiver pulls;
   - the legacy ?wlpAutoSyncReceiverCanary=1 diagnostic receiver remains available for compatibility.
   Any failure preserves the source outbox for the proven manual Cloud Shadow fallback.
   No Service Worker/background sync is used. */
(() => {
  'use strict';

  const APP_VERSION='1.8.6.400-account-restore-receiver-r5';
  const REPORT_FORMAT='WLP_CANONICAL_FOREGROUND_SYNC',REPORT_VERSION=1,REPORT_MODE='foreground-sync-draft-promote';
  const RECEIVER_FLAG='wlpAutoSyncReceiverCanary';
  const RECEIVER_DISABLE_FLAG='wlpAutoSyncReceiver';
  const RECOVERY_DISABLE_FLAG='wlpPendingOutboxRecovery';
  const AUDIT_FLAG='wlpAutoSyncAudit';
  const LAST_RECEIPT_KEY='WLP Canonical Foreground Sync Last Receipt V1';
  const PAIR_EVENT_TYPES=new Set(['studied','studied_removed','review','review_removed','attention_set']);
  const EVENT_ONLY_TYPES=new Set(['attention_suggestion_kept']);
  const STANDARD_EVENT_STREAM='standard',AI_EVENT_STREAM='ai',ACTIVITY_EVENT_STREAM='activity',INTERACTION_EVENT_STREAM='interaction',STANDARD_EVENT_TYPE='event',STANDARD_RATING_CORRECTION_TYPE='rating_correction';
  const CARD_INTERACTION_ACTIONS=new Set(['flip','audio_play','record_start','record_save','google_search','jp_search','image_search','external_reference','youglish']);
  const APPLY_RPC='wlp_sync_apply_incremental_action_v1';
  const CURSOR_ACK_RPC='wlp_sync_ack_cursor_v1';
  const CHANGE_TABLE='wlp_sync_changes_v1';
  const MUTATION_TABLE='wlp_sync_mutations_v1';
  const ACK_TABLE='wlp_sync_action_acknowledgements_v1';
  const DB_NAME='wlp-cloud-v1',DB_VERSION=1,META_STORE='sync_meta',OUTBOX_STORE='sync_outbox',META_KEY='authority_mirror',CURSOR_KEY='sync_cursor';
  const DRAFT_STORAGE_KEY='wlp:local-additions:v1',DRAFT_FIELDS=['Word','IPA','Part of Speech','Definition','Synonym(s)','Example Sentence','Note(s)','Category','Source'];
  const LOCAL_OVERRIDE_STORAGE_KEY='wlp:local-overrides:v1',LOCAL_OVERRIDE_TABLE='card_local_overrides';
  const SHADOW_DB='wlp-cloud-shadow-v0',SHADOW_DB_VERSION=1,SHADOW_META='meta',CONFIG_KEY='supabase_config',SESSION_KEY='supabase_session';
  const BASE={key:'v3:79a35fbf0c693e5f6fddfbfbb778180b0f4da14ac5f9fc57456d7c7f12636fdc',head:3,manifest:'2ed3ad8fb1b9dfecfe9b66095f92ae644f8d0f88c5da5b752d06b26ca5897d63',rows:21425};
  const CANONICAL_TABLES=Object.freeze(['card_classification','card_content','card_learning_metadata','cards','learner_profile','learner_route_state','learning_alternative_situations','learning_alternatives','learning_events','learning_sessions','learning_situations','learning_state','study_build_cards','study_builds','study_context_cards','study_contexts','user_preferences']);
  const RESUME_DEBOUNCE_MS=220,RESUME_COOLDOWN_MS=1200,EXPORT_RESUME_GUARD_MS=5000;
  const state={busy:false,report:null,lastReceipt:null,panel:null,status:null,detail:null,exportButton:null,pendingSourceRun:null,pendingReceiverRun:null,resumeTimer:null,lastReceiverRequestAt:0,suppressResumeUntil:0,defaultReceiverEnabled:false,pendingOutboxRecoveryEnabled:true,pageKind:'',auditEnabled:false,sourceFailure:null,recoveryBatch:null};

  const clone=v=>v==null?v:JSON.parse(JSON.stringify(v));
  function stableValue(v){if(Array.isArray(v))return v.map(stableValue);if(v&&typeof v==='object'){const o={};Object.keys(v).sort().forEach(k=>{if(v[k]!==undefined)o[k]=stableValue(v[k]);});return o;}return v;}
  const stableStringify=v=>JSON.stringify(stableValue(v));
  const identity=(t,k)=>`${t}\u0000${k}`;
  async function sha256(text){const d=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(String(text)));return [...new Uint8Array(d)].map(x=>x.toString(16).padStart(2,'0')).join('');}
  function req(r){return new Promise((res,rej)=>{r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error||new Error('IndexedDB request failed.'));});}
  function txDone(tx){return new Promise((res,rej)=>{tx.oncomplete=()=>res();tx.onabort=()=>rej(tx.error||new Error('IndexedDB transaction aborted.'));tx.onerror=()=>rej(tx.error||new Error('IndexedDB transaction failed.'));});}
  function isTransientReceiverNetworkError(error){const m=String(error?.message||error||'').toLowerCase();return m==='load failed'||m.includes('failed to fetch')||m.includes('networkerror')||m.includes('network request failed')||m.includes('network connection was lost');}

  function readLastReceipt(){
    try{const raw=localStorage.getItem(LAST_RECEIPT_KEY);if(!raw)return null;const r=JSON.parse(raw),summary=r?.summary||{};if(r?.format!==REPORT_FORMAT||summary.pass!==true||Number(summary.changeRows||0)<=0)return null;return r;}catch(_){return null;}
  }
  function persistLastReceipt(report){
    const summary=report?.summary||{};if(report?.format!==REPORT_FORMAT||summary.pass!==true||Number(summary.changeRows||0)<=0)return false;
    try{localStorage.setItem(LAST_RECEIPT_KEY,JSON.stringify(report));state.lastReceipt=clone(report);return true;}catch(_){return false;}
  }
  function isMeaningfulReport(report){return Boolean(report?.summary?.pass===true&&Number(report?.summary?.changeRows||0)>0);}
  function exportableReport(){if(state.report?.summary?.pass===false)return state.report;if(isMeaningfulReport(state.report))return state.report;return state.lastReceipt||state.report||null;}
  function lastReceiptSummary(){const r=state.lastReceipt,s=r?.summary||{};if(!r)return'';const cursor=(s.cursorBefore!=null&&s.cursorAfter!=null)?`cursor ${s.cursorBefore} → ${s.cursorAfter}`:`cursor ${s.cursorAfter??'?'}`;const target=s.wordId?`WID${s.wordId} ${s.eventType||''}`.trim():(s.sessionId?`${s.sessionOnlyShape==='ai-session'?'AI':'Standard'} session ${s.sessionId}`:(s.eventType||s.role||'sync'));return`Last Sync · ${s.role||'sync'} · ${target} · ${cursor} · ${r.generatedAt||''}`;}
  function updateExportButton(){if(!state.exportButton)return;const report=exportableReport();state.exportButton.disabled=!report;state.exportButton.textContent=report&&report===state.lastReceipt&&!isMeaningfulReport(state.report)&&state.report?.summary?.pass!==false?'Export Last Sync JSON':'Export JSON';}
  function detailWithLastReceipt(detail=''){const last=state.auditEnabled?lastReceiptSummary():'';return[detail,last].filter(Boolean).join(' · ');}
  // UI-only revision: no floating overlay; diagnostics remain available in normal page flow.
  function makePanel(){
    if(state.panel)return;
    const box=document.createElement('details');
    box.id='wlp-auto-sync-canary-box';box.open=state.auditEnabled;
    box.style.cssText='box-sizing:border-box;position:static;max-width:100%;min-width:0;margin:0 0 12px;padding:8px 12px;background:#f5f8f3;border:1px solid rgba(31,55,39,.24);border-radius:10px;font:13px/1.4 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#1c2d22;overflow-wrap:anywhere;';
    box.innerHTML='<summary style="cursor:pointer;font-weight:600;padding:4px 0;">Cloud sync details</summary><div style="padding-top:6px" aria-live="polite"><strong style="display:block;font-size:12px">Canonical Foreground Sync · v400 R5</strong><div id="wlp-auto-sync-canary-status" style="margin-top:4px">Waiting…</div><div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px"><button id="wlp-auto-sync-canary-export" type="button" disabled>Export JSON</button></div><div id="wlp-auto-sync-canary-detail" style="margin-top:7px;font-size:12px;opacity:.82"></div></div>';
    const main=document.querySelector('main');if(main){main.prepend(box);}else{document.body.prepend(box);}
    state.panel=box;state.panelSummary=box.querySelector('summary');state.status=box.querySelector('#wlp-auto-sync-canary-status');state.detail=box.querySelector('#wlp-auto-sync-canary-detail');state.exportButton=box.querySelector('#wlp-auto-sync-canary-export');
    state.exportButton.style.cssText='font:inherit;padding:6px 8px;border:1px solid #aeb9b1;border-radius:8px;background:#f7faf7;color:#1c2d22;';state.exportButton.addEventListener('click',exportReport);updateExportButton();
  }
  function setStatus(text,ok=null,detail='',options={}){if(!state.panel&&!state.auditEnabled&&!options.forcePanel)return;makePanel();state.status.textContent=text;state.status.style.fontWeight=ok===null?'500':'700';state.status.style.color=ok===true?'#18794e':ok===false?'#b42318':'#1c2d22';state.panelSummary.textContent=ok===false?'Cloud sync needs attention · Details':ok===true?'Cloud sync · Details':'Cloud sync · Details';state.panelSummary.style.color=state.status.style.color;state.detail.textContent=detailWithLastReceipt(detail);updateExportButton();}
  function exportReport(){const report=exportableReport();if(!report)return;const now=Date.now();state.suppressResumeUntil=now+EXPORT_RESUME_GUARD_MS;state.lastReceiverRequestAt=now;if(state.resumeTimer){clearTimeout(state.resumeTimer);state.resumeTimer=null;}const blob=new Blob([JSON.stringify(report,null,2)],{type:'application/json;charset=utf-8'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=`wlp-canonical-foreground-sync-${report.summary?.role||'audit'}-${String(report.generatedAt||new Date().toISOString()).replace(/[:.]/g,'-')}.json`;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),0);}

  function openDb(){return new Promise((res,rej)=>{let upgrading=false;const r=indexedDB.open(DB_NAME,DB_VERSION);r.onupgradeneeded=()=>{upgrading=true;try{r.transaction.abort();}catch(_){}};r.onsuccess=()=>{const db=r.result;if(upgrading){db.close();rej(new Error('wlp-cloud-v1 is not already installed at schema v1.'));return;}const required=[...CANONICAL_TABLES,META_STORE,OUTBOX_STORE],missing=required.filter(s=>!db.objectStoreNames.contains(s));if(missing.length){db.close();rej(new Error(`Missing IndexedDB store(s): ${missing.join(', ')}`));return;}res(db);};r.onerror=()=>rej(r.error||new Error('Could not open wlp-cloud-v1.'));r.onblocked=()=>rej(new Error('Opening wlp-cloud-v1 is blocked by another WLP tab.'));});}
  async function getMeta(db,key){const tx=db.transaction(META_STORE,'readonly'),v=await req(tx.objectStore(META_STORE).get(key));await txDone(tx);return v||null;}
  async function getAllOutbox(db){const tx=db.transaction(OUTBOX_STORE,'readonly'),v=await req(tx.objectStore(OUTBOX_STORE).getAll());await txDone(tx);return Array.isArray(v)?v:[];}
  async function getRow(db,store,key){const tx=db.transaction(store,'readonly'),v=await req(tx.objectStore(store).get(key));await txDone(tx);return v||null;}

  function openShadowDb(){return new Promise((res,rej)=>{let upgrading=false;const r=indexedDB.open(SHADOW_DB,SHADOW_DB_VERSION);r.onupgradeneeded=()=>{upgrading=true;try{r.transaction.abort();}catch(_){}};r.onsuccess=()=>{const db=r.result;if(upgrading){db.close();rej(new Error('Supabase Shadow configuration database is not installed.'));return;}if(!db.objectStoreNames.contains(SHADOW_META)){db.close();rej(new Error('Supabase Shadow metadata store is missing.'));return;}res(db);};r.onerror=()=>rej(r.error||new Error('Could not open Supabase Shadow metadata.'));});}
  async function shadowGet(key){const db=await openShadowDb();try{const tx=db.transaction(SHADOW_META,'readonly'),v=await req(tx.objectStore(SHADOW_META).get(key));await txDone(tx);return v||null;}finally{db.close();}}
  async function shadowPut(value){const db=await openShadowDb();try{const tx=db.transaction(SHADOW_META,'readwrite');tx.objectStore(SHADOW_META).put(value);await txDone(tx);}finally{db.close();}}
  async function authRequest(config,path,body){const headers={'Content-Type':'application/json',apikey:config.publishableKey};const response=await fetch(`${config.url}${path}`,{method:'POST',headers,body:JSON.stringify(body)}),text=await response.text();let data=null;try{data=text?JSON.parse(text):null;}catch{data=text;}if(!response.ok)throw new Error(data?.msg||data?.message||data?.error_description||data?.error||`Supabase Auth request failed (${response.status}).`);return data;}
  // Only passive default receiver checks may defer a genuinely unconfigured browser.
  // Existing databases, source actions, explicit audit and real storage faults are not masked.
  function probeExistingDb(name){return new Promise((resolve,reject)=>{
    let absent=false;const r=indexedDB.open(name);
    r.onupgradeneeded=event=>{if(event.oldVersion===0){absent=true;try{r.transaction.abort();}catch(error){reject(error);}}else{try{r.transaction.abort();}catch(_){}reject(new Error('Unexpected database upgrade during setup check.'));}};
    r.onsuccess=()=>{if(absent){r.result.close();reject(new Error('Unexpected database creation during setup check.'));}else resolve(r.result);};
    r.onerror=()=>{if(absent&&r.error?.name==='AbortError')resolve(null);else reject(r.error||new Error('Could not check existing WLP database.'));};
    r.onblocked=()=>reject(new Error('Checking existing WLP database is blocked by another tab.'));
  });}
  async function unconfiguredBrowser(){
    // databases() is a read-only fast path where supported; older WebKit falls back to abort-on-create.
    let names=null;
    if(typeof indexedDB.databases==='function'){try{names=new Set((await indexedDB.databases()).map(x=>x.name));}catch(_){}}
    if(names?.has(DB_NAME))return false;
    if(!names){const canonical=await probeExistingDb(DB_NAME);if(canonical){canonical.close();return false;}}
    if(names&&!names.has(SHADOW_DB))return true;
    const shadow=await probeExistingDb(SHADOW_DB);if(!shadow)return true;
    try{
      if(!shadow.objectStoreNames.contains(SHADOW_META))return false;
      const tx=shadow.transaction(SHADOW_META,'readonly'),done=txDone(tx),store=tx.objectStore(SHADOW_META);
      const [config,saved]=await Promise.all([req(store.get(CONFIG_KEY)),req(store.get(SESSION_KEY)),done]);
      // A configured or partially initialized Cloud account must still expose genuine setup errors.
      return !config&&!saved;
    }finally{shadow.close();}
  }
  async function cloudContext(){
    const config=await shadowGet(CONFIG_KEY),saved=await shadowGet(SESSION_KEY);if(!config?.url||!config?.publishableKey)throw new Error('Supabase configuration is missing. Open Cloud Shadow and configure it first.');if(!saved?.accessToken||!saved?.refreshToken||!saved?.userId)throw new Error('Saved Supabase session is missing. Open Cloud Shadow and sign in first.');let session=saved;
    if(Number(session.expiresAt||0)<=Date.now()+60000){const data=await authRequest(config,'/auth/v1/token?grant_type=refresh_token',{refresh_token:session.refreshToken}),expiresIn=Math.max(60,Number(data.expires_in||3600));session={key:SESSION_KEY,accessToken:data.access_token,refreshToken:data.refresh_token,userId:data.user?.id||session.userId,email:data.user?.email||session.email||'',expiresAt:Date.now()+expiresIn*1000,savedAt:new Date().toISOString()};if(!session.userId)throw new Error('Supabase refresh did not return a user ID.');await shadowPut(session);}
    async function rest(path,options={}){const headers={apikey:config.publishableKey,Authorization:`Bearer ${session.accessToken}`,...(options.headers||{})};if(options.body!=null)headers['Content-Type']='application/json';const response=await fetch(`${String(config.url).replace(/\/+$/,'')}/rest/v1/${path}`,{method:options.method||'GET',headers,body:options.body==null?undefined:JSON.stringify(options.body)}),text=await response.text();let data=null;try{data=text?JSON.parse(text):null;}catch{data=text;}if(!response.ok)throw new Error(data?.message||data?.details||data?.hint||`Supabase Data API request failed (${response.status}).`);return{data,response};}
    async function fetchPaged(table,select,extra=''){const size=1000,out=[];for(let from=0;;from+=size){const to=from+size-1,suffix=extra?`&${extra}`:'',r=await rest(`${table}?select=${encodeURIComponent(select)}${suffix}`,{headers:{Range:`${from}-${to}`,Prefer:'count=exact'}}),rows=Array.isArray(r.data)?r.data:[];out.push(...rows);if(rows.length<size)break;const total=Number((r.response.headers.get('content-range')||'').split('/')[1]);if(Number.isFinite(total)&&out.length>=total)break;}return out;}
    return{config,session,rest,fetchPaged};
  }

  async function fetchHead(a){const rows=await a.fetchPaged('wlp_canonical_authority_heads','candidate_key,head_version,snapshot_manifest_hash,canonical_row_count,migration_version','order=promoted_at.desc');if(rows.length!==1)throw new Error(`Expected one ACTIVE Authority Head, found ${rows.length}.`);return rows[0];}
  async function fetchChangesAfter(a,cursor){return a.fetchPaged(CHANGE_TABLE,'change_seq,candidate_key,head_version,table_name,row_key,operation,changed_fields,mutation_id,action_id,device_key,payload_hash,payload,tombstone,server_at',`change_seq=gt.${Number(cursor||0)}&order=change_seq.asc`);}
  async function fetchChangesForAction(a,actionId){return a.fetchPaged(CHANGE_TABLE,'change_seq,candidate_key,head_version,table_name,row_key,operation,changed_fields,mutation_id,action_id,device_key,payload_hash,payload,tombstone,server_at',`action_id=eq.${encodeURIComponent(actionId)}&order=change_seq.asc`);}
  async function fetchChangesForTable(a,tableName,restoreBoundary=null){
    const bound=restoreBoundary===null?'':`&candidate_key=eq.${encodeURIComponent(BASE.key)}&head_version=eq.${BASE.head}&change_seq=lte.${restoreBoundary.cursor}`;
    const rows=await a.fetchPaged(CHANGE_TABLE,'change_seq,candidate_key,head_version,table_name,row_key,operation,changed_fields,mutation_id,action_id,device_key,payload_hash,payload,tombstone,server_at',`table_name=eq.${encodeURIComponent(tableName)}${bound}&order=change_seq.asc`);
    if(restoreBoundary&&rows.some(x=>x.table_name!==tableName||x.candidate_key!==BASE.key||Number(x.head_version)!==BASE.head||!Number.isSafeInteger(Number(x.change_seq))||Number(x.change_seq)>restoreBoundary.cursor))throw Error('Account Restore overlay feed escaped committed boundary.');
    return rows;
  }
  function latestChangePerRow(rows){const map=new Map();for(const row of Array.isArray(rows)?rows:[]){const key=String(row?.row_key||'');if(!key)continue;const prev=map.get(key);if(!prev||Number(row?.change_seq||0)>Number(prev?.change_seq||0))map.set(key,row);}return[...map.values()];}
  async function fetchMutationsForAction(a,actionId){return a.fetchPaged(MUTATION_TABLE,'mutation_id,device_key,action_id,table_name,row_key,status,result,received_at,applied_at',`action_id=eq.${encodeURIComponent(actionId)}&order=received_at.asc`);}
  async function fetchAck(a,actionId){const rows=await a.fetchPaged(ACK_TABLE,'action_id,device_key,candidate_key,head_version,mutation_ids,status,acknowledged_at,result',`action_id=eq.${encodeURIComponent(actionId)}`);return rows[0]||null;}
  function firstActionOnly(rows){
    if(!Array.isArray(rows)||!rows.length)return[];
    const actionId=String(rows[0]?.action_id||'');if(!actionId)return[];
    const out=[];for(const row of rows){if(String(row?.action_id||'')!==actionId)break;out.push(row);}return out;
  }
  async function matchingRemoteOfficialBootstrap(rows,sourceRows){
    if(!Array.isArray(rows)||!Array.isArray(sourceRows)||sourceShape(sourceRows)!=='official-card-bootstrap')return[];
    const wanted=new Set(sourceRows.map(x=>`${String(x?.tableName||'')}|${String(x?.rowKey||'')}`));
    const grouped=new Map();
    for(const row of rows){const actionId=String(row?.action_id||'');if(!actionId)continue;let g=grouped.get(actionId);if(!g){g=[];grouped.set(actionId,g);}g.push(row);}
    for(const group of grouped.values()){
      if(group.length!==2)continue;
      const got=new Set(group.map(x=>`${String(x?.table_name||'')}|${String(x?.row_key||'')}`));
      if(got.size===wanted.size&&[...wanted].every(x=>got.has(x))){try{const verified=await verifyChanges(group);if(verified?.changeShape==='official-card-bootstrap')return group;}catch(_){}}
    }
    return[];
  }
  async function exactRemoteOfficialBootstrap(a,sourceRows,actionId){
    if(!Array.isArray(sourceRows)||sourceShape(sourceRows)!=='official-card-bootstrap'||!String(actionId||''))return[];
    const rows=await fetchChangesForAction(a,String(actionId));
    if(rows.length!==2)return[];
    const wanted=new Set(sourceRows.map(x=>`${String(x?.tableName||'')}|${String(x?.rowKey||'')}`));
    const got=new Set(rows.map(x=>`${String(x?.table_name||'')}|${String(x?.row_key||'')}`));
    if(got.size!==wanted.size||![...wanted].every(x=>got.has(x)))return[];
    try{const verified=await verifyChanges(rows);return verified?.changeShape==='official-card-bootstrap'?rows:[];}catch(_){return[];}
  }
  function sourceShape(rows){
    if(!Array.isArray(rows))return null;
    const states=rows.filter(x=>x?.tableName==='learning_state'),events=rows.filter(x=>x?.tableName==='learning_events'),sessions=rows.filter(x=>x?.tableName==='learning_sessions'),metadata=rows.filter(x=>x?.tableName==='card_learning_metadata'),situations=rows.filter(x=>x?.tableName==='learning_situations'),alternatives=rows.filter(x=>x?.tableName==='learning_alternatives'),links=rows.filter(x=>x?.tableName==='learning_alternative_situations'),classifications=rows.filter(x=>x?.tableName==='card_classification'),cards=rows.filter(x=>x?.tableName==='cards'),contents=rows.filter(x=>x?.tableName==='card_content'),localOverrides=rows.filter(x=>x?.tableName===LOCAL_OVERRIDE_TABLE);
    if(rows.length===2&&cards.length===1&&contents.length===1&&states.length===0&&events.length===0&&sessions.length===0&&metadata.length===0&&situations.length===0&&alternatives.length===0&&links.length===0&&cards[0]?.mutationKind==='insert'&&contents[0]?.mutationKind==='insert'){
      const official=cards[0]?.canonicalOfficialCardBootstrap===true&&contents[0]?.canonicalOfficialCardBootstrap===true;
      const draft=cards[0]?.canonicalDraftCreate===true&&contents[0]?.canonicalDraftCreate===true;
      if(official&&!draft)return'official-card-bootstrap';
      if(draft&&!official)return'draft-card-create';
      return null;
    }
    if(rows.length===2&&cards.length===1&&contents.length===1&&states.length===0&&events.length===0&&sessions.length===0&&metadata.length===0&&situations.length===0&&alternatives.length===0&&links.length===0&&classifications.length===0&&cards[0]?.mutationKind==='upsert'&&contents[0]?.mutationKind==='upsert'&&cards[0]?.canonicalDraftPromote===true&&contents[0]?.canonicalDraftPromote===true)return'draft-card-promote';
    if(rows.length===2&&cards.length===1&&contents.length===1&&states.length===0&&events.length===0&&sessions.length===0&&metadata.length===0&&situations.length===0&&alternatives.length===0&&links.length===0&&classifications.length===0&&cards[0]?.mutationKind==='upsert'&&contents[0]?.mutationKind==='upsert'&&cards[0]?.canonicalDraftDelete===true&&contents[0]?.canonicalDraftDelete===true)return'draft-card-delete';
    if(rows.length===1&&localOverrides.length===1&&localOverrides[0]?.mutationKind==='upsert'&&localOverrides[0]?.canonicalLocalEditWrite===true)return'local-edit';
    if(rows.length===1&&states.length===0&&events.length===0&&sessions.length===0&&metadata.length===0&&situations.length===0&&alternatives.length===0&&links.length===0&&classifications.length===0&&cards.length===0&&contents.length===1&&contents[0]?.mutationKind==='upsert'&&contents[0]?.canonicalDraftEdit===true)return'draft-card-edit';
    if(rows.length===2&&states.length===1&&events.length===1&&sessions.length===0&&metadata.length===0&&situations.length===0&&alternatives.length===0)return'state-event';
    if(rows.length===2&&states.length===0&&events.length===0&&sessions.length===0&&metadata.length===1&&situations.length===1&&alternatives.length===0&&metadata[0]?.mutationKind==='upsert'&&situations[0]?.mutationKind==='upsert')return'metadata-situation';
    if(rows.length===2&&states.length===0&&events.length===0&&sessions.length===0&&metadata.length===1&&situations.length===0&&alternatives.length===1&&metadata[0]?.mutationKind==='upsert'&&alternatives[0]?.mutationKind==='upsert')return'metadata-alternative';
    if(rows.length===4&&states.length===0&&events.length===0&&sessions.length===0&&metadata.length===1&&situations.length===0&&alternatives.length===1&&links.length===2&&metadata[0]?.mutationKind==='upsert'&&alternatives[0]?.mutationKind==='upsert'&&links.every(x=>x?.mutationKind==='upsert'))return'metadata-alternative-link';
    if(rows.length===1&&states.length===0&&events.length===1&&sessions.length===0&&metadata.length===0&&situations.length===0&&alternatives.length===0)return'event-only';
    if(rows.length===1&&states.length===0&&events.length===0&&sessions.length===1&&metadata.length===0&&situations.length===0&&alternatives.length===0&&sessions[0]?.mutationKind==='insert')return'session-only';
    if(rows.length===1&&states.length===0&&events.length===0&&sessions.length===0&&metadata.length===1&&situations.length===0&&alternatives.length===0&&metadata[0]?.mutationKind==='upsert')return'metadata-only';
    if(rows.length===1&&states.length===0&&events.length===0&&sessions.length===0&&metadata.length===0&&situations.length===1&&alternatives.length===0&&situations[0]?.mutationKind==='upsert')return'situation-only';
    if(rows.length===1&&states.length===0&&events.length===0&&sessions.length===0&&metadata.length===0&&situations.length===0&&alternatives.length===1&&classifications.length===0&&alternatives[0]?.mutationKind==='upsert')return'alternative-only';
    if(rows.length===1&&states.length===0&&events.length===0&&sessions.length===0&&metadata.length===0&&situations.length===0&&alternatives.length===0&&classifications.length===1&&classifications[0]?.mutationKind==='upsert')return'classification-only';
    return null;
  }
  function pendingOutboxRecoveryPlan(rows,{preferredActionId=''}={}){
    if(!Array.isArray(rows)||rows.length===0)return{recoverable:false,reason:'empty'};
    if(rows.some(x=>x?.transportEligible!==true||x?.diagnosticOnly===true||x?.candidateOnly===true))return{recoverable:false,reason:'unsupported flags'};
    if(rows.some(x=>String(x?.status||'pending')!=='pending'))return{recoverable:false,reason:'non-pending status'};
    const grouped=new Map();
    rows.forEach((row,index)=>{const actionId=String(row?.actionId||'');if(!actionId)return;let g=grouped.get(actionId);if(!g){g={actionId,rows:[],firstIndex:index,createdAt:String(row?.createdAt||'')};grouped.set(actionId,g);}g.rows.push(row);const created=String(row?.createdAt||'');if(created&&(!g.createdAt||created<g.createdAt))g.createdAt=created;});
    if(grouped.size===0||[...grouped.values()].reduce((n,g)=>n+g.rows.length,0)!==rows.length)return{recoverable:false,reason:'missing actionId'};
    const actions=[];
    for(const group of grouped.values()){
      try{const verified=validateSourceActionRows(group.rows);actions.push({...group,shape:verified.shape});}
      catch(error){return{recoverable:false,reason:`unsupported action ${group.actionId}: ${error?.message||String(error)}`};}
    }
    actions.sort((a,b)=>{const ac=a.createdAt||'',bc=b.createdAt||'';if(ac&&bc&&ac!==bc)return ac.localeCompare(bc);if(ac&&!bc)return-1;if(!ac&&bc)return 1;return a.firstIndex-b.firstIndex;});
    const preferred=String(preferredActionId||'');
    const selected=preferred?actions.find(x=>x.actionId===preferred):actions[0];
    if(!selected)return{recoverable:false,reason:`expected actionId ${preferred} is not pending`};
    return{recoverable:true,shape:selected.shape,actionId:selected.actionId,selectedRows:selected.rows.slice(),actionCount:actions.length,actions:actions.map(x=>({actionId:x.actionId,shape:x.shape,rowCount:x.rows.length,createdAt:x.createdAt||''}))};
  }
  async function fingerprintMirror(db){const rows=[];for(const store of CANONICAL_TABLES){const tx=db.transaction(store,'readonly'),items=await req(tx.objectStore(store).getAll());await txDone(tx);for(const item of items)rows.push({tableName:store,rowKey:String(item.rowKey),tombstone:Boolean(item.tombstone),payloadHash:String(item.payloadHash)});}rows.sort((a,b)=>identity(a.tableName,a.rowKey).localeCompare(identity(b.tableName,b.rowKey)));return{rows,rowCount:rows.length,manifestHash:await sha256(stableStringify(rows))};}
  function stateLabel(payload){const p=payload||{};if(Boolean(p.known)&&!Boolean(p.review))return'studied';if(Boolean(p.review)){const level=String(p.review_level||'').toLowerCase();return level?`review:${level}`:'review';}return'neutral';}
  function eventOnlyKind(canonicalEvent){const e=canonicalEvent||{},type=String(e.event_type||''),stream=String(e.source_stream||'');if(type==='attention_suggestion_kept'&&stream==='interaction')return'review-keep';if(type==='event'&&stream===ACTIVITY_EVENT_STREAM)return'card-study-encounter';if(type==='event'&&stream===INTERACTION_EVENT_STREAM)return'card-study-interaction';if(type===STANDARD_EVENT_TYPE&&stream===STANDARD_EVENT_STREAM)return'standard-event';if(type===STANDARD_RATING_CORRECTION_TYPE&&stream===STANDARD_EVENT_STREAM)return'standard-rating-correction';if(type==='event'&&stream===AI_EVENT_STREAM)return'ai-event';return'';}
  function verifyEventOnlyPayload(canonicalEvent){const e=canonicalEvent||{},legacy=e.payload||{},kind=eventOnlyKind(e);if(kind==='review-keep'){const from=String(legacy.fromLevel||'').toLowerCase(),to=String(legacy.suggestedLevel||'').toLowerCase();if(String(legacy.action||'')!=='attention_suggestion_kept'||String(legacy.source||'')!=='review-hub'||!['light','medium','high'].includes(from)||!['light','medium','high'].includes(to)||from===to)throw new Error('Event-only Keep payload is invalid.');return kind;}if(kind==='card-study-encounter'){const sourceEventId=String(e.source_event_id||''),wordId=String(e.legacy_word_id??''),legacyWordId=String(legacy.wordId??''),timestamp=Number(legacy.timestamp||0),source=String(legacy.source||'');if(!sourceEventId||!wordId||legacyWordId!==wordId||String(legacy.type||'')!=='study'||String(legacy.action||'')!=='encounter'||!Number.isFinite(timestamp)||timestamp<=0||!['source-deck','review-deck','study-set','solo'].includes(source)||!String(e.occurred_at||'')||!String(e.completed_at||''))throw new Error('Event-only Card Study encounter payload is invalid.');return kind;}if(kind==='card-study-interaction'){const sourceEventId=String(e.source_event_id||''),wordId=String(e.legacy_word_id??''),legacyWordId=String(legacy.wordId??''),timestamp=Number(legacy.timestamp||0),source=String(legacy.source||''),action=String(legacy.action||'');if(!sourceEventId||!wordId||legacyWordId!==wordId||!CARD_INTERACTION_ACTIONS.has(action)||!Number.isFinite(timestamp)||timestamp<=0||!['source-deck','review-deck','study-set','solo'].includes(source)||!String(e.occurred_at||'')||!String(e.completed_at||''))throw new Error('Event-only Card Study interaction payload is invalid.');return kind;}if(kind==='standard-event'){const sourceEventId=String(e.source_event_id||''),legacyEventId=String(legacy.eventId??legacy.event_id??legacy.id??''),wordId=String(e.legacy_word_id??''),legacyWordId=String(legacy.wordId??'');if(!sourceEventId||legacyEventId!==sourceEventId||!wordId||legacyWordId!==wordId||!String(legacy.completedAt||legacy.completed_at||''))throw new Error('Event-only Standard Practice payload is invalid.');return kind;}if(kind==='ai-event'){const sourceEventId=String(e.source_event_id||''),legacyEventId=String(legacy.eventId??legacy.event_id??legacy.id??''),wordId=String(e.legacy_word_id??''),legacyWordId=String(legacy.wordId??''),sessionId=String(legacy.sessionId??legacy.session_id??''),status=String(legacy.interpretationStatus||'');if(!sourceEventId||legacyEventId!==sourceEventId||!wordId||legacyWordId!==wordId||!sessionId||status!=='interpreted'||!legacy.interpreterResult||typeof legacy.interpreterResult!=='object'||!String(legacy.createdAt||legacy.timestamp||''))throw new Error('Event-only AI Practice payload is invalid.');return kind;}if(kind==='standard-rating-correction'){const wordId=String(e.legacy_word_id??''),legacyWordId=String(legacy.wordId??''),rating=String(legacy.rating||''),previous=String(legacy.previousRating||''),supersedes=String(e.supersedes_event_id||''),root=String(legacy.originalCanonicalEventId||''),declaredSupersedes=String(legacy.supersedesEventId||supersedes),originalEventId=String(legacy.originalEventId||'');const validPrevious=!previous||['got-it','almost','not-yet','no-idea'].includes(previous);if(String(legacy.action||'')!=='standard_rating_correction'||String(legacy.source||'')!=='standard-practice-history'||!wordId||legacyWordId!==wordId||!['got-it','almost','not-yet','no-idea'].includes(rating)||!validPrevious||rating===previous||!String(legacy.ratingUpdatedAt||'')||!supersedes||!root||!originalEventId||declaredSupersedes!==supersedes)throw new Error('Event-only Standard Practice rating correction payload is invalid.');return kind;}throw new Error(`Event-only Foreground Sync event shape is unsupported (${String(e.source_stream||'missing')}:${String(e.event_type||'missing')}).`);}
  function verifySessionPayload(canonicalSession){
    const row=canonicalSession||{},legacy=row.payload||{},sourceId=String(row.source_session_id||''),legacyId=String(legacy.sessionId??legacy.session_id??legacy.id??''),sessionType=String(row.session_type||'');
    if(!sourceId||legacyId!==sourceId||String(row.status||'')!=='completed'||!String(row.started_at||'')||!String(row.ended_at||''))throw new Error('Completed-session envelope is invalid.');
    if(sessionType==='standard'){
      if(String(legacy.status||'')!=='completed'||!String(legacy.completedAt||legacy.completed_at||'')||!Array.isArray(legacy.experiences)||legacy.experiences.length<1)throw new Error('Standard Practice completed-session payload is invalid.');
      return 'standard-session';
    }
    if(sessionType==='ai'){
      const completed=Number(legacy.completed||0),total=Number(legacy.total||0),turns=Array.isArray(legacy.turns)?legacy.turns:[];
      if(String(legacy.startedAt||'')!==String(row.started_at||'')||String(legacy.endedAt||'')!==String(row.ended_at||'')||!Number.isInteger(completed)||completed<1||!Number.isInteger(total)||total<completed||turns.length!==completed||turns.some(turn=>!String(turn?.eventId||'')))throw new Error('AI Practice completed-session payload is invalid.');
      return 'ai-session';
    }
    throw new Error(`Completed-session type is unsupported (${sessionType||'missing'}).`);
  }
  function verifyMetadataPayload(change){
    const payload=change?.payload||{};
    if(String(change?.table_name||'')!=='card_learning_metadata'||String(change?.operation||'')!=='upsert'||!payload||typeof payload!=='object'||String(payload.card_id||'')!==String(change?.row_key||''))throw new Error('Learning Metadata parent-row change is invalid.');
    if(!String(payload.metadata_id||'')||!String(payload.version_id||'')||Number(payload.revision||0)<1)throw new Error('Learning Metadata parent-row lineage is incomplete.');
    return 'learning-metadata-parent';
  }
  function verifySituationPayload(change){
    const payload=change?.payload||{},operation=String(change?.operation||''),isDelete=operation==='delete'||Boolean(change?.tombstone);
    if(String(change?.table_name||'')!=='learning_situations'||!['upsert','delete'].includes(operation)||!payload||typeof payload!=='object'||String(payload.situation_id||'')!==String(change?.row_key||'')||!String(payload.card_id||''))throw new Error('Learning Metadata Situation-row change is invalid.');
    if(!String(payload.source_situation_id||'')||!String(payload.version_id||'')||Number(payload.revision||0)<1)throw new Error('Learning Metadata Situation-row lineage is incomplete.');
    if(isDelete&&(!Boolean(change?.tombstone)||!String(payload.deleted_at||'')))throw new Error('Learning Metadata Situation tombstone change is incomplete.');
    if(!isDelete&&Boolean(change?.tombstone))throw new Error('Learning Metadata Situation upsert may not be tombstoned.');
    return isDelete?'learning-metadata-situation-tombstone':'learning-metadata-situation';
  }
  function verifyAlternativePayload(change){
    const payload=change?.payload||{};
    if(String(change?.table_name||'')!=='learning_alternatives'||String(change?.operation||'')!=='upsert'||!payload||typeof payload!=='object'||String(payload.alternative_id||'')!==String(change?.row_key||'')||!String(payload.card_id||''))throw new Error('Learning Metadata Alternative-row change is invalid.');
    if(!String(payload.source_alternative_id||'')||!String(payload.version_id||'')||Number(payload.revision||0)<1)throw new Error('Learning Metadata Alternative-row lineage is incomplete.');
    return 'learning-metadata-alternative';
  }
  function verifyAlternativeLinkPayload(change){
    const payload=change?.payload||{};
    if(String(change?.table_name||'')!=='learning_alternative_situations'||String(change?.operation||'')!=='upsert'||!payload||typeof payload!=='object'||String(payload.link_id||'')!==String(change?.row_key||'')||!String(payload.alternative_id||'')||!String(payload.situation_id||''))throw new Error('Learning Metadata Alternative/Situation link-row change is invalid.');
    return Boolean(change?.tombstone)?'learning-metadata-alternative-link-tombstone':'learning-metadata-alternative-link-active';
  }
  function verifyClassificationPayload(change){
    const payload=change?.payload||{};
    if(String(change?.table_name||'')!=='card_classification'||String(change?.operation||'')!=='upsert'||!payload||typeof payload!=='object'||String(payload.card_id||'')!==String(change?.row_key||''))throw new Error('Classification-row change is invalid.');
    if(Number(payload.revision||0)<1||!Array.isArray(payload.entry_types)||!Array.isArray(payload.usage_tags)||!Array.isArray(payload.topic_tags)||!Array.isArray(payload.discovery_tags)||!String(payload.updated_at||''))throw new Error('Classification-row payload is incomplete.');
    return 'card-classification';
  }
  function verifyLocalOverridePayload(change){
    const payload=change?.payload||{},op=String(change?.operation||''),deleted=Boolean(change?.tombstone)||op==='delete';
    if(String(change?.table_name||'')!==LOCAL_OVERRIDE_TABLE||!['upsert','delete'].includes(op)||!payload||typeof payload!=='object'||String(payload.card_id||'')!==String(change?.row_key||''))throw new Error('Local Edit override change is invalid.');
    if(!/^\d+$/.test(String(payload.legacy_word_id??''))||Number(payload.revision||0)<1||!String(payload.updated_at||'')||!String(payload.updated_by_device||'')||!String(payload.base_official_content_hash||''))throw new Error('Local Edit override payload is incomplete.');
    if(deleted&&!String(payload.deleted_at||''))throw new Error('Local Edit revert change is missing deleted_at.');
    if(!deleted&&String(payload.deleted_at||''))throw new Error('Active Local Edit change may not contain deleted_at.');
    return deleted?'local-edit-revert':'local-edit-upsert';
  }
  function validateSourceActionRows(rows){
    if(!Array.isArray(rows)||rows.length===0)throw new Error('Source action has no outbox rows.');
    if(rows.some(x=>x?.transportEligible!==true||x?.diagnosticOnly===true||x?.candidateOnly===true))throw new Error('Source action contains unsupported flags.');
    if(rows.some(x=>String(x?.status||'pending')!=='pending'))throw new Error('Source action contains non-pending rows.');
    const actionIds=[...new Set(rows.map(x=>String(x?.actionId||'')))];if(actionIds.length!==1||!actionIds[0])throw new Error('Source action rows do not share one actionId.');
    const shape=sourceShape(rows);if(!shape)throw new Error(`Unsupported source action shape (${rows.length} row(s)).`);
    const eventMutation=rows.find(x=>x?.tableName==='learning_events'),sessionMutation=rows.find(x=>x?.tableName==='learning_sessions'),metadataMutation=rows.find(x=>x?.tableName==='card_learning_metadata'),situationMutation=rows.find(x=>x?.tableName==='learning_situations'),alternativeMutation=rows.find(x=>x?.tableName==='learning_alternatives'),classificationMutation=rows.find(x=>x?.tableName==='card_classification'),localOverrideMutation=rows.find(x=>x?.tableName===LOCAL_OVERRIDE_TABLE),linkMutations=rows.filter(x=>x?.tableName==='learning_alternative_situations'),cardMutation=rows.find(x=>x?.tableName==='cards'),contentMutation=rows.find(x=>x?.tableName==='card_content'),eventType=String(eventMutation?.payload?.event_type||'');
    if(shape==='official-card-bootstrap'){if(String(cardMutation?.rowKey||'')!==String(cardMutation?.payload?.card_id||'')||String(contentMutation?.rowKey||'')!==String(contentMutation?.payload?.card_id||'')||String(cardMutation?.rowKey||'')!==String(contentMutation?.rowKey||'')||cardMutation?.precondition?.rowMustBeAbsent!==true||contentMutation?.precondition?.rowMustBeAbsent!==true||String(cardMutation?.payload?.legacy_key||'')!==`wid:${String(cardMutation?.payload?.word_id??'')}`)throw new Error('Official card bootstrap source mutation pair is invalid.');}
    if(shape==='draft-card-create'){
      const cardId=String(cardMutation?.rowKey||''),localId=String(cardMutation?.payload?.origin_ref||''),legacy=String(cardMutation?.payload?.legacy_key||'');
      const valid=Boolean(cardId&&localId&&cardId===String(cardMutation?.payload?.card_id||'')&&cardId===String(contentMutation?.rowKey||'')&&cardId===String(contentMutation?.payload?.card_id||'')&&cardMutation?.precondition?.rowMustBeAbsent===true&&contentMutation?.precondition?.rowMustBeAbsent===true&&legacy===`draft:${localId}`&&String(cardMutation?.payload?.status||'')==='draft'&&String(cardMutation?.payload?.origin_kind||'')==='personal'&&(cardMutation?.payload?.word_id==null||String(cardMutation?.payload?.word_id||'')==='')&&String(contentMutation?.payload?.migration_source||'')==='draft-canonical-create');
      if(!valid)throw new Error('Draft card create source mutation pair is invalid.');
    }
    if(shape==='draft-card-promote'){
      const cardId=String(cardMutation?.rowKey||''),contentId=String(contentMutation?.rowKey||''),cardPayload=cardMutation?.payload||{},contentPayload=contentMutation?.payload||{},localId=String(cardPayload.origin_ref||''),wordId=String(cardPayload.word_id??'');
      const valid=Boolean(cardId&&cardId===contentId&&cardId===String(cardPayload.card_id||'')&&cardId===String(contentPayload.card_id||'')&&localId&&/^\d+$/.test(wordId)&&String(cardPayload.legacy_key||'')===`wid:${wordId}`&&String(cardPayload.status||'')==='active'&&String(cardPayload.origin_kind||'')==='official'&&String(cardMutation?.precondition?.payloadHash||'')&&String(contentMutation?.precondition?.payloadHash||'')&&cardMutation?.canonicalDraftPromote===true&&contentMutation?.canonicalDraftPromote===true&&Number(cardPayload.row_version||0)>=2&&Number(contentPayload.row_version||0)>=2&&String(contentPayload.migration_source||'')==='draft-canonical-promote'&&!String(cardPayload.deleted_at||'')&&!String(contentPayload.deleted_at||''));
      if(!valid)throw new Error('Draft card promote source mutation pair is invalid.');
    }
    if(shape==='draft-card-delete'){
      const cardId=String(cardMutation?.rowKey||''),contentId=String(contentMutation?.rowKey||''),cardPayload=cardMutation?.payload||{},contentPayload=contentMutation?.payload||{},localId=String(cardPayload.origin_ref||'');
      const valid=Boolean(cardId&&cardId===contentId&&cardId===String(cardPayload.card_id||'')&&cardId===String(contentPayload.card_id||'')&&localId&&String(cardPayload.legacy_key||'')===`draft:${localId}`&&String(cardPayload.status||'')==='draft'&&String(cardPayload.origin_kind||'')==='personal'&&(cardPayload.word_id==null||String(cardPayload.word_id||'')==='')&&String(cardMutation?.precondition?.payloadHash||'')&&String(contentMutation?.precondition?.payloadHash||'')&&String(cardPayload.deleted_at||'')&&String(contentPayload.deleted_at||'')&&String(contentPayload.migration_source||'')==='draft-canonical-delete');
      if(!valid)throw new Error('Draft card delete source mutation pair is invalid.');
    }
    if(shape==='local-edit'){
      const payload=localOverrideMutation?.payload||{},rowMatches=String(localOverrideMutation?.rowKey||'')===String(payload.card_id||''),baseHash=String(localOverrideMutation?.precondition?.payloadHash||''),createMissing=localOverrideMutation?.precondition?.mustBeMissing===true&&!baseHash,revert=localOverrideMutation?.canonicalLocalEditRevert===true;
      const valid=Boolean(rowMatches&&localOverrideMutation?.canonicalLocalEditWrite===true&&/^\d+$/.test(String(payload.legacy_word_id??''))&&Number(payload.revision||0)>=1&&String(payload.updated_at||'')&&String(payload.updated_by_device||'')&&String(payload.base_official_content_hash||'')&&((createMissing&&!revert&&!String(payload.deleted_at||''))||(Boolean(baseHash)&&((revert&&String(payload.deleted_at||''))||(!revert&&!String(payload.deleted_at||''))))));
      if(!valid)throw new Error('Local Edit source mutation is invalid.');
    }
    if(shape==='draft-card-edit'){
      const cardId=String(contentMutation?.rowKey||''),baseHash=String(contentMutation?.precondition?.payloadHash||''),payload=contentMutation?.payload||{};
      const valid=Boolean(cardId&&cardId===String(payload.card_id||'')&&baseHash&&contentMutation?.canonicalDraftEdit===true&&String(payload.migration_source||'')==='draft-canonical-edit'&&Number(payload.row_version||0)>=2&&String(payload.updated_at||'')&&String(payload.source_payload_hash||''));
      if(!valid)throw new Error('Draft card edit source mutation is invalid.');
    }
    if(shape==='state-event'&&!PAIR_EVENT_TYPES.has(eventType))throw new Error(`State/event event type is unsupported (${eventType||'missing'}).`);
    if(shape==='event-only')verifyEventOnlyPayload(eventMutation?.payload||{});
    if(shape==='session-only')verifySessionPayload(sessionMutation?.payload||{});
    if(shape==='metadata-only'&&(String(metadataMutation?.rowKey||'')!==String(metadataMutation?.payload?.card_id||'')||!String(metadataMutation?.precondition?.payloadHash||'')))throw new Error('Learning Metadata source mutation is invalid.');
    if(shape==='situation-only'&&(String(situationMutation?.rowKey||'')!==String(situationMutation?.payload?.situation_id||'')||!String(situationMutation?.payload?.card_id||'')||!String(situationMutation?.precondition?.payloadHash||'')))throw new Error('Learning Metadata Situation source mutation is invalid.');
    if(shape==='alternative-only'&&(String(alternativeMutation?.rowKey||'')!==String(alternativeMutation?.payload?.alternative_id||'')||!String(alternativeMutation?.payload?.card_id||'')||!String(alternativeMutation?.precondition?.payloadHash||'')))throw new Error('Learning Metadata Alternative source mutation is invalid.');
    if(shape==='classification-only'){
      const rowMatches=String(classificationMutation?.rowKey||'')===String(classificationMutation?.payload?.card_id||'');
      const baseHash=String(classificationMutation?.precondition?.payloadHash||'');
      const createMissing=classificationMutation?.precondition?.mustBeMissing===true&&classificationMutation?.canonicalClassificationCreate===true&&!baseHash;
      const updateExisting=Boolean(baseHash)&&classificationMutation?.precondition?.mustBeMissing!==true;
      if(!rowMatches||(!createMissing&&!updateExisting))throw new Error('Classification source mutation is invalid.');
    }
    if(shape==='metadata-situation'){
      if(String(metadataMutation?.rowKey||'')!==String(metadataMutation?.payload?.card_id||'')||!String(metadataMutation?.precondition?.payloadHash||''))throw new Error('Learning Metadata compound parent mutation is invalid.');
      if(String(situationMutation?.rowKey||'')!==String(situationMutation?.payload?.situation_id||'')||!String(situationMutation?.payload?.card_id||'')||!String(situationMutation?.precondition?.payloadHash||''))throw new Error('Learning Metadata compound Situation mutation is invalid.');
      if(String(situationMutation?.payload?.card_id||'')!==String(metadataMutation?.rowKey||''))throw new Error('Learning Metadata compound parent/Situation card identity mismatch.');
    }
    if(shape==='metadata-alternative'){
      if(String(metadataMutation?.rowKey||'')!==String(metadataMutation?.payload?.card_id||'')||!String(metadataMutation?.precondition?.payloadHash||''))throw new Error('Learning Metadata compound parent mutation is invalid.');
      if(String(alternativeMutation?.rowKey||'')!==String(alternativeMutation?.payload?.alternative_id||'')||!String(alternativeMutation?.payload?.card_id||'')||!String(alternativeMutation?.precondition?.payloadHash||''))throw new Error('Learning Metadata compound Alternative mutation is invalid.');
      if(String(alternativeMutation?.payload?.card_id||'')!==String(metadataMutation?.rowKey||''))throw new Error('Learning Metadata compound parent/Alternative card identity mismatch.');
    }
    if(shape==='metadata-alternative-link'){
      if(String(metadataMutation?.rowKey||'')!==String(metadataMutation?.payload?.card_id||'')||!String(metadataMutation?.precondition?.payloadHash||''))throw new Error('Alternative-link compound parent mutation is invalid.');
      if(String(alternativeMutation?.rowKey||'')!==String(alternativeMutation?.payload?.alternative_id||'')||!String(alternativeMutation?.payload?.card_id||'')||!String(alternativeMutation?.precondition?.payloadHash||''))throw new Error('Alternative-link compound Alternative mutation is invalid.');
      if(String(alternativeMutation?.payload?.card_id||'')!==String(metadataMutation?.rowKey||''))throw new Error('Alternative-link parent/Alternative card identity mismatch.');
      if(linkMutations.length!==2)throw new Error('Alternative-link compound requires exactly two link mutations.');
      const oldLink=linkMutations.find(x=>String(x?.payload?.deleted_at||'')),newLink=linkMutations.find(x=>!String(x?.payload?.deleted_at||''));
      if(!oldLink||!newLink||oldLink===newLink)throw new Error('Alternative-link compound could not classify old/new link rows.');
      if(String(oldLink?.rowKey||'')!==String(oldLink?.payload?.link_id||'')||String(newLink?.rowKey||'')!==String(newLink?.payload?.link_id||''))throw new Error('Alternative-link row identity mismatch.');
      if(String(oldLink?.payload?.alternative_id||'')!==String(alternativeMutation?.rowKey||'')||String(newLink?.payload?.alternative_id||'')!==String(alternativeMutation?.rowKey||''))throw new Error('Alternative-link Alternative identity mismatch.');
      if(!String(oldLink?.precondition?.payloadHash||'')||newLink?.precondition?.mustBeMissing!==true)throw new Error('Alternative-link preconditions are invalid.');
      if(String(oldLink?.payload?.situation_id||'')===String(newLink?.payload?.situation_id||''))throw new Error('Alternative-link switch must target a different Situation.');
    }
    return{shape,actionId:actionIds[0],eventMutation,sessionMutation,metadataMutation,situationMutation,alternativeMutation,classificationMutation,linkMutations,cardMutation,contentMutation,eventType};
  }


  // R4: a source action is not a proof that every preceding Cloud action was
  // materialized. Inspect the ordered feed, verify complete earlier actions,
  // and retain the whole outbox until each predecessor is committed in order.
  const r4Scope=(row,remote)=>{
    const p=(remote?row.payload:(row.payload||row.patch))||{},table=String(remote?row.table_name:row.tableName),key=String(remote?row.row_key:row.rowKey);
    if(!table||!key||key==='undefined')throw new Error('R4 cannot prove action row identity.');
    const tokens=new Set([identity(table,key)]);
    const add=(k,v)=>{if(v!=null&&String(v))tokens.add(k+':'+String(v));};
    add('card',p.card_id||p.cardId);add('word',p.word_id||p.wordId||p.legacy_word_id);add('session',p.session_id||p.sessionId||p.source_session_id);
    add('situation',p.situation_id);add('alternative',p.alternative_id);
    if(/^wid:\d+$/.test(String(p.legacy_key||'')))add('word',String(p.legacy_key).slice(4));
    if(['cards','card_content','card_classification','card_local_overrides','card_learning_metadata','learning_state'].includes(table))add('card',key);
    if(table==='learning_sessions')add('session',key);
    if(table==='learning_situations')add('situation',key);
    if(table==='learning_alternatives')add('alternative',key);
    if(![...tokens].some(x=>!x.includes('\u0000')))throw new Error('R4 action scope is not independently identifiable.');
    return tokens;
  };
  // R5: independent immutable encounter/interaction events commute even on
  // the same card. Keep the R4 ordered-feed, ledger and transaction checks.
  // Do not relax this for state pairs, card edits, corrections or sessions.
  function r5StudyAppendIdentity(row,remote){
    const table=remote?row?.table_name:row?.tableName;
    const key=String((remote?row?.row_key:row?.rowKey)||'');
    const p=row?.payload||{};
    if(table!=='learning_events'||(remote?row?.operation:row?.mutationKind)!=='append'||
      !key||String(p.event_id||'')!==key||!String(p.source_event_id||'')||
      !String(p.card_id||'')||p.session_id!=null||p.supersedes_event_id!=null||
      row.tombstone===true||(!remote&&row?.precondition?.rowMustBeAbsent!==true))return null;
    try{
      const kind=verifyEventOnlyPayload(p);
      if(!['card-study-encounter','card-study-interaction'].includes(kind))return null;
      if(!remote&&validateSourceActionRows([row]).shape!=='event-only')return null;
      return {key,sourceId:String(p.source_event_id),kind};
    }catch(_){return null;}
  }
  function r5CanWaitForStudyAppend(rows){
    return Array.isArray(rows)&&rows.length===1&&Boolean(r5StudyAppendIdentity(rows[0],false));
  }
  function r4AssertDisjoint(remoteRows,outbox){
    const pending=new Set(outbox.map(x=>String(x.actionId||'')));
    const remoteAppend=remoteRows.length===1?r5StudyAppendIdentity(remoteRows[0],true):null;
    for(const row of remoteRows){
      if(pending.has(String(row.action_id||'')))throw new Error('R4 predecessor is another locally pending action; preserve outbox for review.');
      const remoteScope=r4Scope(row,true);
      for(const staged of outbox){
        const stagedScope=r4Scope(staged,false);
        // Identity collision must block even if card/word scope does not match.
        // Only separate, individually validated append-only actions may use
        // the exception, and only when both event identities are distinct.
        const localAppend=outbox.filter(x=>String(x.actionId||'')===String(staged.actionId||'')).length===1?
          r5StudyAppendIdentity(staged,false):null;
        if(remoteAppend&&localAppend){
          if(remoteAppend.key===localAppend.key||remoteAppend.sourceId===localAppend.sourceId)
            throw new Error('R5 predecessor duplicates a pending study event identity; preserve outbox for review.');
          continue;
        }
        if([...remoteScope].some(x=>stagedScope.has(x)))throw new Error(
          'R5 predecessor overlaps staged changes; preserve outbox for review. Remote '+
          String(row.change_seq||'?')+' '+String(row.table_name||'?')+'/'+String(row.row_key||'?')+
          '; pending '+String(staged.tableName||'?')+'/'+String(staged.rowKey||'?')+'.');
      }
    }
  }
  async function r4CompletePrefix(a,pending,cursor){
    const first=firstActionOnly(pending);
    if(!first.length)throw new Error('R4 ordered Cloud feed has no complete first action.');
    let previous=cursor;
    for(const row of first){const n=Number(row.change_seq);if(!Number.isSafeInteger(n)||n<=previous)throw new Error('R4 Cloud feed is not strictly ordered.');previous=n;}
    const full=await fetchChangesForAction(a,String(first[0].action_id));
    if(stableStringify(full)!==stableStringify(first))throw new Error('R4 Cloud action is incomplete or interleaved; no cursor advance.');
    return first;
  }
  async function r4VerifyLedger(a,rows){
    const actionId=String(rows[0]?.action_id||''),ack=await fetchAck(a,actionId),mutations=await fetchMutationsForAction(a,actionId);
    const ids=rows.map(x=>String(x.mutation_id||'')).sort();
    if(!actionId||ids.some(x=>!x)||new Set(ids).size!==ids.length||ack?.status!=='applied'||String(ack.action_id)!==actionId||String(ack.candidate_key)!==BASE.key||Number(ack.head_version)!==BASE.head||!Array.isArray(ack.mutation_ids)||stableStringify(ack.mutation_ids.map(String).sort())!==stableStringify(ids)||mutations.length!==rows.length||stableStringify(mutations.filter(x=>x.status==='applied').map(x=>String(x.mutation_id)).sort())!==stableStringify(ids))throw new Error('R4 action ledger / ACK differs; no cursor advance.');
    for(const row of rows){const m=mutations.find(x=>String(x.mutation_id)===String(row.mutation_id));if(String(m.action_id)!==actionId||String(m.table_name)!==String(row.table_name)||String(m.row_key)!==String(row.row_key))throw Error('R4 action ledger row identity differs.');}
  }
  async function r4VerifyPredecessor(a,db,rows,outbox){
    r4AssertDisjoint(rows,outbox);
    const v=await verifyChanges(rows);await r4VerifyLedger(a,rows);
    if(v.changeShape==='account-restore'){
      const cardMap=new Map(rows.filter(x=>x.table_name==='cards').map(x=>[String(x.row_key),x.payload]));
      for(const row of rows){
        if(!['cards','card_content','card_classification'].includes(row.table_name)||row.tombstone)throw new Error('R4 non-Official Restore requires separate review before source push.');
        const card=cardMap.get(String(row.row_key))||(await getRow(db,'cards',String(row.row_key)))?.payload;
        if(!card||card.status!=='active'||card.origin_kind!=='official'||String(card.card_id)!==String(row.row_key)||String(row.payload?.card_id)!==String(row.row_key)||!/^wid:\d+$/.test(String(card.legacy_key||'')))throw new Error('R4 cannot prove Official Restore card identity.');
      }
    }
    return v;
  }
  async function r4DrainBeforeSource(a,db,meta,cursorMeta,outbox,targetAction,{mustFind=false}={}){
    let count=0;
    for(let steps=0;steps<100;steps++){
      const cursor=Number(meta.materializedSyncCursor??meta.lastSyncCursor??0);
      if(Number(cursorMeta?.lastSyncCursor)!==cursor)throw new Error('R4 inconsistent local cursor; no source advance.');
      const pending=await fetchChangesAfter(a,cursor);
      if(!pending.length){if(mustFind)throw new Error('R4 acknowledged source action missing from ordered feed.');return{meta,cursorMeta,count};}
      const first=await r4CompletePrefix(a,pending,cursor);
      if(String(first[0].action_id)===targetAction)return{meta,cursorMeta,count,first};
      if(mustFind&&!pending.some(x=>String(x.action_id)===targetAction))throw new Error('R4 acknowledged source action is outside the ordered feed.');
      const verified=await r4VerifyPredecessor(a,db,first,outbox);
      const applied=await applyLocal(db,first,meta,cursorMeta,false,[],{cursorFloor:cursor,pinnedOutbox:outbox});
      // Official publication restores need only their own Classification
      // projections; never force unrelated Draft or Local Edit migrations.
      if(verified.changeShape==='account-restore')for(const row of first)if(row.table_name==='card_classification')await materializeClassificationLocal(db,row);
      meta=await getMeta(db,META_KEY);cursorMeta=await getMeta(db,CURSOR_KEY);
      if(Number(meta.materializedSyncCursor)!==applied.cursorAfter||Number(cursorMeta.lastSyncCursor)!==applied.cursorAfter)throw new Error('R4 predecessor receipt changed.');
      count+=first.length;
    }
    throw new Error('R4 preceding action limit reached; preserved pending source for a later retry.');
  }

  async function verifyChanges(changes){
    if(Array.isArray(changes)&&changes.length&&changes.every(x=>String(x?.operation||'')==='restore')){
      if(changes.length>25000)throw new Error(`Account Restore receiver supports at most 25000 rows in one action, found ${changes.length}.`);
      const actionId=String(changes[0]?.action_id||'');if(!actionId)throw new Error('Account Restore change actionId is missing.');
      const allowed=new Set([...CANONICAL_TABLES,LOCAL_OVERRIDE_TABLE]);
      for(const x of changes){
        const tableName=String(x?.table_name||''),rowKey=String(x?.row_key||'');
        if(!allowed.has(tableName)||!rowKey)throw new Error(`Account Restore change ${x?.change_seq??'?'} targets unsupported identity ${tableName||'missing'}/${rowKey||'missing'}.`);
        if(!x.payload||typeof x.payload!=='object')throw new Error(`Account Restore change ${x.change_seq} has no payload.`);
        if(await sha256(stableStringify(x.payload))!==String(x.payload_hash||''))throw new Error(`Account Restore change ${x.change_seq} payload hash mismatch.`);
        if(String(x.candidate_key)!==BASE.key||Number(x.head_version)!==BASE.head)throw new Error(`Account Restore change ${x.change_seq} is not anchored to ACTIVE Authority v3.`);
        if(String(x.action_id||'')!==actionId)throw new Error('Account Restore changes do not share one actionId.');
      }
      return{changeShape:'account-restore',restoreChanges:changes,stateChange:null,eventChange:null,sessionChange:null,metadataChange:null,situationChange:null,alternativeChange:null,classificationChange:null,localOverrideChange:null,linkChanges:[],cardChange:null,contentChange:null,eventType:'canonical_account_restore',targetState:null,actionId,wordId:'',localDraftId:'',draftCardId:'',sessionId:'',actionSource:'canonical-account-restore',expectedMutations:changes.length,seqMax:Math.max(...changes.map(x=>Number(x.change_seq||0))),seqMin:Math.min(...changes.map(x=>Number(x.change_seq||0)))};
    }
    if(!Array.isArray(changes)||![1,2,4].includes(changes.length))throw new Error(`Foreground Sync expected one supported single-row, two-row, four-row, or Account Restore action, found ${changes?.length??0}.`);
    const stateChange=changes.find(x=>x.table_name==='learning_state'&&x.operation==='upsert')||null;
    const eventChange=changes.find(x=>x.table_name==='learning_events'&&x.operation==='append')||null;
    const sessionChange=changes.find(x=>x.table_name==='learning_sessions'&&(x.operation==='insert'||x.operation==='upsert'))||null;
    const metadataChange=changes.find(x=>x.table_name==='card_learning_metadata'&&x.operation==='upsert')||null;
    const situationChange=changes.find(x=>x.table_name==='learning_situations'&&(x.operation==='upsert'||x.operation==='delete'))||null;
    const alternativeChange=changes.find(x=>x.table_name==='learning_alternatives'&&x.operation==='upsert')||null;
    const classificationChange=changes.find(x=>x.table_name==='card_classification'&&x.operation==='upsert')||null;
    const localOverrideChange=changes.find(x=>x.table_name===LOCAL_OVERRIDE_TABLE&&(x.operation==='upsert'||x.operation==='delete'))||null;
    const linkChanges=changes.filter(x=>x.table_name==='learning_alternative_situations'&&x.operation==='upsert');
    const cardChange=changes.find(x=>x.table_name==='cards'&&(x.operation==='insert'||x.operation==='upsert'||x.operation==='delete'))||null;
    const contentChange=changes.find(x=>x.table_name==='card_content'&&(x.operation==='insert'||x.operation==='upsert'||x.operation==='delete'))||null;
    const anchor=eventChange||sessionChange||metadataChange||situationChange||alternativeChange||classificationChange||localOverrideChange||cardChange||contentChange;if(!anchor)throw new Error('Foreground Sync requires a supported Canonical change.');
    const actionId=String(anchor.action_id||'');
    for(const x of changes){
      if(!x.payload||typeof x.payload!=='object')throw new Error(`Change ${x.change_seq} has no payload.`);
      if(await sha256(stableStringify(x.payload))!==String(x.payload_hash||''))throw new Error(`Change ${x.change_seq} payload hash mismatch.`);
      if(String(x.candidate_key)!==BASE.key||Number(x.head_version)!==BASE.head)throw new Error(`Change ${x.change_seq} is not anchored to ACTIVE Authority v3.`);
      if(String(x.action_id||'')!==actionId)throw new Error('Foreground Sync changes do not share one actionId.');
    }
    if(changes.length===2&&cardChange&&contentChange){
      if(stateChange||eventChange||sessionChange||metadataChange||situationChange||alternativeChange||classificationChange||linkChanges.length)throw new Error('Card-pair Foreground Sync must contain only cards + card_content.');
      const cardId=String(cardChange.row_key||''),contentCardId=String(contentChange.row_key||''),payloadCardId=String(cardChange.payload?.card_id||''),payloadContentCardId=String(contentChange.payload?.card_id||'');
      if(!cardId||cardId!==contentCardId||cardId!==payloadCardId||cardId!==payloadContentCardId)throw new Error('Card-pair change identity mismatch.');
      const wordId=String(cardChange.payload?.word_id??''),legacy=String(cardChange.payload?.legacy_key||''),status=String(cardChange.payload?.status||''),originKind=String(cardChange.payload?.origin_kind||''),originRef=String(cardChange.payload?.origin_ref||''),cardDeleted=String(cardChange.operation||'')==='delete'||Boolean(cardChange.tombstone),contentDeleted=String(contentChange.operation||'')==='delete'||Boolean(contentChange.tombstone);
      if(cardDeleted||contentDeleted){
        if(!cardDeleted||!contentDeleted||wordId||!originRef||legacy!==`draft:${originRef}`||status!=='draft'||originKind!=='personal'||!String(cardChange.payload?.deleted_at||'')||!String(contentChange.payload?.deleted_at||'')||String(contentChange.payload?.migration_source||'')!=='draft-canonical-delete')throw new Error('Draft delete card-pair change is invalid.');
        return{changeShape:'draft-card-delete',stateChange:null,eventChange:null,sessionChange:null,metadataChange:null,situationChange:null,alternativeChange:null,classificationChange:null,linkChanges:[],cardChange,contentChange,eventType:'draft_card_delete',targetState:null,actionId,wordId:'',localDraftId:originRef,draftCardId:cardId,sessionId:'',actionSource:'draft-card-delete',expectedMutations:2,seqMax:Math.max(...changes.map(x=>Number(x.change_seq||0))),seqMin:Math.min(...changes.map(x=>Number(x.change_seq||0)))};
      }
      const pairInsert=String(cardChange.operation||'')==='insert'&&String(contentChange.operation||'')==='insert',pairUpsert=String(cardChange.operation||'')==='upsert'&&String(contentChange.operation||'')==='upsert';
      const official=Boolean(pairInsert&&/^\d+$/.test(wordId)&&legacy===`wid:${wordId}`&&status==='active'&&originKind==='official');
      const draft=Boolean(pairInsert&&!wordId&&originRef&&legacy===`draft:${originRef}`&&status==='draft'&&originKind==='personal'&&String(contentChange.payload?.migration_source||'')==='draft-canonical-create');
      const promoted=Boolean(pairUpsert&&/^\d+$/.test(wordId)&&originRef&&legacy===`wid:${wordId}`&&status==='active'&&originKind==='official'&&String(contentChange.payload?.migration_source||'')==='draft-canonical-promote'&&Number(cardChange.payload?.row_version||0)>=2&&Number(contentChange.payload?.row_version||0)>=2);
      if([official,draft,promoted].filter(Boolean).length!==1)throw new Error('Card-pair change is not one valid official bootstrap, Draft create, or Draft promotion.');
      if(official)return{changeShape:'official-card-bootstrap',stateChange:null,eventChange:null,sessionChange:null,metadataChange:null,situationChange:null,alternativeChange:null,classificationChange:null,linkChanges:[],cardChange,contentChange,eventType:'official_card_bootstrap',targetState:null,actionId,wordId,localDraftId:'',sessionId:'',actionSource:'official-card-bootstrap',expectedMutations:2,seqMax:Math.max(...changes.map(x=>Number(x.change_seq||0))),seqMin:Math.min(...changes.map(x=>Number(x.change_seq||0)))};
      if(promoted)return{changeShape:'draft-card-promote',stateChange:null,eventChange:null,sessionChange:null,metadataChange:null,situationChange:null,alternativeChange:null,classificationChange:null,linkChanges:[],cardChange,contentChange,eventType:'draft_card_promote',targetState:null,actionId,wordId,localDraftId:originRef,draftCardId:cardId,sessionId:'',actionSource:'draft-card-promote',expectedMutations:2,seqMax:Math.max(...changes.map(x=>Number(x.change_seq||0))),seqMin:Math.min(...changes.map(x=>Number(x.change_seq||0)))};
      return{changeShape:'draft-card-create',stateChange:null,eventChange:null,sessionChange:null,metadataChange:null,situationChange:null,alternativeChange:null,classificationChange:null,linkChanges:[],cardChange,contentChange,eventType:'draft_card_create',targetState:null,actionId,wordId:'',localDraftId:originRef,sessionId:'',actionSource:'draft-card-create',expectedMutations:2,seqMax:Math.max(...changes.map(x=>Number(x.change_seq||0))),seqMin:Math.min(...changes.map(x=>Number(x.change_seq||0)))};
    }
    if(changes.length===1&&localOverrideChange){
      if(stateChange||eventChange||sessionChange||metadataChange||situationChange||alternativeChange||classificationChange||linkChanges.length||cardChange||contentChange)throw new Error('Local Edit Foreground Sync must contain only card_local_overrides.');
      const localEditShape=verifyLocalOverridePayload(localOverrideChange),payload=localOverrideChange.payload||{};
      return{changeShape:'local-edit',localEditShape,stateChange:null,eventChange:null,sessionChange:null,metadataChange:null,situationChange:null,alternativeChange:null,classificationChange:null,localOverrideChange,linkChanges:[],cardChange:null,contentChange:null,eventType:localEditShape==='local-edit-revert'?'local_edit_revert':'local_edit_upsert',targetState:null,actionId,wordId:String(payload.legacy_word_id||''),localEditWordId:String(payload.legacy_word_id||''),localEditCardId:String(localOverrideChange.row_key||''),sessionId:'',actionSource:localEditShape,expectedMutations:1,seqMax:Number(localOverrideChange.change_seq||0),seqMin:Number(localOverrideChange.change_seq||0)};
    }
    if(localOverrideChange)throw new Error('Local Edit Foreground Sync must be one single-row action.');
    if(changes.length===1&&contentChange){
      if(stateChange||eventChange||sessionChange||metadataChange||situationChange||alternativeChange||classificationChange||linkChanges.length||cardChange)throw new Error('Draft edit Foreground Sync must contain only card_content.');
      const payload=contentChange.payload||{},cardId=String(contentChange.row_key||'');
      if(String(contentChange.operation||'')!=='upsert'||!cardId||String(payload.card_id||'')!==cardId||String(payload.migration_source||'')!=='draft-canonical-edit'||Number(payload.row_version||0)<2||!String(payload.updated_at||'')||!String(payload.source_payload_hash||''))throw new Error('Draft edit card_content change is invalid.');
      return{changeShape:'draft-card-edit',stateChange:null,eventChange:null,sessionChange:null,metadataChange:null,situationChange:null,alternativeChange:null,classificationChange:null,linkChanges:[],cardChange:null,contentChange,eventType:'draft_card_edit',targetState:null,actionId,wordId:'',localDraftId:'',draftCardId:cardId,sessionId:'',actionSource:'draft-card-edit',expectedMutations:1,seqMax:Number(contentChange.change_seq||0),seqMin:Number(contentChange.change_seq||0)};
    }
    if(changes.length===2&&metadataChange&&situationChange){
      if(stateChange||eventChange||sessionChange)throw new Error('Learning Metadata compound Foreground Sync must contain only card_learning_metadata + learning_situations.');
      const metadataSituationParentShape=verifyMetadataPayload(metadataChange),metadataSituationChildShape=verifySituationPayload(situationChange),situationDelete=String(situationChange.operation||'')==='delete'||Boolean(situationChange.tombstone);
      if(String(situationChange.payload?.card_id||'')!==String(metadataChange.row_key||''))throw new Error('Learning Metadata compound change card identity mismatch.');
      return{changeShape:situationDelete?'metadata-situation-delete':'metadata-situation',metadataSituationParentShape,metadataSituationChildShape,stateChange:null,eventChange:null,sessionChange:null,metadataChange,situationChange,eventType:situationDelete?'learning_metadata_situation_delete':'learning_metadata_situation_upsert',targetState:null,actionId,wordId:'',sessionId:'',metadataRowKey:String(metadataChange.row_key||''),situationRowKey:String(situationChange.row_key||''),actionSource:situationDelete?'learning-metadata-situation-delete':'learning-metadata-situation-write',expectedMutations:2,seqMax:Math.max(...changes.map(x=>Number(x.change_seq||0))),seqMin:Math.min(...changes.map(x=>Number(x.change_seq||0)))};
    }
    if(changes.length===4&&metadataChange&&alternativeChange&&linkChanges.length===2){
      if(stateChange||eventChange||sessionChange||situationChange)throw new Error('Alternative-link Foreground Sync must contain only parent + Alternative + two link rows.');
      const metadataAlternativeParentShape=verifyMetadataPayload(metadataChange),metadataAlternativeChildShape=verifyAlternativePayload(alternativeChange),linkShapes=linkChanges.map(verifyAlternativeLinkPayload);
      if(String(alternativeChange.payload?.card_id||'')!==String(metadataChange.row_key||''))throw new Error('Alternative-link compound change card identity mismatch.');
      if(linkChanges.some(x=>String(x.payload?.alternative_id||'')!==String(alternativeChange.row_key||'')))throw new Error('Alternative-link compound change Alternative identity mismatch.');
      const tombstones=linkChanges.filter(x=>Boolean(x.tombstone)),activeLinks=linkChanges.filter(x=>!Boolean(x.tombstone));
      if(tombstones.length!==1||activeLinks.length!==1||String(tombstones[0].payload?.situation_id||'')===String(activeLinks[0].payload?.situation_id||''))throw new Error('Alternative-link compound must contain one old-link tombstone and one distinct new active link.');
      return{changeShape:'metadata-alternative-link',metadataAlternativeParentShape,metadataAlternativeChildShape,linkShapes,stateChange:null,eventChange:null,sessionChange:null,metadataChange,situationChange:null,alternativeChange,linkChanges,eventType:'learning_metadata_alternative_link_switch',targetState:null,actionId,wordId:'',sessionId:'',metadataRowKey:String(metadataChange.row_key||''),situationRowKey:'',alternativeRowKey:String(alternativeChange.row_key||''),linkRowKeys:linkChanges.map(x=>String(x.row_key||'')),actionSource:'learning-metadata-alternative-link-write',expectedMutations:4,seqMax:Math.max(...changes.map(x=>Number(x.change_seq||0))),seqMin:Math.min(...changes.map(x=>Number(x.change_seq||0)))};
    }
    if(changes.length===2&&metadataChange&&alternativeChange){
      if(stateChange||eventChange||sessionChange||situationChange)throw new Error('Learning Metadata compound Foreground Sync must contain only card_learning_metadata + learning_alternatives.');
      const metadataAlternativeParentShape=verifyMetadataPayload(metadataChange),metadataAlternativeChildShape=verifyAlternativePayload(alternativeChange);
      if(String(alternativeChange.payload?.card_id||'')!==String(metadataChange.row_key||''))throw new Error('Learning Metadata compound Alternative change card identity mismatch.');
      return{changeShape:'metadata-alternative',metadataAlternativeParentShape,metadataAlternativeChildShape,stateChange:null,eventChange:null,sessionChange:null,metadataChange,situationChange:null,alternativeChange,eventType:'learning_metadata_alternative_upsert',targetState:null,actionId,wordId:'',sessionId:'',metadataRowKey:String(metadataChange.row_key||''),situationRowKey:'',alternativeRowKey:String(alternativeChange.row_key||''),actionSource:'learning-metadata-alternative-write',expectedMutations:2,seqMax:Math.max(...changes.map(x=>Number(x.change_seq||0))),seqMin:Math.min(...changes.map(x=>Number(x.change_seq||0)))};
    }
    if(changes.length===1&&metadataChange){
      if(stateChange||eventChange||sessionChange)throw new Error('Learning Metadata Foreground Sync must contain only card_learning_metadata.');
      const metadataOnlyShape=verifyMetadataPayload(metadataChange);
      return{changeShape:'metadata-only',metadataOnlyShape,stateChange:null,eventChange:null,sessionChange:null,metadataChange,eventType:'learning_metadata_upsert',targetState:null,actionId,wordId:'',sessionId:'',metadataRowKey:String(metadataChange.row_key||''),actionSource:'learning-metadata',expectedMutations:1,seqMax:Number(metadataChange.change_seq||0),seqMin:Number(metadataChange.change_seq||0)};
    }
    if(changes.length===1&&situationChange){
      if(stateChange||eventChange||sessionChange||metadataChange)throw new Error('Learning Metadata Situation Foreground Sync must contain only learning_situations.');
      const situationOnlyShape=verifySituationPayload(situationChange);
      if(String(situationChange.operation||'')==='delete'||Boolean(situationChange.tombstone))throw new Error('Learning Metadata Situation tombstone requires its parent metadata change.');
      return{changeShape:'situation-only',situationOnlyShape,stateChange:null,eventChange:null,sessionChange:null,metadataChange:null,situationChange,eventType:'learning_situation_upsert',targetState:null,actionId,wordId:'',sessionId:'',metadataRowKey:'',situationRowKey:String(situationChange.row_key||''),actionSource:'learning-metadata-situation',expectedMutations:1,seqMax:Number(situationChange.change_seq||0),seqMin:Number(situationChange.change_seq||0)};
    }
    if(changes.length===1&&alternativeChange){
      if(stateChange||eventChange||sessionChange||metadataChange||situationChange)throw new Error('Learning Metadata Alternative Foreground Sync must contain only learning_alternatives.');
      const alternativeOnlyShape=verifyAlternativePayload(alternativeChange);
      return{changeShape:'alternative-only',alternativeOnlyShape,stateChange:null,eventChange:null,sessionChange:null,metadataChange:null,situationChange:null,alternativeChange,eventType:'learning_alternative_upsert',targetState:null,actionId,wordId:'',sessionId:'',metadataRowKey:'',situationRowKey:'',alternativeRowKey:String(alternativeChange.row_key||''),actionSource:'learning-metadata-alternative',expectedMutations:1,seqMax:Number(alternativeChange.change_seq||0),seqMin:Number(alternativeChange.change_seq||0)};
    }
    if(changes.length===1&&classificationChange){
      if(stateChange||eventChange||sessionChange||metadataChange||situationChange||alternativeChange||linkChanges.length||cardChange||contentChange)throw new Error('Classification Foreground Sync must contain only card_classification.');
      const classificationOnlyShape=verifyClassificationPayload(classificationChange);
      return{changeShape:'classification-only',classificationOnlyShape,stateChange:null,eventChange:null,sessionChange:null,metadataChange:null,situationChange:null,alternativeChange:null,classificationChange,linkChanges:[],cardChange:null,contentChange:null,eventType:'classification_upsert',targetState:null,actionId,wordId:'',sessionId:'',metadataRowKey:'',situationRowKey:'',alternativeRowKey:'',classificationRowKey:String(classificationChange.row_key||''),actionSource:'classification',expectedMutations:1,seqMax:Number(classificationChange.change_seq||0),seqMin:Number(classificationChange.change_seq||0)};
    }
    if(changes.length===1&&sessionChange){
      if(stateChange||eventChange)throw new Error('Session-only Foreground Sync must contain only learning_sessions.');
      const sessionOnlyShape=verifySessionPayload(sessionChange.payload);
      return{changeShape:'session-only',sessionOnlyShape,stateChange:null,eventChange:null,sessionChange,metadataChange:null,eventType:'session_completed',targetState:null,actionId,wordId:'',sessionId:String(sessionChange.payload?.source_session_id||''),actionSource:sessionOnlyShape==='ai-session'?'ai-practice-session':'standard-practice-session',expectedMutations:1,seqMax:Number(sessionChange.change_seq||0),seqMin:Number(sessionChange.change_seq||0)};
    }
    if(!eventChange)throw new Error('Foreground Sync event shape requires one learning_events append.');
    const eventType=String(eventChange.payload?.event_type||'');
    const eventPayload=eventChange.payload?.payload||{};
    const wordId=String(eventChange.payload?.legacy_word_id??eventPayload.wordId??'');
    const actionSource=String(eventPayload.source||'');
    if(changes.length===1){
      if(stateChange||sessionChange)throw new Error('Event-only Foreground Sync must not contain learning_state or learning_sessions.');
      const eventOnlyShape=verifyEventOnlyPayload(eventChange.payload);
      return{changeShape:'event-only',eventOnlyShape,stateChange:null,eventChange,sessionChange:null,metadataChange:null,eventType,targetState:null,actionId,wordId,sessionId:'',actionSource,expectedMutations:1,seqMax:Number(eventChange.change_seq||0),seqMin:Number(eventChange.change_seq||0)};
    }
    if(!stateChange||sessionChange)throw new Error('Two-change Foreground Sync requires one learning_state upsert and one learning_events append.');
    if(String(eventChange.payload?.card_id||'')!==String(stateChange.row_key||''))throw new Error('Foreground Sync state/event target card identity mismatch.');
    if(!PAIR_EVENT_TYPES.has(eventType))throw new Error(`State/event Foreground Sync event type is unsupported (${eventType||'missing'}).`);
    const targetState=stateLabel(stateChange.payload);
    if(eventType==='attention_set'){
      const targetLevel=String(stateChange.payload?.review_level||'').toLowerCase();
      if(!['','light','medium','high'].includes(targetLevel)||!Boolean(stateChange.payload?.review))throw new Error(`Foreground Sync target Attention is invalid (${targetLevel||'none'}).`);
      const eventLevel=String(eventPayload.level||'').toLowerCase();
      if(eventLevel&&eventLevel!==targetLevel)throw new Error(`Foreground Sync state/event Attention target mismatch (${targetLevel} vs ${eventLevel}).`);
    }else if(eventType==='studied'&&targetState!=='studied')throw new Error(`studied event does not converge to studied state (${targetState}).`);
    else if(eventType==='studied_removed'&&targetState!=='neutral')throw new Error(`studied_removed event does not converge to neutral state (${targetState}).`);
    else if(eventType==='review'&&!targetState.startsWith('review'))throw new Error(`review event does not converge to review state (${targetState}).`);
    else if(eventType==='review_removed'&&targetState!=='neutral')throw new Error(`review_removed event does not converge to neutral state (${targetState}).`);
    return{changeShape:'state-event',stateChange,eventChange,sessionChange:null,metadataChange:null,eventType,targetState,actionId,wordId,sessionId:'',actionSource,expectedMutations:2,seqMax:Math.max(...changes.map(x=>Number(x.change_seq||0))),seqMin:Math.min(...changes.map(x=>Number(x.change_seq||0)))};
  }
  // R3: applyLocal already committed and verified the Account Restore mirror.
  // Compatibility projection repair must not rewrite that mirror or its cursor receipt.
  async function assertCommittedRestore(db,boundary){
    const tx=db.transaction(META_STORE,'readonly'),end=txDone(tx),store=tx.objectStore(META_STORE);
    const [m,c]=await Promise.all([req(store.get(META_KEY)),req(store.get(CURSOR_KEY)),end]);
    if(!m||!c||m.userId!==boundary.userId||m.deviceKey!==boundary.deviceKey||m.candidateKey!==BASE.key||c.candidateKey!==BASE.key||m.headVersion!==BASE.head||c.headVersion!==BASE.head||m.snapshotManifestHash!==BASE.manifest||c.snapshotManifestHash!==BASE.manifest||m.lastSyncCursor!==boundary.cursor||m.materializedSyncCursor!==boundary.cursor||c.lastSyncCursor!==boundary.cursor||m.materializedManifestHash!==boundary.manifest||c.materializedManifestHash!==boundary.manifest||m.materializedCanonicalRowCount!==boundary.rowCount||c.materializedCanonicalRowCount!==boundary.rowCount)throw Error('Account Restore committed mirror receipt changed. Retry foreground sync.');
  }
  async function verifiedRestoreOverlayRows(db,table,rows){
    if(!rows.length)return [];
    const tx=db.transaction(table,'readonly'),end=txDone(tx),store=tx.objectStore(table);
    const local=await Promise.all(rows.map(row=>req(store.get(String(row.row_key)))));await end;
    return rows.map((row,i)=>{const m=local[i];if(!m||m.payloadHash!==row.payload_hash||Boolean(m.tombstone)!==Boolean(row.tombstone))throw Error('Account Restore overlay differs from committed mirror: '+table+'/'+row.row_key);return {...row,payload:clone(m.payload)};});
  }
  async function repairAccountRestoreProjections(a,db,meta,cursorMeta,local){
    const boundary={cursor:local.cursorAfter,manifest:local.after.manifestHash,rowCount:local.after.rowCount,userId:meta.userId,deviceKey:meta.deviceKey};
    await assertCommittedRestore(db,boundary);
    const classification=await reconcileClassificationOverlayProjection(a,db,meta,cursorMeta,{force:true,restoreBoundary:boundary});
    await assertCommittedRestore(db,boundary);
    const draft=await reconcileDraftOverlayProjection(a,db,meta,cursorMeta,{force:true,restoreBoundary:boundary});
    const actual=await fingerprintMirror(db);
    if(actual.manifestHash!==boundary.manifest||actual.rowCount!==boundary.rowCount)throw Error('Account Restore mirror changed during compatibility projection repair.');
    await assertCommittedRestore(db,boundary);
    return {classification,draft};
  }
  async function reconcileClassificationOverlayProjection(a,db,meta,cursorMeta,{force=false,restoreBoundary=null}={}){
    const [cardRows,contentRows,classificationRows]=await Promise.all([fetchChangesForTable(a,'cards',restoreBoundary),fetchChangesForTable(a,'card_content',restoreBoundary),fetchChangesForTable(a,'card_classification',restoreBoundary)]);
    const latestCards=latestChangePerRow(cardRows),latestContents=latestChangePerRow(contentRows);let latestClassifications=latestChangePerRow(classificationRows);
    if(!latestCards.length&&!latestContents.length&&!latestClassifications.length)return{mirrorWrites:0,classificationWrites:0,changedKeys:[]};
    if(restoreBoundary){
      await Promise.all([verifiedRestoreOverlayRows(db,'cards',latestCards),verifiedRestoreOverlayRows(db,'card_content',latestContents)]);
      latestClassifications=await verifiedRestoreOverlayRows(db,'card_classification',latestClassifications);
      await assertCommittedRestore(db,restoreBoundary);
    }else{
    const tx=db.transaction(['cards','card_content','card_classification'],'readwrite');
    for(const row of latestCards)tx.objectStore('cards').put({rowKey:String(row.row_key),payloadHash:String(row.payload_hash||''),tombstone:Boolean(row.tombstone),payload:clone(row.payload)});
    for(const row of latestContents)tx.objectStore('card_content').put({rowKey:String(row.row_key),payloadHash:String(row.payload_hash||''),tombstone:Boolean(row.tombstone),payload:clone(row.payload)});
    for(const row of latestClassifications)tx.objectStore('card_classification').put({rowKey:String(row.row_key),payloadHash:String(row.payload_hash||''),tombstone:Boolean(row.tombstone),payload:clone(row.payload)});
    await txDone(tx);
    }

    const cardsTx=db.transaction('cards','readonly'),allCards=await req(cardsTx.objectStore('cards').getAll());await txDone(cardsTx);
    const legacyByCardId=new Map();for(const card of Array.isArray(allCards)?allCards:[]){if(card?.tombstone)continue;const legacy=String(card?.payload?.legacy_key||'');if(/^wid:\d+$/.test(legacy))legacyByCardId.set(String(card.rowKey||''),legacy);}
    const STORAGE_KEY='wlp:classification-meta:v1';let local={version:1,records:{}};try{const raw=JSON.parse(localStorage.getItem(STORAGE_KEY)||'null');if(raw&&typeof raw==='object'&&!Array.isArray(raw))local={version:1,records:(raw.records&&typeof raw.records==='object'&&!Array.isArray(raw.records))?{...raw.records}:{...raw}};}catch(_){ }
    const changedKeys=[];
    for(const row of latestClassifications){
      const legacy=legacyByCardId.get(String(row.row_key||''));if(!legacy)continue;
      if(row?.tombstone||!row?.payload){if(force&&local.records[legacy]){delete local.records[legacy];changedKeys.push(legacy);}continue;}
      const p=row.payload,current=local.records[legacy]||null,next={entryTypes:Array.isArray(p.entry_types)?p.entry_types.map(String):[],usageTags:Array.isArray(p.usage_tags)?p.usage_tags.map(String):[],topicTags:Array.isArray(p.topic_tags)?p.topic_tags.map(String):[],discoveryTags:Array.isArray(p.discovery_tags)?p.discovery_tags.map(String):[],wordId:legacy.slice(4),updatedAt:String(p.updated_at||row.server_at||new Date().toISOString())};
      const localAt=Date.parse(current?.updatedAt||''),remoteAt=Date.parse(next.updatedAt||'');if(!force&&current&&Number.isFinite(localAt)&&Number.isFinite(remoteAt)&&localAt>remoteAt)continue;
      const same=current&&JSON.stringify({entryTypes:current.entryTypes||[],usageTags:current.usageTags||[],topicTags:current.topicTags||[],discoveryTags:current.discoveryTags||[],wordId:String(current.wordId||''),updatedAt:String(current.updatedAt||'')})===JSON.stringify(next);
      if(!same){local.records[legacy]=next;changedKeys.push(legacy);}
    }
    if(changedKeys.length){localStorage.setItem(STORAGE_KEY,JSON.stringify(local));window.dispatchEvent(new CustomEvent('wlp-classification-metadata-changed',{detail:{source:'canonical-receiver',changedKeys}}));}
    if(!restoreBoundary){
    const mirror=await fingerprintMirror(db),stamp=new Date().toISOString(),metaTx=db.transaction(META_STORE,'readwrite'),metaStore=metaTx.objectStore(META_STORE);
    metaStore.put({...meta,materializedManifestHash:mirror.manifestHash,materializedCanonicalRowCount:mirror.rowCount,materializedAt:stamp,revisionSource:'wlp_sync_changes_v1-classification-overlay-repair'});
    metaStore.put({...(cursorMeta||{}),key:CURSOR_KEY,materializedManifestHash:mirror.manifestHash,materializedCanonicalRowCount:mirror.rowCount});
    await txDone(metaTx);
    }
    return{mirrorWrites:restoreBoundary?0:latestCards.length+latestContents.length+latestClassifications.length,classificationWrites:changedKeys.length,changedKeys};
  }

  function readLocalDraftProjection(){try{const rows=JSON.parse(localStorage.getItem(DRAFT_STORAGE_KEY)||'[]');return Array.isArray(rows)?rows.filter(x=>x&&typeof x==='object'):[];}catch(_){return[];}}
  function draftFromCanonical(cardPayload,contentPayload){
    const card=cardPayload||{},content=contentPayload||{},localId=String(card.origin_ref||'').trim();if(!localId)return null;
    return{localId,createdAt:String(card.created_at||card.updated_at||content.updated_at||''),updatedAt:String(content.updated_at||card.updated_at||card.created_at||''),Word:String(content.word||''),IPA:String(content.ipa||''),'Part of Speech':String(content.part_of_speech||''),Definition:String(content.definition||''),'Synonym(s)':String(content.synonyms||''),'Example Sentence':String(content.example_sentence||''),'Note(s)':String(content.notes||''),Category:String(content.category||''),Source:String(content.source||'')};
  }
  function sameDraftProjection(a,b){return Boolean(a&&b&&String(a.localId||'')===String(b.localId||'')&&DRAFT_FIELDS.every(field=>String(a[field]||'')===String(b[field]||'')));}
  function mergeCanonicalDraftIntoLocal(cardPayload,contentPayload,{force=false}={}){
    const next=draftFromCanonical(cardPayload,contentPayload);if(!next)return{written:false,localId:'',reason:'missing-local-id'};
    const rows=readLocalDraftProjection(),index=rows.findIndex(x=>String(x?.localId||'')===next.localId);
    if(index<0){rows.push(next);localStorage.setItem(DRAFT_STORAGE_KEY,JSON.stringify(rows,null,2));window.dispatchEvent(new CustomEvent('wlp-drafts-canonical-changed',{detail:{source:'canonical-receiver',changedLocalIds:[next.localId]}}));return{written:true,localId:next.localId,reason:'added'};}
    const current=rows[index];if(sameDraftProjection(current,next))return{written:false,localId:next.localId,reason:'same'};
    const localAt=Date.parse(String(current?.updatedAt||'')),remoteAt=Date.parse(String(next.updatedAt||''));
    if(!force&&Number.isFinite(localAt)&&Number.isFinite(remoteAt)&&localAt>=remoteAt)return{written:false,localId:next.localId,reason:'local-newer-or-equal'};
    rows[index]=next;localStorage.setItem(DRAFT_STORAGE_KEY,JSON.stringify(rows,null,2));window.dispatchEvent(new CustomEvent('wlp-drafts-canonical-changed',{detail:{source:'canonical-receiver',changedLocalIds:[next.localId]}}));return{written:true,localId:next.localId,reason:'updated-from-canonical'};
  }
  function removeCanonicalDraftFromLocal(localId){const id=String(localId||'').trim();if(!id)return{written:false,localId:'',reason:'missing-local-id'};const rows=readLocalDraftProjection(),next=rows.filter(x=>String(x?.localId||'')!==id);if(next.length===rows.length)return{written:false,localId:id,reason:'already-absent'};localStorage.setItem(DRAFT_STORAGE_KEY,JSON.stringify(next,null,2));window.WLPLearningHooks?.removeForDraft(id);window.dispatchEvent(new CustomEvent('wlp-drafts-canonical-changed',{detail:{source:'canonical-receiver',changedLocalIds:[id],deletedLocalIds:[id]}}));return{written:true,localId:id,reason:'deleted-from-canonical'};}
  function promoteCanonicalDraftFromLocal(localId,wordId){const id=String(localId||'').trim(),wid=String(wordId||'').trim();if(!id||!/^\d+$/.test(wid))return{written:false,localId:id,wordId:wid,reason:'missing-identity'};try{window.WLPLearningHooks?.promoteDraftToMaster(id,wid);}catch(error){console.warn('WLP Draft Learning Metadata promotion deferred:',error);}const rows=readLocalDraftProjection(),next=rows.filter(x=>String(x?.localId||'')!==id),written=next.length!==rows.length;if(written)localStorage.setItem(DRAFT_STORAGE_KEY,JSON.stringify(next,null,2));if(written)window.dispatchEvent(new CustomEvent('wlp-drafts-canonical-changed',{detail:{source:'canonical-receiver-promote',changedLocalIds:[id],promotedLocalIds:[id],wordId:wid}}));return{written,localId:id,wordId:wid,reason:written?'promoted-from-canonical':'already-absent'};}
  async function materializeDraftPromoteLocal(cardChange,contentChange){if(!cardChange||!contentChange)return{written:false,localId:'',wordId:'',reason:'missing-pair'};const card=cardChange.payload||{},content=contentChange.payload||{},localId=String(card.origin_ref||'').trim(),wordId=String(card.word_id??'').trim();if(Boolean(cardChange.tombstone)||Boolean(contentChange.tombstone)||!localId||!/^\d+$/.test(wordId)||String(card.status||'')!=='active'||String(card.origin_kind||'')!=='official'||String(card.legacy_key||'')!==`wid:${wordId}`||String(content.migration_source||'')!=='draft-canonical-promote')return{written:false,localId,wordId,reason:'not-draft-promote'};return promoteCanonicalDraftFromLocal(localId,wordId);}
  async function materializeDraftDeleteLocal(cardChange,contentChange){if(!cardChange||!contentChange)return{written:false,localId:'',reason:'missing-pair'};const card=cardChange.payload||{},localId=String(card.origin_ref||'').trim();if(!(Boolean(cardChange.tombstone)&&Boolean(contentChange.tombstone))||String(card.status||'')!=='draft'||String(card.origin_kind||'')!=='personal'||String(card.legacy_key||'')!==`draft:${localId}`)return{written:false,localId,reason:'not-draft-delete'};return removeCanonicalDraftFromLocal(localId);}
  async function materializeDraftLocal(db,cardChange,contentChange){
    if(!cardChange||!contentChange)return{written:false,localId:'',reason:'missing-pair'};
    const card=cardChange.payload||{},content=contentChange.payload||{};
    if(String(card.status||'')!=='draft'||String(card.origin_kind||'')!=='personal'||String(card.legacy_key||'')!==`draft:${String(card.origin_ref||'')}`)return{written:false,localId:'',reason:'not-draft'};
    return mergeCanonicalDraftIntoLocal(card,content);
  }
  async function materializeDraftEditLocal(db,contentChange){
    if(!contentChange)return{written:false,localId:'',reason:'missing-content'};
    const cardRow=await getRow(db,'cards',String(contentChange.row_key||''));
    if(!cardRow||cardRow.tombstone||!cardRow.payload)return{written:false,localId:'',reason:'missing-draft-card'};
    const card=cardRow.payload;if(String(card.status||'')!=='draft'||String(card.origin_kind||'')!=='personal'||String(card.legacy_key||'')!==`draft:${String(card.origin_ref||'')}`)return{written:false,localId:'',reason:'not-draft'};
    return mergeCanonicalDraftIntoLocal(card,contentChange.payload||{});
  }
  async function reconcileDraftOverlayProjection(a,db,meta,cursorMeta,{force=false,restoreBoundary=null}={}){
    const [cardRows,contentRows]=await Promise.all([fetchChangesForTable(a,'cards',restoreBoundary),fetchChangesForTable(a,'card_content',restoreBoundary)]),latestCards=latestChangePerRow(cardRows),latestContents=latestChangePerRow(contentRows);
    if(restoreBoundary){await Promise.all([verifiedRestoreOverlayRows(db,'cards',latestCards),verifiedRestoreOverlayRows(db,'card_content',latestContents)]);await assertCommittedRestore(db,restoreBoundary);}
    else if(latestCards.length||latestContents.length){const tx=db.transaction(['cards','card_content'],'readwrite');for(const row of latestCards)tx.objectStore('cards').put({rowKey:String(row.row_key),payloadHash:String(row.payload_hash||''),tombstone:Boolean(row.tombstone),payload:clone(row.payload)});for(const row of latestContents)tx.objectStore('card_content').put({rowKey:String(row.row_key),payloadHash:String(row.payload_hash||''),tombstone:Boolean(row.tombstone),payload:clone(row.payload)});await txDone(tx);}
    const cardsTx=db.transaction(['cards','card_content'],'readonly'),cardsReq=cardsTx.objectStore('cards').getAll(),contentsReq=cardsTx.objectStore('card_content').getAll(),[allCards,allContents]=await Promise.all([req(cardsReq),req(contentsReq)]);await txDone(cardsTx);
    const contentById=new Map((Array.isArray(allContents)?allContents:[]).filter(x=>x&&!x.tombstone&&x.payload).map(x=>[String(x.rowKey||''),x.payload])),changedLocalIds=[],deletedLocalIds=[],promotedLocalIds=[];
    for(const cardRow of Array.isArray(allCards)?allCards:[]){if(!cardRow||!cardRow.payload)continue;const card=cardRow.payload,localId=String(card.origin_ref||''),wordId=String(card.word_id??''),content=contentById.get(String(cardRow.rowKey||''));if(localId&&/^\d+$/.test(wordId)&&String(card.status||'')==='active'&&String(card.origin_kind||'')==='official'&&String(card.legacy_key||'')===`wid:${wordId}`&&String(content?.migration_source||'')==='draft-canonical-promote'){const result=promoteCanonicalDraftFromLocal(localId,wordId);if(result.written)promotedLocalIds.push(localId);continue;}if(String(card.status||'')!=='draft'||String(card.origin_kind||'')!=='personal'||!localId||String(card.legacy_key||'')!==`draft:${localId}`)continue;if(cardRow.tombstone||String(card.deleted_at||'')){const result=removeCanonicalDraftFromLocal(localId);if(result.written)deletedLocalIds.push(localId);continue;}if(!content)continue;const result=mergeCanonicalDraftIntoLocal(card,content,{force});if(result.written)changedLocalIds.push(result.localId);}
    if(!restoreBoundary){const mirror=await fingerprintMirror(db),stamp=new Date().toISOString(),metaTx=db.transaction(META_STORE,'readwrite'),metaStore=metaTx.objectStore(META_STORE);metaStore.put({...meta,materializedManifestHash:mirror.manifestHash,materializedCanonicalRowCount:mirror.rowCount,materializedAt:stamp,revisionSource:'wlp_sync_changes_v1-draft-overlay-repair'});metaStore.put({...(cursorMeta||{}),key:CURSOR_KEY,materializedManifestHash:mirror.manifestHash,materializedCanonicalRowCount:mirror.rowCount});await txDone(metaTx);}
    return{mirrorWrites:restoreBoundary?0:latestCards.length+latestContents.length,draftWrites:changedLocalIds.length+deletedLocalIds.length+promotedLocalIds.length,changedLocalIds,deletedLocalIds,promotedLocalIds};
  }

  function readLocalOverrides(){try{const value=JSON.parse(localStorage.getItem(LOCAL_OVERRIDE_STORAGE_KEY)||'{}');return value&&typeof value==='object'&&!Array.isArray(value)?value:{};}catch(_){return{};}}
  function localOverrideFromCanonical(payload){const p=payload||{};return{Word:String(p.word||''),IPA:String(p.ipa||''),'Part of Speech':String(p.part_of_speech||''),Definition:String(p.definition||''),'Synonym(s)':String(p.synonyms||''),'Example Sentence':String(p.example_sentence||''),'Note(s)':String(p.notes||''),Category:String(p.category||''),Source:String(p.source||''),updatedAt:String(p.updated_at||''),__noteLineBreaks:Boolean(p.note_line_breaks)};}
  function materializeLocalOverrideLocal(change,{force=false}={}){
    if(!change)return{written:false,wid:'',reason:'missing-change'};const p=change.payload||{},wid=String(p.legacy_word_id??'').trim();if(!/^\d+$/.test(wid))return{written:false,wid,reason:'invalid-wid'};
    const all=readLocalOverrides(),deleted=Boolean(change.tombstone)||String(change.operation||'')==='delete'||Boolean(String(p.deleted_at||''));
    if(deleted){if(!all[wid])return{written:false,wid,reason:'already-absent'};delete all[wid];localStorage.setItem(LOCAL_OVERRIDE_STORAGE_KEY,JSON.stringify(all,null,2));window.dispatchEvent(new CustomEvent('wlp-local-edits-canonical-changed',{detail:{source:'canonical-receiver',changedWids:[wid],revertedWids:[wid]}}));return{written:true,wid,reason:'reverted-from-canonical'};}
    const next=localOverrideFromCanonical(p),current=all[wid]&&typeof all[wid]==='object'?all[wid]:null,same=current&&JSON.stringify(current)===JSON.stringify(next);if(same)return{written:false,wid,reason:'same'};
    const localAt=Date.parse(String(current?.updatedAt||'')),remoteAt=Date.parse(String(next.updatedAt||''));if(!force&&current&&Number.isFinite(localAt)&&Number.isFinite(remoteAt)&&localAt>remoteAt)return{written:false,wid,reason:'local-newer'};
    all[wid]=next;localStorage.setItem(LOCAL_OVERRIDE_STORAGE_KEY,JSON.stringify(all,null,2));window.dispatchEvent(new CustomEvent('wlp-local-edits-canonical-changed',{detail:{source:'canonical-receiver',changedWids:[wid]}}));return{written:true,wid,reason:'updated-from-canonical'};
  }
  function localOverrideProjectionMatches(change){if(!change)return true;const p=change.payload||{},wid=String(p.legacy_word_id??'').trim(),all=readLocalOverrides(),deleted=Boolean(change.tombstone)||String(change.operation||'')==='delete'||Boolean(String(p.deleted_at||''));if(deleted)return !all[wid];const expected=localOverrideFromCanonical(p),actual=all[wid];return Boolean(actual&&JSON.stringify(actual)===JSON.stringify(expected));}

  async function predictMaterialized(db,changes){const before=await fingerprintMirror(db),map=new Map(before.rows.map(x=>[identity(x.tableName,x.rowKey),x]));for(const x of changes){if(String(x.table_name||'')===LOCAL_OVERRIDE_TABLE)continue;map.set(identity(x.table_name,x.row_key),{tableName:String(x.table_name),rowKey:String(x.row_key),tombstone:Boolean(x.tombstone),payloadHash:String(x.payload_hash)});}const rows=[...map.values()].sort((a,b)=>identity(a.tableName,a.rowKey).localeCompare(identity(b.tableName,b.rowKey)));return{before,rowCount:rows.length,manifestHash:await sha256(stableStringify(rows))};}
  async function materializeClassificationLocal(db,change){
    if(!change)return;
    const card=await getRow(db,'cards',String(change.row_key||'')),legacy=String(card?.payload?.legacy_key||'');
    if(!/^wid:\d+$/.test(legacy))return;
    const STORAGE_KEY='wlp:classification-meta:v1',p=change.payload||{};
    let state={version:1,records:{}};try{const raw=JSON.parse(localStorage.getItem(STORAGE_KEY)||'null');if(raw&&typeof raw==='object'&&!Array.isArray(raw)){state={version:1,records:(raw.records&&typeof raw.records==='object'&&!Array.isArray(raw.records))?{...raw.records}:{...raw}};}}catch(_){ }
    const current=state.records[legacy]||null,next={entryTypes:Array.isArray(p.entry_types)?p.entry_types.map(String):[],usageTags:Array.isArray(p.usage_tags)?p.usage_tags.map(String):[],topicTags:Array.isArray(p.topic_tags)?p.topic_tags.map(String):[],discoveryTags:Array.isArray(p.discovery_tags)?p.discovery_tags.map(String):[],wordId:legacy.slice(4),updatedAt:String(p.updated_at||new Date().toISOString())};
    const localAt=Date.parse(current?.updatedAt||''),remoteAt=Date.parse(next.updatedAt||'');
    if(current&&Number.isFinite(localAt)&&Number.isFinite(remoteAt)&&localAt>remoteAt)return;
    state.records[legacy]=next;localStorage.setItem(STORAGE_KEY,JSON.stringify(state));
    window.dispatchEvent(new CustomEvent('wlp-classification-metadata-changed',{detail:{source:'canonical-receiver',changedKeys:[legacy]}}));
  }
  async function applyLocal(db,changes,meta,cursorMeta,isSource,outboxMutations,{cursorFloor=0,preserveCursor=false,pinnedOutbox=null}={}){
    const verified=await verifyChanges(changes),predicted=await predictMaterialized(db,changes),appliedAt=new Date().toISOString(),committedCursor=preserveCursor?Number(cursorFloor||0):Math.max(Number(cursorFloor||0),Number(verified.seqMax||0));
    const restoreStores=verified.changeShape==='account-restore'?[...new Set((verified.restoreChanges||[]).map(x=>String(x.table_name||'')).filter(x=>CANONICAL_TABLES.includes(x)))]:[];
    const stores=[...new Set([...restoreStores,...(verified.cardChange?['cards']:[]),...(verified.contentChange?['card_content']:[]),...(verified.stateChange?['learning_state']:[]),...(verified.eventChange?['learning_events']:[]),...(verified.sessionChange?['learning_sessions']:[]),...(verified.metadataChange?['card_learning_metadata']:[]),...(verified.situationChange?['learning_situations']:[]),...(verified.alternativeChange?['learning_alternatives']:[]),...(verified.classificationChange?['card_classification']:[]),...((verified.linkChanges?.length)?['learning_alternative_situations']:[]),META_STORE,OUTBOX_STORE])],tx=db.transaction(stores,'readwrite');
    const finished=txDone(tx);
    if(pinnedOutbox!==null){
      try{
        const m=tx.objectStore(META_STORE),[liveMeta,liveCursor,liveOutbox]=await Promise.all([req(m.get(META_KEY)),req(m.get(CURSOR_KEY)),req(tx.objectStore(OUTBOX_STORE).getAll())]);
        if(stableStringify(liveMeta)!==stableStringify(meta)||stableStringify(liveCursor)!==stableStringify(cursorMeta)||stableStringify(liveOutbox)!==stableStringify(pinnedOutbox))throw new Error('R4 local receipt or outbox changed before commit.');
      }catch(error){try{tx.abort();}catch(_){}await finished.catch(()=>{});throw error;}
    }
    if(verified.changeShape==='account-restore')for(const change of verified.restoreChanges||[]){const table=String(change.table_name||'');if(CANONICAL_TABLES.includes(table))tx.objectStore(table).put({rowKey:String(change.row_key),payloadHash:String(change.payload_hash),tombstone:Boolean(change.tombstone),payload:clone(change.payload)});}
    if(verified.cardChange)tx.objectStore('cards').put({rowKey:String(verified.cardChange.row_key),payloadHash:String(verified.cardChange.payload_hash),tombstone:Boolean(verified.cardChange.tombstone),payload:clone(verified.cardChange.payload)});
    if(verified.contentChange)tx.objectStore('card_content').put({rowKey:String(verified.contentChange.row_key),payloadHash:String(verified.contentChange.payload_hash),tombstone:Boolean(verified.contentChange.tombstone),payload:clone(verified.contentChange.payload)});
    if(verified.stateChange)tx.objectStore('learning_state').put({rowKey:String(verified.stateChange.row_key),payloadHash:String(verified.stateChange.payload_hash),tombstone:Boolean(verified.stateChange.tombstone),payload:clone(verified.stateChange.payload)});
    if(verified.eventChange)tx.objectStore('learning_events').put({rowKey:String(verified.eventChange.row_key),payloadHash:String(verified.eventChange.payload_hash),tombstone:Boolean(verified.eventChange.tombstone),payload:clone(verified.eventChange.payload)});
    if(verified.sessionChange)tx.objectStore('learning_sessions').put({rowKey:String(verified.sessionChange.row_key),payloadHash:String(verified.sessionChange.payload_hash),tombstone:Boolean(verified.sessionChange.tombstone),payload:clone(verified.sessionChange.payload)});
    if(verified.metadataChange)tx.objectStore('card_learning_metadata').put({rowKey:String(verified.metadataChange.row_key),payloadHash:String(verified.metadataChange.payload_hash),tombstone:Boolean(verified.metadataChange.tombstone),payload:clone(verified.metadataChange.payload)});
    if(verified.situationChange)tx.objectStore('learning_situations').put({rowKey:String(verified.situationChange.row_key),payloadHash:String(verified.situationChange.payload_hash),tombstone:Boolean(verified.situationChange.tombstone),payload:clone(verified.situationChange.payload)});
    if(verified.alternativeChange)tx.objectStore('learning_alternatives').put({rowKey:String(verified.alternativeChange.row_key),payloadHash:String(verified.alternativeChange.payload_hash),tombstone:Boolean(verified.alternativeChange.tombstone),payload:clone(verified.alternativeChange.payload)});
    if(verified.classificationChange)tx.objectStore('card_classification').put({rowKey:String(verified.classificationChange.row_key),payloadHash:String(verified.classificationChange.payload_hash),tombstone:Boolean(verified.classificationChange.tombstone),payload:clone(verified.classificationChange.payload)});
    if(verified.linkChanges?.length)for(const linkChange of verified.linkChanges)tx.objectStore('learning_alternative_situations').put({rowKey:String(linkChange.row_key),payloadHash:String(linkChange.payload_hash),tombstone:Boolean(linkChange.tombstone),payload:clone(linkChange.payload)});
    const nextMeta={...meta,lastSyncCursor:committedCursor,lastSuccessfulSyncAt:appliedAt,materializedSyncCursor:committedCursor,materializedManifestHash:predicted.manifestHash,materializedCanonicalRowCount:predicted.rowCount,syncOverlayApplied:true,revisionSource:'wlp_sync_changes_v1-foreground-production',materializedAt:appliedAt};
    tx.objectStore(META_STORE).put(nextMeta);
    tx.objectStore(META_STORE).put({...(cursorMeta||{}),key:CURSOR_KEY,lastSyncCursor:committedCursor,lastSuccessfulSyncAt:appliedAt,candidateKey:BASE.key,headVersion:BASE.head,snapshotManifestHash:BASE.manifest,materializedManifestHash:predicted.manifestHash,materializedCanonicalRowCount:predicted.rowCount});
    if(isSource)for(const m of outboxMutations)tx.objectStore(OUTBOX_STORE).delete(m.mutationId);
    await finished;
    if(verified.localOverrideChange)materializeLocalOverrideLocal(verified.localOverrideChange);
    if(verified.changeShape==='account-restore')for(const change of verified.restoreChanges||[]){if(String(change.table_name||'')===LOCAL_OVERRIDE_TABLE)materializeLocalOverrideLocal(change,{force:true});}
    const after=await fingerprintMirror(db);if(after.rowCount!==predicted.rowCount||after.manifestHash!==predicted.manifestHash)throw new Error('Foreground Sync post-commit mirror fingerprint mismatch.');
    if(verified.classificationChange)await materializeClassificationLocal(db,verified.classificationChange);
    if(verified.changeShape==='draft-card-create')await materializeDraftLocal(db,verified.cardChange,verified.contentChange);
    if(verified.changeShape==='draft-card-edit')await materializeDraftEditLocal(db,verified.contentChange);
    if(verified.changeShape==='draft-card-delete')await materializeDraftDeleteLocal(verified.cardChange,verified.contentChange);
    if(verified.changeShape==='draft-card-promote')await materializeDraftPromoteLocal(verified.cardChange,verified.contentChange);
    if(verified.cardChange){const mirroredClassification=await getRow(db,'card_classification',String(verified.cardChange.row_key||''));if(mirroredClassification&&!mirroredClassification.tombstone&&mirroredClassification.payload)await materializeClassificationLocal(db,{row_key:String(verified.cardChange.row_key||''),payload:clone(mirroredClassification.payload),payload_hash:String(mirroredClassification.payloadHash||'')});}
    return{verified,predicted,after,appliedAt,cursorAfter:committedCursor};
  }

  // R1: automatic Official snapshot maintenance is independent of the Canonical receipt.
  // Home only, foreground only, after the existing receiver reaches the end of the feed.
  const autoProjectionBase=(()=>{try{return new URL('.',document.currentScript.src);}catch(_){return new URL('.',location.href);}})();
  const autoProjectionLoads=new Map();
  function loadProjectionScript(name,apiName){
    if(autoProjectionLoads.has(name))return autoProjectionLoads.get(name);
    const promise=new Promise((resolve,reject)=>{
      const url=new URL(name+'?v=20261220-official-base-cache',autoProjectionBase);
      if(url.origin!==location.origin){reject(new Error('Unsafe projection script origin'));return;}
      const tag=document.createElement('script');tag.src=url.href;tag.dataset.wlpAutoOfficialProjection='1';
      tag.onload=()=>{if(window[apiName])resolve(window[apiName]);else reject(new Error('Projection API missing: '+name));};
      tag.onerror=()=>reject(new Error('Unable to load '+name));document.head.appendChild(tag);
    });
    autoProjectionLoads.set(name,promise);promise.catch(()=>autoProjectionLoads.delete(name));return promise;
  }
  async function projectionRead(fn){
    const p=await probeExistingDb('wlp-official-shadow-p1-v1');if(!p)return null;
    try{if(p.version!==1||!p.objectStoreNames.contains('meta')||!p.objectStoreNames.contains('official'))throw Error('Existing Official Projection schema mismatch');return await fn(p);}finally{p.close();}
  }
  async function maintainOfficialProjection(a,db,cursor){
    const foreground=()=>document.visibilityState==='visible'&&navigator.onLine!==false;
    if(!state.defaultReceiverEnabled||state.pageKind!=='home'||new URLSearchParams(location.search).get('wlpAutoOfficialProjection')==='0'||!foreground())return null;
    if(!navigator.locks?.request)return {status:'hold',reason:'Automatic Official refresh needs a cross-tab lock'};
    try{
      return await navigator.locks.request('wlp:official-projection-auto:r1',{mode:'exclusive',ifAvailable:true},async lock=>{
        if(!lock)return {status:'other-tab-active'};
        const control=await loadProjectionScript('wlp-official-projection-refresh-r1.js','WLPOfficialProjectionRefresh');
        const require=(ok,msg)=>{if(!ok)throw Error(msg);};
        const endpoint=new URL(a.config.url);
        require(endpoint.protocol==='https:'&&!endpoint.username&&!endpoint.password&&!endpoint.search&&!endpoint.hash&&!endpoint.pathname.replace(/\//g,''),'Invalid Cloud endpoint');
        const accountKey=await sha256('wlp-shadow-p1b|'+endpoint.origin+'|'+a.session.userId);
        const pin=async()=>{
          if(!foreground())return null;
          const tx=db.transaction([META_STORE,OUTBOX_STORE],'readonly'),end=txDone(tx),m=tx.objectStore(META_STORE);
          const [meta,cursorMeta,outbox]=await Promise.all([req(m.get(META_KEY)),req(m.get(CURSOR_KEY)),req(tx.objectStore(OUTBOX_STORE).count()),end]);
          if(outbox!==0)return null;
          require(meta?.userId===a.session.userId&&String(meta.deviceKey||'')===String(localStorage.getItem('wlp:device-id:v1')||'')&&meta.deviceKey,'Mirror owner/device mismatch');
          require(meta.candidateKey===BASE.key&&meta.headVersion===BASE.head&&meta.snapshotManifestHash===BASE.manifest&&cursorMeta?.candidateKey===BASE.key&&cursorMeta.headVersion===BASE.head&&cursorMeta.snapshotManifestHash===BASE.manifest,'Mirror Authority mismatch');
          require(Number.isSafeInteger(cursor)&&meta.materializedSyncCursor===cursor&&cursorMeta.lastSyncCursor===cursor,'Mirror cursor changed or not materialized');
          require(/^[a-f0-9]{64}$/i.test(meta.materializedManifestHash||'')&&meta.materializedManifestHash===cursorMeta.materializedManifestHash&&Number.isSafeInteger(meta.materializedCanonicalRowCount)&&meta.materializedCanonicalRowCount===cursorMeta.materializedCanonicalRowCount,'Mirror manifest receipt mismatch');
          return {accountKey,authorityKey:BASE.key,cursor,manifest:meta.materializedManifestHash,rowCount:meta.materializedCanonicalRowCount,deviceKey:meta.deviceKey};
        };
        const guard=async(pinned,library)=>{
          const current=await pin();require(current&&Object.keys(current).every(k=>current[k]===pinned[k]),'Mirror, Outbox or foreground changed');
          const saved=await shadowGet(SESSION_KEY),config=await shadowGet(CONFIG_KEY);
          require(saved?.userId===a.session.userId&&new URL(config?.url||'').origin===endpoint.origin,'Saved Cloud account changed');
          const actual=await fingerprintMirror(db);
          require(actual.manifestHash===pinned.manifest&&actual.rowCount===pinned.rowCount,'Mirror fingerprint differs from committed receipt');
          if(library){
            require(library.highWaterChangeSeq===cursor,'Library snapshot cursor differs from Mirror');
            const tables=['cards','card_content','card_classification'];
            const tx=db.transaction(tables,'readonly'),end=txDone(tx);
            const [cards,contents,classification]=await Promise.all([...tables.map(t=>req(tx.objectStore(t).getAll())),end]);
            const maps=[cards,contents,classification].map(rows=>new Map(rows.filter(x=>!x.tombstone).map(x=>[String(x.rowKey),x.payload])));
            const official=cards.filter(x=>!x.tombstone&&x.payload?.status==='active'&&x.payload?.origin_kind==='official');
            require(official.length===library.officialCards.length,'Mirror/Cloud Official count differs');
            for(const e of library.officialCards){
              require(stableStringify(maps[0].get(e.cardId))===stableStringify(e.card)&&stableStringify(maps[1].get(e.cardId))===stableStringify(e.baseContent)&&stableStringify(maps[2].get(e.cardId)||null)===stableStringify(e.classification||null),'Mirror/Cloud Official card content or Classification differs');
            }
          }
          const after=await pin();require(after&&Object.keys(after).every(k=>after[k]===pinned[k]),'Mirror or Outbox changed during verification');
        };
        const result=await control.run({foreground,pin,
          active:()=>projectionRead(async p=>(await req(p.transaction('meta','readonly').objectStore('meta').get('active')))?.value||null),
          changes:(from,to)=>a.fetchPaged(CHANGE_TABLE,'change_seq,table_name,row_key',`candidate_key=eq.${encodeURIComponent(BASE.key)}&head_version=eq.${BASE.head}&table_name=in.(cards,card_content,card_classification)&change_seq=gt.${from}&change_seq=lte.${to}&order=change_seq.asc`),
          cards:async ids=>{const tx=db.transaction('cards','readonly'),end=txDone(tx),store=tx.objectStore('cards');const rows=await Promise.all([...ids.map(id=>req(store.get(id))),end]);return new Map(ids.map((id,i)=>[id,rows[i]]));},
          prior:(generation,ids)=>projectionRead(async p=>{const tx=p.transaction('official','readonly'),end=txDone(tx),store=tx.objectStore('official');const rows=await Promise.all([...ids.map(id=>req(store.get([generation,id]))),end]);return new Set(ids.filter((_,i)=>Boolean(rows[i])));}),
          guard,
          install:async(pinned,verify)=>{await loadProjectionScript('canonical-account-backup.js','WLPCanonicalLibraryShadowReader');const installer=await loadProjectionScript('official-projection-p1.js','WLPOfficialProjectionAutoInstaller');require(installer.version===2,'Unrecognized Official installer');publishOfficialPhase({status:'updating'});return installer.run(pinned,verify);}
        });
        return result;
      });
    }catch(error){return {status:'hold',reason:String(error?.message||error)};}
  }
  function publishOfficialPhase(result){
    // Ephemeral UI state, not a persisted sync receipt or data write.
    window.WLPOfficialProjectionRefreshStatus=result;
    try{window.dispatchEvent(new CustomEvent('wlp-official-projection-auto-phase',{detail:result}));}catch(_){}
  }
  async function reportOfficialProjection(a,db,cursor){
    if(state.pageKind!=='home')return;
    publishOfficialPhase({status:'checking'});
    let result;
    try{result=await maintainOfficialProjection(a,db,cursor);}catch(error){result={status:'hold',reason:String(error?.message||error)};}
    if(!result){publishOfficialPhase({status:'skipped'});return;}
    publishOfficialPhase(result);
    if(state.report)state.report.officialProjection=result; // never replaces a durable sync receipt
    try{window.dispatchEvent(new CustomEvent('wlp-official-projection-auto-complete',{detail:result}));}catch(_){}
    try{
      if(result.status==='hold'){
        setStatus('READY · Canonical sync complete; Official refresh deferred.',true,`cursor ${cursor} · ${result.reason} · manual My Library setup remains available.`,{forcePanel:true});
      }else if(result.status==='updated')setStatus('PASS · Official Projection refreshed.',true,`${result.count.toLocaleString()} Official cards · cursor ${result.cursor}`);
    }catch(_){}
  }

  async function runSync({trigger='manual',expectedActionId='',receiverOnly=false}={}){
    if(state.busy){if(expectedActionId)state.pendingSourceRun={trigger,expectedActionId};else if(receiverOnly)state.pendingReceiverRun={trigger,receiverOnly:true};return null;}state.busy=true;setStatus('SYNCING · Canonical Foreground Sync v400 R3 is running…',null,'Source outbox is preserved unless server ACK + atomic local commit both succeed.');let db=null,role='receiver',effectiveReceiverOnly=receiverOnly,recoveredPendingOutbox=false,recoveryPlan=null;
    try{
      if(receiverOnly&&!expectedActionId&&!state.auditEnabled&&/^receiver-.*-(?:load-default|foreground-resume)$/.test(trigger)&&await unconfiguredBrowser())return null;
      const a=await cloudContext();db=await openDb();let meta=await getMeta(db,META_KEY),cursorMeta=await getMeta(db,CURSOR_KEY);const outbox=await getAllOutbox(db),cursorBefore=Math.max(Number(meta?.materializedSyncCursor??meta?.lastSyncCursor??0),Number(cursorMeta?.lastSyncCursor||0));
      if(String(meta?.candidateKey||'')!==BASE.key||Number(meta?.headVersion||0)!==BASE.head||String(meta?.snapshotManifestHash||'')!==BASE.manifest)throw new Error('Foreground Sync requires ACTIVE Authority v3.');
      let classificationOverlayRepair=null,draftOverlayRepair=null;if(state.pageKind==='classification'&&effectiveReceiverOnly)classificationOverlayRepair=await reconcileClassificationOverlayProjection(a,db,meta,cursorMeta);if(['draft-new','drafts','draft-edit'].includes(state.pageKind)&&effectiveReceiverOnly)draftOverlayRepair=await reconcileDraftOverlayProjection(a,db,meta,cursorMeta);
      meta=await getMeta(db,META_KEY);cursorMeta=await getMeta(db,CURSOR_KEY);
      if(Number(meta?.lastSyncCursor)!==cursorBefore||Number(meta?.materializedSyncCursor)!==cursorBefore||Number(cursorMeta?.lastSyncCursor)!==cursorBefore)throw new Error('R4 local cursor receipt mismatch; no cursor advance.');
      if(outbox.length&&state.pendingOutboxRecoveryEnabled&&!effectiveReceiverOnly)recoveryPlan=pendingOutboxRecoveryPlan(outbox,{preferredActionId:expectedActionId});
      if(effectiveReceiverOnly&&outbox.length){
        recoveryPlan=state.pendingOutboxRecoveryEnabled?pendingOutboxRecoveryPlan(outbox,{preferredActionId:expectedActionId}):{recoverable:false,reason:'recovery disabled by query'};
        if(recoveryPlan.recoverable){
          effectiveReceiverOnly=false;recoveredPendingOutbox=true;
        }else{
          if(state.sourceFailure){
            state.report={...clone(state.sourceFailure.report),generatedAt:new Date().toISOString(),summary:{...clone(state.sourceFailure.report?.summary||{}),receiverResumeDeferred:true,outboxAfter:outbox.length},issues:{...clone(state.sourceFailure.report?.issues||{}),warnings:[...(state.sourceFailure.report?.issues?.warnings||[]),`A later foreground check did not auto-retry the pending outbox (${recoveryPlan.reason}); the source error remains authoritative.`]}};
            setStatus(`CHECK · ${state.sourceFailure.message}`,false,`cursor ${cursorBefore} · outbox ${outbox.length} · pending source is not eligible for automatic recovery (${recoveryPlan.reason})`,{forcePanel:true});
            return clone(state.report);
          }
          state.report={format:REPORT_FORMAT,version:REPORT_VERSION,appVersion:APP_VERSION,generatedAt:new Date().toISOString(),mode:REPORT_MODE,summary:{role:'receiver-deferred',trigger,cursorBefore,cursorAfter:cursorBefore,outboxBefore:outbox.length,outboxAfter:outbox.length,changeRows:0,blockingIssues:0,pass:true,pendingOutboxRecoveryEligible:false},issues:{blocking:[],warnings:[`Foreground pull was deferred because local Canonical outbox rows are pending but are not eligible for automatic recovery (${recoveryPlan.reason}). No source push was attempted.`]},invariants:{manualCloudShadowFallbackPreserved:true,sourceOutboxRetainedOnFailure:true,noServiceWorkerSync:true,noConflictAutoOverwrite:true}};
          setStatus('READY · Foreground pull deferred; local outbox needs manual handling.',true,`cursor ${cursorBefore} · outbox ${outbox.length} · ${recoveryPlan.reason}`);
          return clone(state.report);
        }
      }
      let serverResult=null,changes=[],actionId='',sourceRows=[],expectedOutboxAfter=0,precedingRows=0;
      if(outbox.length){
        role='source';
        if(recoveryPlan?.recoverable){sourceRows=recoveryPlan.selectedRows.slice();expectedOutboxAfter=outbox.length-sourceRows.length;}
        else{sourceRows=outbox.filter(x=>x?.transportEligible===true&&!x?.diagnosticOnly&&!x?.candidateOnly);expectedOutboxAfter=0;if(sourceRows.length!==outbox.length)throw new Error(`Foreground Sync will not ignore unsupported outbox rows (${outbox.length-sourceRows.length} unsupported); use manual Cloud Shadow.`);}
        const sourceValidation=validateSourceActionRows(sourceRows),shape=sourceValidation.shape;actionId=sourceValidation.actionId;
        if(expectedActionId&&actionId!==expectedActionId)throw new Error('Foreground Sync staged actionId does not match the pending outbox.');
        if(recoveryPlan?.recoverable&&recoveryPlan.actionCount>1&&!state.recoveryBatch)state.recoveryBatch={initialOutbox:outbox.length,totalActions:recoveryPlan.actionCount,completed:[],startedAt:new Date().toISOString()};
        if(shape==='official-card-bootstrap'){
          let remoteMatch=await exactRemoteOfficialBootstrap(a,sourceRows,actionId);
          if(!remoteMatch.length){const pendingCloud=await fetchChangesAfter(a,cursorBefore);remoteMatch=await matchingRemoteOfficialBootstrap(pendingCloud,sourceRows);}
          if(remoteMatch.length){
            role='receiver-reconcile';changes=remoteMatch;actionId=String(remoteMatch[0]?.action_id||'');recoveredPendingOutbox=true;
          }
        }
        if(role==='source'){
          const pre=await r4DrainBeforeSource(a,db,meta,cursorMeta,outbox,actionId);
          meta=pre.meta;cursorMeta=pre.cursorMeta;precedingRows+=pre.count;
          const raw=await a.rest(`rpc/${APPLY_RPC}`,{method:'POST',body:{p_device_key:String(meta.deviceKey||''),p_mutations:clone(sourceRows)}});serverResult=Array.isArray(raw.data)?raw.data[0]:raw.data;
          if(!serverResult||typeof serverResult!=='object')throw new Error('Foreground Sync apply RPC returned no JSON result.');
          if(serverResult.status==='conflict')throw new Error(`Server preserved conflict ${serverResult.conflictId||'unknown'}; outbox retained for manual resolution.`);
          if(serverResult.status!=='applied'||serverResult.applied!==true)throw new Error(`Foreground Sync apply did not return applied status (${serverResult.status||'unknown'}).`);
          changes=await fetchChangesForAction(a,actionId);
          const post=await r4DrainBeforeSource(a,db,meta,cursorMeta,outbox,actionId,{mustFind:true});
          meta=post.meta;cursorMeta=post.cursorMeta;precedingRows+=post.count;
          if(stableStringify(changes)!==stableStringify(post.first))throw new Error('R4 source action differs from complete ordered prefix.');
        }
      }else{
        role='receiver';const pending=await fetchChangesAfter(a,cursorBefore);
        if(pending.length===0){const classificationRepaired=Number(classificationOverlayRepair?.classificationWrites||0),draftRepaired=Number(draftOverlayRepair?.draftWrites||0),repaired=classificationRepaired+draftRepaired,repairLabel=draftRepaired?`Draft local projection repaired from Canonical Cloud (${draftRepaired} Draft${draftRepaired===1?'':'s'}).`:classificationRepaired?`Classification local projection repaired from Canonical overlay (${classificationRepaired} row(s)).`:'No remote change was available. Nothing was written.';state.report={format:REPORT_FORMAT,version:REPORT_VERSION,appVersion:APP_VERSION,generatedAt:new Date().toISOString(),mode:REPORT_MODE,summary:{role:repaired?'receiver-projection-repair':'receiver-noop',trigger,cursorBefore,cursorAfter:cursorBefore,outboxBefore:0,outboxAfter:0,changeRows:0,classificationProjectionWrites:classificationRepaired,draftProjectionWrites:draftRepaired,blockingIssues:0,pass:true},issues:{blocking:[],warnings:[repaired?`${repairLabel} Cursor was not advanced.`:repairLabel]},invariants:{manualCloudShadowFallbackPreserved:true,noServiceWorkerSync:true}};setStatus(repaired?'PASS · Canonical local projection repaired.':'READY · No new Canonical changes to pull.',true,`cursor ${cursorBefore} · outbox 0${classificationRepaired?` · ${classificationRepaired} Classification row(s) repaired`:''}${draftRepaired?` · ${draftRepaired} Draft(s) repaired`:''}`);await reportOfficialProjection(a,db,cursorBefore);return clone(state.report);}
        changes=await r4CompletePrefix(a,pending,cursorBefore);actionId=String(changes[0]?.action_id||'');
      }
      const verified=await verifyChanges(changes);if(actionId!==verified.actionId)throw new Error('Foreground Sync action identity mismatch.');
      let actualCursor=Number(meta.materializedSyncCursor??meta.lastSyncCursor??0),preserveReconcile=false;
      if(role==='receiver-reconcile'){
        if(verified.seqMax<=actualCursor){
          for(const row of changes){const current=await getRow(db,String(row.table_name),String(row.row_key));if(current?.payloadHash!==row.payload_hash||Boolean(current?.tombstone)!==Boolean(row.tombstone))throw new Error('R4 historic bootstrap differs from current Mirror; preserve outbox.');}
          preserveReconcile=true;
        }else{
          const pre=await r4DrainBeforeSource(a,db,meta,cursorMeta,outbox,actionId,{mustFind:true});
          meta=pre.meta;cursorMeta=pre.cursorMeta;precedingRows+=pre.count;actualCursor=Number(meta.materializedSyncCursor??meta.lastSyncCursor??0);
          if(stableStringify(changes)!==stableStringify(pre.first))throw new Error('R4 reconciled action differs from ordered prefix.');
        }
      }
      if(verified.seqMin<=actualCursor&&!preserveReconcile)throw new Error(`Foreground Sync change sequence overlaps committed cursor ${actualCursor}.`);
      await r4VerifyLedger(a,changes);
      const outboxBefore=outbox.length,local=await applyLocal(db,changes,meta,cursorMeta,role==='source'||role==='receiver-reconcile',sourceRows,{cursorFloor:actualCursor,preserveCursor:preserveReconcile,pinnedOutbox:outbox}),committedCursor=Number(local.cursorAfter||verified.seqMax||0);
      let restoreClassificationRepair=null,restoreDraftRepair=null;
      if(verified.changeShape==='account-restore'){
        const repair=await repairAccountRestoreProjections(a,db,meta,cursorMeta,local);
        restoreClassificationRepair=repair.classification;restoreDraftRepair=repair.draft;
      }
      const outboxAfter=(await getAllOutbox(db)).length,cardRow=verified.cardChange?await getRow(db,'cards',verified.cardChange.row_key):null,contentRow=verified.contentChange?await getRow(db,'card_content',verified.contentChange.row_key):null,stateRow=verified.stateChange?await getRow(db,'learning_state',verified.stateChange.row_key):null,eventRow=verified.eventChange?await getRow(db,'learning_events',verified.eventChange.row_key):null,sessionRow=verified.sessionChange?await getRow(db,'learning_sessions',verified.sessionChange.row_key):null,metadataRow=verified.metadataChange?await getRow(db,'card_learning_metadata',verified.metadataChange.row_key):null,situationRow=verified.situationChange?await getRow(db,'learning_situations',verified.situationChange.row_key):null,alternativeRow=verified.alternativeChange?await getRow(db,'learning_alternatives',verified.alternativeChange.row_key):null,classificationRow=verified.classificationChange?await getRow(db,'card_classification',verified.classificationChange.row_key):null,linkRows=verified.linkChanges?.length?await Promise.all(verified.linkChanges.map(x=>getRow(db,'learning_alternative_situations',x.row_key))):[];
      const ackRaw=await a.rest(`rpc/${CURSOR_ACK_RPC}`,{method:'POST',body:{p_device_key:String(meta.deviceKey||''),p_change_seq:committedCursor}}),cursorAck=Array.isArray(ackRaw.data)?ackRaw.data[0]:ackRaw.data;
      const retry=await fetchChangesAfter(a,committedCursor),sameActionRetry=retry.filter(x=>String(x.action_id||'')===actionId),mutations=await fetchMutationsForAction(a,actionId),ack=await fetchAck(a,actionId),head=await fetchHead(a);
      const localStateLabel=verified.stateChange?stateLabel(stateRow?.payload):'unchanged',cardOk=!verified.cardChange||(String(cardRow?.rowKey||'')===String(verified.cardChange.row_key||'')&&String(cardRow?.payloadHash||'')===String(verified.cardChange.payload_hash||'')),contentOk=!verified.contentChange||(String(contentRow?.rowKey||'')===String(verified.contentChange.row_key||'')&&String(contentRow?.payloadHash||'')===String(verified.contentChange.payload_hash||'')),stateOk=!verified.stateChange||localStateLabel===verified.targetState,eventOk=!verified.eventChange||String(eventRow?.payload?.event_type||'')===verified.eventType,sessionOk=!verified.sessionChange||(String(sessionRow?.payload?.source_session_id||'')===verified.sessionId&&String(sessionRow?.payload?.session_type||'')===(verified.sessionOnlyShape==='ai-session'?'ai':'standard')&&String(sessionRow?.payload?.status||'')==='completed'),metadataOk=!verified.metadataChange||(String(metadataRow?.rowKey||'')===verified.metadataRowKey&&String(metadataRow?.payloadHash||'')===String(verified.metadataChange.payload_hash||'')),situationOk=!verified.situationChange||(String(situationRow?.rowKey||'')===verified.situationRowKey&&String(situationRow?.payloadHash||'')===String(verified.situationChange.payload_hash||'')),alternativeOk=!verified.alternativeChange||(String(alternativeRow?.rowKey||'')===verified.alternativeRowKey&&String(alternativeRow?.payloadHash||'')===String(verified.alternativeChange.payload_hash||'')),classificationOk=!verified.classificationChange||(String(classificationRow?.rowKey||'')===verified.classificationRowKey&&String(classificationRow?.payloadHash||'')===String(verified.classificationChange.payload_hash||'')),localOverrideOk=!verified.localOverrideChange||localOverrideProjectionMatches(verified.localOverrideChange),restoreOverrideOk=verified.changeShape!=='account-restore'||(verified.restoreChanges||[]).filter(x=>String(x.table_name||'')===LOCAL_OVERRIDE_TABLE).every(localOverrideProjectionMatches),linksOk=!verified.linkChanges?.length||verified.linkChanges.every((x,i)=>String(linkRows[i]?.rowKey||'')===String(x.row_key||'')&&String(linkRows[i]?.payloadHash||'')===String(x.payload_hash||'')&&Boolean(linkRows[i]?.tombstone)===Boolean(x.tombstone)),headOk=String(head.candidate_key)===BASE.key&&Number(head.head_version)===BASE.head&&String(head.snapshot_manifest_hash)===BASE.manifest,mutationOk=mutations.length===verified.expectedMutations&&mutations.every(x=>x.status==='applied'),ackOk=Boolean(ack&&ack.status==='applied'&&Array.isArray(ack.mutation_ids)&&ack.mutation_ids.length===verified.expectedMutations),cursorAckOk=Number(cursorAck?.lastAckChangeSeq||0)>=committedCursor,outboxOk=outboxAfter===expectedOutboxAfter,retryOk=sameActionRetry.length===0;
      const shapeOk=(verified.changeShape==='account-restore'&&Array.isArray(verified.restoreChanges)&&verified.restoreChanges.length===changes.length)||(verified.changeShape==='official-card-bootstrap'&&Boolean(verified.wordId))||(verified.changeShape==='draft-card-create'&&Boolean(verified.localDraftId)&&Boolean(verified.cardChange)&&Boolean(verified.contentChange))||(verified.changeShape==='draft-card-delete'&&Boolean(verified.localDraftId)&&Boolean(verified.cardChange)&&Boolean(verified.contentChange))||(verified.changeShape==='draft-card-promote'&&Boolean(verified.localDraftId)&&Boolean(verified.wordId)&&Boolean(verified.cardChange)&&Boolean(verified.contentChange))||(verified.changeShape==='draft-card-edit'&&Boolean(verified.draftCardId)&&Boolean(verified.contentChange))||(verified.changeShape==='local-edit'&&Boolean(verified.localEditShape)&&Boolean(verified.localEditWordId)&&Boolean(verified.localOverrideChange))||(verified.changeShape==='metadata-alternative-link'&&Boolean(verified.metadataAlternativeParentShape)&&Boolean(verified.metadataAlternativeChildShape)&&verified.linkShapes?.length===2&&Boolean(verified.metadataRowKey)&&Boolean(verified.alternativeRowKey)&&verified.linkRowKeys?.length===2)||(verified.changeShape==='metadata-situation'&&Boolean(verified.metadataSituationParentShape)&&Boolean(verified.metadataSituationChildShape)&&Boolean(verified.metadataRowKey)&&Boolean(verified.situationRowKey))||(verified.changeShape==='metadata-alternative'&&Boolean(verified.metadataAlternativeParentShape)&&Boolean(verified.metadataAlternativeChildShape)&&Boolean(verified.metadataRowKey)&&Boolean(verified.alternativeRowKey))||(verified.changeShape==='metadata-only'&&Boolean(verified.metadataOnlyShape)&&Boolean(verified.metadataRowKey))||(verified.changeShape==='situation-only'&&Boolean(verified.situationOnlyShape)&&Boolean(verified.situationRowKey))||(verified.changeShape==='alternative-only'&&Boolean(verified.alternativeOnlyShape)&&Boolean(verified.alternativeRowKey))||(verified.changeShape==='classification-only'&&Boolean(verified.classificationOnlyShape)&&Boolean(verified.classificationRowKey))||(verified.changeShape==='session-only'&&Boolean(verified.sessionOnlyShape)&&Boolean(verified.sessionId))||(Boolean(verified.wordId)&&((verified.changeShape==='state-event'&&PAIR_EVENT_TYPES.has(verified.eventType))||(verified.changeShape==='event-only'&&Boolean(verified.eventOnlyShape))));
      const shapeEvidence=verified.changeShape==='account-restore'?`${verified.changeShape} · ${changes.length} restoring row${changes.length===1?'':'s'}`:verified.changeShape==='official-card-bootstrap'?`${verified.changeShape} · WID${verified.wordId}`:verified.changeShape==='draft-card-create'?`${verified.changeShape} · ${verified.localDraftId}`:verified.changeShape==='draft-card-delete'?`${verified.changeShape} · ${verified.localDraftId}`:verified.changeShape==='draft-card-promote'?`${verified.changeShape} · ${verified.localDraftId} → WID${verified.wordId}`:verified.changeShape==='draft-card-edit'?`${verified.changeShape} · ${verified.draftCardId}`:verified.changeShape==='local-edit'?`${verified.changeShape}/${verified.localEditShape} · WID${verified.localEditWordId}`:verified.changeShape==='metadata-alternative-link'?`${verified.changeShape}/${verified.metadataAlternativeParentShape}+${verified.metadataAlternativeChildShape}+${verified.linkShapes.join('+')} · ${verified.metadataRowKey} / ${verified.alternativeRowKey} / ${verified.linkRowKeys.join(' / ')}`:verified.changeShape==='metadata-situation'?`${verified.changeShape}/${verified.metadataSituationParentShape}+${verified.metadataSituationChildShape} · ${verified.metadataRowKey} / ${verified.situationRowKey}`:verified.changeShape==='metadata-alternative'?`${verified.changeShape}/${verified.metadataAlternativeParentShape}+${verified.metadataAlternativeChildShape} · ${verified.metadataRowKey} / ${verified.alternativeRowKey}`:verified.changeShape==='metadata-only'?`${verified.changeShape}/${verified.metadataOnlyShape} · ${verified.metadataRowKey}`:verified.changeShape==='situation-only'?`${verified.changeShape}/${verified.situationOnlyShape} · ${verified.situationRowKey}`:verified.changeShape==='alternative-only'?`${verified.changeShape}/${verified.alternativeOnlyShape} · ${verified.alternativeRowKey}`:verified.changeShape==='classification-only'?`${verified.changeShape}/${verified.classificationOnlyShape} · ${verified.classificationRowKey}`:verified.changeShape==='session-only'?`${verified.changeShape}/${verified.sessionOnlyShape} · ${verified.sessionId}`:`${verified.changeShape}${verified.eventOnlyShape?`/${verified.eventOnlyShape}`:''} · WID${verified.wordId||'?'} · ${verified.eventType}`;
      const checks=[['Supported action shape verified',shapeOk,shapeEvidence],['Canonical card row converged locally',cardOk,verified.cardChange?String(cardRow?.rowKey||'missing'):'n/a'],['Canonical card_content row converged locally',contentOk,verified.contentChange?String(contentRow?.rowKey||'missing'):'n/a'],['Canonical state converged to target',stateOk,localStateLabel],['Canonical event converged locally',eventOk,verified.eventChange?String(eventRow?.rowKey||'missing'):'n/a'],['Canonical session converged locally',sessionOk,verified.sessionChange?String(sessionRow?.rowKey||'missing'):'n/a'],['Canonical Learning Metadata converged locally',metadataOk,verified.metadataChange?String(metadataRow?.rowKey||'missing'):'n/a'],['Canonical Learning Metadata Situation converged locally',situationOk,verified.situationChange?String(situationRow?.rowKey||'missing'):'n/a'],['Canonical Learning Metadata Alternative converged locally',alternativeOk,verified.alternativeChange?String(alternativeRow?.rowKey||'missing'):'n/a'],['Canonical Classification converged locally',classificationOk,verified.classificationChange?String(classificationRow?.rowKey||'missing'):'n/a'],['Account Local Edit projection converged locally',localOverrideOk,verified.localOverrideChange?`WID${verified.localEditWordId||'?'} · ${verified.localEditShape||'local-edit'}`:'n/a'],['Account Restore Local Edit projection converged locally',restoreOverrideOk,verified.changeShape==='account-restore'?`${(verified.restoreChanges||[]).filter(x=>String(x.table_name||'')===LOCAL_OVERRIDE_TABLE).length} Local Edit restore row(s)`:'n/a'],['Canonical Alternative/Situation link rows converged locally',linksOk,verified.linkChanges?.length?verified.linkRowKeys.join(' / '):'n/a'],['Materialized mirror fingerprint committed',local.after.manifestHash===local.predicted.manifestHash,`${local.after.rowCount} rows · ${local.after.manifestHash}`],['Processed action rows clear only after acknowledged local commit',outboxOk,`${outboxBefore} → ${outboxAfter} · expected ${expectedOutboxAfter}`],['Mutation ledger + action acknowledgement are complete',mutationOk&&ackOk,`${mutations.length}/${verified.expectedMutations} mutations · ack ${ack?.status||'missing'}`],['Device cursor acknowledgement reached local commit',cursorAckOk,String(cursorAck?.lastAckChangeSeq??'missing')],['Exact action retry is a no-op',retryOk,`${sameActionRetry.length} same-action row(s)`],['Authority v3 head remains unchanged',headOk,`${head.candidate_key} · head ${head.head_version}`]].map(([name,pass,evidence])=>({name,pass:Boolean(pass),evidence:String(evidence)}));
      const blocking=checks.filter(x=>!x.pass).map(x=>x.name),pass=blocking.length===0;
      state.report={format:REPORT_FORMAT,version:REPORT_VERSION,appVersion:APP_VERSION,generatedAt:new Date().toISOString(),mode:REPORT_MODE,device:{deviceKey:meta?.deviceKey||null,platform:/iPhone|iPad|iPod/i.test(navigator.userAgent)?'iPhone Safari/WebKit':'Windows Browser'},authority:{candidateKey:BASE.key,headVersion:BASE.head,snapshotManifestHash:BASE.manifest},summary:{role,trigger,recoveredPendingOutbox,recoveryShape:recoveryPlan?.shape||null,recoveryActionCount:recoveryPlan?.actionCount||0,recoveryActionId:recoveryPlan?.actionId||'',changeShape:verified.changeShape,eventOnlyShape:verified.eventOnlyShape||null,sessionOnlyShape:verified.sessionOnlyShape||null,metadataOnlyShape:verified.metadataOnlyShape||null,situationOnlyShape:verified.situationOnlyShape||null,alternativeOnlyShape:verified.alternativeOnlyShape||null,classificationOnlyShape:verified.classificationOnlyShape||null,classificationRowKey:verified.classificationRowKey||'',localEditShape:verified.localEditShape||null,localEditWordId:verified.localEditWordId||'',localEditCardId:verified.localEditCardId||'',metadataRowKey:verified.metadataRowKey||'',situationRowKey:verified.situationRowKey||'',alternativeRowKey:verified.alternativeRowKey||'',linkRowKeys:verified.linkRowKeys||[],wordId:verified.wordId,localDraftId:verified.localDraftId||'',draftCardId:verified.draftCardId||'',sessionId:verified.sessionId||null,eventType:verified.eventType,serverApplied:role==='source'?Boolean(serverResult?.applied):false,staleOfficialBootstrapReconciled:role==='receiver-reconcile',changeRows:changes.length,precedingRemoteRows:precedingRows,cursorBefore,cursorAfter:committedCursor,outboxBefore,outboxAfter,stateLevel:localStateLabel,materializedRowsBefore:local.predicted.before.rowCount,materializedRowsAfter:local.after.rowCount,mutationRows:mutations.length,acknowledged:ackOk,cursorAcknowledged:cursorAckOk,retrySameActionRows:sameActionRetry.length,pendingRemoteChangeRows:retry.length-sameActionRetry.length,blockingIssues:blocking.length,pass},serverResult:clone(serverResult),changes:clone(changes),before:{cursor:cursorBefore,outboxRows:outboxBefore,materializedRows:local.predicted.before.rowCount,materializedManifestHash:local.predicted.before.manifestHash},after:{cursor:committedCursor,outboxRows:outboxAfter,materializedRows:local.after.rowCount,materializedManifestHash:local.after.manifestHash},checks,issues:{blocking,warnings:['Foreground sync accepts confirmed Canonical Account Restore receiver actions, official Master card/content bootstrap pairs, account-owned Draft create/delete/promote card/content pairs and guarded Draft card_content edits, account-owned Local Edit overlay upsert/revert actions, plus the proven state/event actions, event-only Review/Standard/AI actions, completed Standard/AI Practice sessions, and proven Learning Metadata parent/Situation/Alternative single-row upserts, the production-default parent+Situation existing-Situation compound write, and the query-gated parent+Alternative existing-Alternative real-edit canary; unsupported outbox shapes remain manual Cloud Shadow fallback.','Normal Home, Review, Study-card, Progress, Study Hub, Deck Browser, Learning Metadata, Classification, Draft authoring, and Local Edit pages perform foreground checks on page load and debounced foreground resume; safe supported pending production outbox action groups are retried one action at a time before receiver pull; ?wlpAutoSyncReceiver=0 disables these checks, while ?wlpPendingOutboxRecovery=0 disables only automatic pending-outbox recovery.','No Service Worker/background sync is enabled. This is foreground page sync only.']},invariants:{manualCloudShadowFallbackPreserved:true,sourceOutboxRetainedOnFailure:true,noServiceWorkerSync:true,noConflictAutoOverwrite:true,authorityHeadUnchanged:headOk}};
      if(!pass)throw new Error(blocking.join('; '));
      if(role==='source'||role==='receiver-reconcile')state.sourceFailure=null;
      if(role==='source'&&state.recoveryBatch){state.recoveryBatch.completed.push({actionId,shape:verified.changeShape,eventType:verified.eventType,wordId:verified.wordId||'',localDraftId:verified.localDraftId||'',localEditWordId:verified.localEditWordId||'',cursorAfter:committedCursor,outboxAfter});}
      const completedBatch=role==='source'&&state.recoveryBatch&&outboxAfter===0?clone(state.recoveryBatch):null;
      if(completedBatch){state.report.summary.recoveryBatch={initialOutbox:completedBatch.initialOutbox,totalActions:completedBatch.totalActions,completedActions:completedBatch.completed.length,actions:completedBatch.completed};state.recoveryBatch=null;}
      persistLastReceipt(state.report);
      const targetLabel=verified.changeShape==='account-restore'?`Canonical Account Restore (${changes.length} row${changes.length===1?'':'s'})`:verified.changeShape==='official-card-bootstrap'?`WID${verified.wordId} official card bootstrap`:verified.changeShape==='draft-card-create'?`Draft ${verified.localDraftId}`:verified.changeShape==='draft-card-delete'?`Draft ${verified.localDraftId} delete`:verified.changeShape==='draft-card-promote'?`Draft ${verified.localDraftId} → WID${verified.wordId} promotion`:verified.changeShape==='draft-card-edit'?`Draft ${verified.draftCardId} edit`:verified.changeShape==='local-edit'?`WID${verified.localEditWordId} Local Edit ${verified.localEditShape==='local-edit-revert'?'revert':'save'}`:verified.changeShape==='metadata-alternative-link'?`Learning Metadata ${verified.metadataRowKey} + Alternative ${verified.alternativeRowKey} + link switch`:verified.changeShape==='metadata-situation'?`Learning Metadata ${verified.metadataRowKey} + Situation ${verified.situationRowKey}`:verified.changeShape==='metadata-alternative'?`Learning Metadata ${verified.metadataRowKey} + Alternative ${verified.alternativeRowKey}`:verified.changeShape==='metadata-only'?`Learning Metadata ${verified.metadataRowKey}`:verified.changeShape==='situation-only'?`Learning Metadata Situation ${verified.situationRowKey}`:verified.changeShape==='alternative-only'?`Learning Metadata Alternative ${verified.alternativeRowKey}`:verified.changeShape==='classification-only'?`Classification ${verified.classificationRowKey}`:verified.changeShape==='session-only'?`${verified.sessionOnlyShape==='ai-session'?'AI':'Standard'} session ${verified.sessionId}`:`WID${verified.wordId} ${verified.eventType}`;
      if(role==='receiver-reconcile'){setStatus(`PASS · ${targetLabel} reconciled from Cloud; stale local bootstrap cleared.`,true,`outbox ${outboxBefore} → ${outboxAfter} · cursor ${cursorBefore} → ${committedCursor} · no duplicate bootstrap write sent.`);}
      else if(role==='source'&&outboxAfter>0&&recoveryPlan?.recoverable){state.pendingReceiverRun={trigger:'pending-outbox-recovery-continue',receiverOnly:true};setStatus(`PASS · ${targetLabel} recovered; continuing pending outbox recovery.`,true,`outbox ${outboxBefore} → ${outboxAfter} · action ${actionId} committed · next supported pending action will retry automatically.`);}
      else if(completedBatch&&completedBatch.totalActions>1){setStatus('PASS · Pending outbox recovery batch completed.',true,`outbox ${completedBatch.initialOutbox} → 0 · ${completedBatch.completed.length}/${completedBatch.totalActions} action(s) recovered · last cursor ${committedCursor}.`);}
      else{setStatus(role==='source'?`PASS · ${targetLabel} ${recoveredPendingOutbox?'recovered from pending outbox':'auto-pushed'} at cursor ${committedCursor}.`:`PASS · ${targetLabel} auto-pulled at cursor ${committedCursor}.`,true,`outbox ${outboxBefore} → ${outboxAfter} · ${changes.length} change(s) · ${retry.length-sameActionRetry.length} later remote row(s) pending · manual Cloud Shadow remains available.`);}
      const pendingRemoteRows=Math.max(0,retry.length-sameActionRetry.length);
      if(outboxAfter===0&&pendingRemoteRows>0)state.pendingReceiverRun={trigger:'receiver-backlog-continue',receiverOnly:true};
      window.dispatchEvent(new CustomEvent('wlp-canonical-auto-sync-complete',{detail:{pass:true,role,actionId,wordId:verified.wordId,localDraftId:verified.localDraftId||'',draftCardId:verified.draftCardId||'',localEditShape:verified.localEditShape||null,localEditWordId:verified.localEditWordId||'',localEditCardId:verified.localEditCardId||'',sessionId:verified.sessionId||'',eventType:verified.eventType,changeShape:verified.changeShape,actionSource:verified.actionSource,metadataRowKey:verified.metadataRowKey||'',situationRowKey:verified.situationRowKey||'',alternativeRowKey:verified.alternativeRowKey||'',linkRowKeys:verified.linkRowKeys||[],cursorAfter:committedCursor,outboxAfter,pendingRemoteChangeRows:pendingRemoteRows,recoveryBatchCompleted:Boolean(completedBatch)}}));window.dispatchEvent(new CustomEvent('wlp-canonical-review-candidate-refresh'));if(pendingRemoteRows===0&&outboxAfter===0)await reportOfficialProjection(a,db,committedCursor);return clone(state.report);
    }catch(error){
      const message=error?.message||String(error);
      if(effectiveReceiverOnly&&isTransientReceiverNetworkError(error)){
        state.report={format:REPORT_FORMAT,version:REPORT_VERSION,appVersion:APP_VERSION,generatedAt:new Date().toISOString(),mode:REPORT_MODE,summary:{role:'receiver-deferred',trigger,changeRows:0,blockingIssues:0,pass:true,deferred:true},issues:{blocking:[],warnings:[`Receiver-only Cloud check was deferred: ${message}`,'No local Canonical write was changed. The next page load or foreground resume will retry automatically.']},invariants:{manualCloudShadowFallbackPreserved:true,sourceOutboxRetainedOnFailure:true,noServiceWorkerSync:true,noConflictAutoOverwrite:true}};
        setStatus('WAIT · Receiver check deferred.',null,'Cloud could not be reached for this receiver-only check. Last Sync remains safe; the next foreground check will retry.');
        window.dispatchEvent(new CustomEvent('wlp-canonical-auto-sync-complete',{detail:{pass:true,deferred:true,role:'receiver-deferred',error:message}}));return clone(state.report);
      }
      state.report={format:REPORT_FORMAT,version:REPORT_VERSION,appVersion:APP_VERSION,generatedAt:new Date().toISOString(),mode:REPORT_MODE,summary:{role,trigger,blockingIssues:1,pass:false},issues:{blocking:[message],warnings:['Automatic sync stopped. The source outbox is intentionally not cleaned up on failure; use Cloud Shadow manual steady sync as fallback.']},invariants:{manualCloudShadowFallbackPreserved:true,sourceOutboxRetainedOnFailure:true,noServiceWorkerSync:true,noConflictAutoOverwrite:true}};if(role==='source')state.sourceFailure={message,report:clone(state.report)};setStatus(`CHECK · ${message}`,false,'Do not stage another write. Manual Cloud Shadow steady sync remains the fallback.',{forcePanel:true});window.dispatchEvent(new CustomEvent('wlp-canonical-auto-sync-complete',{detail:{pass:false,role,error:message}}));return clone(state.report);
    }finally{
      try{db?.close();}catch(_){}
      state.busy=false;updateExportButton();
      const queuedSource=state.pendingSourceRun;state.pendingSourceRun=null;
      const queuedReceiver=state.pendingReceiverRun;state.pendingReceiverRun=null;
      if(queuedSource){
        if(queuedReceiver)state.pendingReceiverRun=queuedReceiver;
        setTimeout(()=>{void runSync(queuedSource);},0);
      }else if(queuedReceiver){
        setTimeout(()=>{void runSync(queuedReceiver);},0);
      }
    }
  }

  function onStaged(event){const d=event?.detail||{},eventType=String(d.eventType||''),sourceStream=String(d.sourceStream||''),tableName=String(d.tableName||''),mutationKind=String(d.mutationKind||''),mutationCount=Number(d.mutationCount||0),source=String(d.source||'');const supported=((source==='official-card-bootstrap'||source==='draft-card-create'||source==='draft-card-delete'||source==='draft-card-promote')&&mutationCount===2)||(source==='draft-card-edit'&&tableName==='card_content'&&mutationKind==='upsert'&&mutationCount===1)||((source==='local-edit-upsert'||source==='local-edit-revert')&&tableName===LOCAL_OVERRIDE_TABLE&&mutationKind==='upsert'&&mutationCount===1)||(PAIR_EVENT_TYPES.has(eventType)&&mutationCount===2)||(EVENT_ONLY_TYPES.has(eventType)&&mutationCount===1)||(eventType==='event'&&sourceStream===ACTIVITY_EVENT_STREAM&&mutationCount===1)||(eventType==='event'&&sourceStream===INTERACTION_EVENT_STREAM&&mutationCount===1)||((eventType===STANDARD_EVENT_TYPE||eventType===STANDARD_RATING_CORRECTION_TYPE)&&sourceStream===STANDARD_EVENT_STREAM&&mutationCount===1)||(eventType==='event'&&sourceStream===AI_EVENT_STREAM&&mutationCount===1)||(tableName==='learning_sessions'&&mutationKind==='insert'&&mutationCount===1)||(tableName==='card_learning_metadata'&&mutationKind==='upsert'&&mutationCount===1)||(tableName==='learning_situations'&&mutationKind==='upsert'&&mutationCount===1)||(tableName==='learning_alternatives'&&mutationKind==='upsert'&&mutationCount===1)||(tableName==='card_classification'&&mutationKind==='upsert'&&mutationCount===1)||((source==='learning-metadata-situation-edit-canary'||source==='learning-metadata-situation-default-write'||source==='learning-metadata-situation-delete-canary'||source==='learning-metadata-situation-restore-canary'||source==='learning-metadata-situation-conflict-canary'||source==='learning-metadata-alternative-edit-canary')&&mutationCount===2)||(source==='learning-metadata-alternative-link-canary'&&mutationCount===4);if(!supported)return;setTimeout(()=>{void runSync({trigger:`${String(d.source||'canonical')}-outbox-staged`,expectedActionId:String(d.actionId||'')});},80);}
  function requestDefaultReceiver(trigger,{delay=0,markNow=false}={}){
    if(!state.defaultReceiverEnabled)return;
    if(document.visibilityState&&document.visibilityState!=='visible')return;
    const now=Date.now();
    if(now-state.lastReceiverRequestAt<RESUME_COOLDOWN_MS)return;
    if(markNow)state.lastReceiverRequestAt=now;
    if(state.resumeTimer)clearTimeout(state.resumeTimer);
    state.resumeTimer=setTimeout(()=>{
      state.resumeTimer=null;
      if(!state.defaultReceiverEnabled)return;
      if(document.visibilityState&&document.visibilityState!=='visible')return;
      const at=Date.now();
      if(!markNow&&at-state.lastReceiverRequestAt<RESUME_COOLDOWN_MS)return;
      state.lastReceiverRequestAt=at;
      void runSync({trigger,receiverOnly:true});
    },Math.max(0,Number(delay)||0));
  }
  function onForegroundResume(){
    if(!state.defaultReceiverEnabled)return;
    if(Date.now()<state.suppressResumeUntil)return;
    requestDefaultReceiver(`receiver-${state.pageKind||'page'}-foreground-resume`,{delay:RESUME_DEBOUNCE_MS});
  }
  function init(){
    window.addEventListener('wlp-canonical-outbox-staged',onStaged);
    const params=new URLSearchParams(location.search),explicitReceiver=params.get(RECEIVER_FLAG)==='1',receiverDisabled=params.get(RECEIVER_DISABLE_FLAG)==='0',recoveryDisabled=params.get(RECOVERY_DISABLE_FLAG)==='0',audit=params.get(AUDIT_FLAG)==='1',reviewPage=/(^|\/)review(?:\.html)?\/?$/i.test(location.pathname),studyPage=/(^|\/)batch(?:\.html)?\/?$/i.test(location.pathname),progressPage=/(^|\/)progress(?:\.html)?\/?$/i.test(location.pathname),studyHubPage=/(^|\/)study-hub(?:\.html)?\/?$/i.test(location.pathname),deckBrowserPage=/(^|\/)deck-browser(?:\.html)?\/?$/i.test(location.pathname),learningMetadataPage=/(^|\/)editor-learning-metadata(?:\.html)?\/?$/i.test(location.pathname),classificationPage=/(^|\/)editor-classification(?:\.html)?\/?$/i.test(location.pathname),draftNewPage=/(^|\/)editor-new-card(?:\.html)?\/?$/i.test(location.pathname),draftsPage=/(^|\/)editor-drafts(?:\.html)?\/?$/i.test(location.pathname),draftEditPage=/(^|\/)editor-draft-edit(?:\.html)?\/?$/i.test(location.pathname),localEditsPage=/(^|\/)editor-local-edits(?:\.html)?\/?$/i.test(location.pathname),localEditPage=/(^|\/)editor-local-edit(?:\.html)?\/?$/i.test(location.pathname);
    const scriptPath=(()=>{try{return new URL(document.currentScript?.src||'./canonical-auto-sync-canary.js',location.href).pathname;}catch(_){return '';}})(),appRoot=scriptPath?scriptPath.replace(/\/[^/]*$/,'/'):'';
    const homePage=Boolean(appRoot)&&(location.pathname===appRoot||location.pathname===`${appRoot}index`||location.pathname===`${appRoot}index.html`);
    const defaultForegroundReceiver=(homePage||reviewPage||studyPage||progressPage||studyHubPage||deckBrowserPage||learningMetadataPage||classificationPage||draftNewPage||draftsPage||draftEditPage||localEditsPage||localEditPage)&&!receiverDisabled;
    state.defaultReceiverEnabled=defaultForegroundReceiver;
    state.pendingOutboxRecoveryEnabled=!recoveryDisabled;
    state.pageKind=homePage?'home':reviewPage?'review':studyPage?'study':progressPage?'progress':studyHubPage?'study-hub':deckBrowserPage?'deck-browser':learningMetadataPage?'learning-metadata':classificationPage?'classification':draftNewPage?'draft-new':draftsPage?'drafts':draftEditPage?'draft-edit':localEditsPage?'local-edits':localEditPage?'local-edit':'';
    state.auditEnabled=audit||explicitReceiver;
    state.lastReceipt=readLastReceipt();
    if(state.auditEnabled){makePanel();if(state.lastReceipt)setStatus('AUDIT · Last Sync receipt available.',true,'A new receiver check will still run; if it is a no-op, Export Last Sync JSON keeps the preceding material sync receipt.');}
    if(defaultForegroundReceiver){
      const trigger=homePage?'receiver-home-load-default':reviewPage?'receiver-review-load-default':studyPage?'receiver-study-load-default':progressPage?'receiver-progress-load-default':studyHubPage?'receiver-study-hub-load-default':deckBrowserPage?'receiver-deck-browser-load-default':learningMetadataPage?'receiver-learning-metadata-load-default':classificationPage?'receiver-classification-load-default':draftNewPage?'receiver-draft-new-load-default':draftsPage?'receiver-drafts-load-default':draftEditPage?'receiver-draft-edit-load-default':localEditsPage?'receiver-local-edits-load-default':'receiver-local-edit-load-default';
      requestDefaultReceiver(trigger,{delay:150,markNow:true});
      document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')onForegroundResume();});
      window.addEventListener('focus',onForegroundResume);
    }else if(explicitReceiver){
      setTimeout(()=>{void runSync({trigger:'receiver-page-load-canary',receiverOnly:true});},150);
    }
  }
  const publicApi=Object.freeze({version:9,canWaitForStudyAppend:r5CanWaitForStudyAppend,cardPairTypes:['official-card-bootstrap','draft-card-create','draft-card-delete','draft-card-promote'],pairEventTypes:[...PAIR_EVENT_TYPES],eventOnlyTypes:[...EVENT_ONLY_TYPES,'activity:event:study-encounter','interaction:event:card-study','standard:event','standard:rating_correction','ai:event'],singleRowTypes:['draft:card_content:upsert','standard:learning_sessions:insert','card_learning_metadata:upsert','learning_situations:upsert','learning_alternatives:upsert','card_classification:upsert','card_local_overrides:upsert'],runSync,getReport:()=>clone(state.report),getLastReceipt:()=>clone(state.lastReceipt)});
  window.WLPCanonicalForegroundSync=publicApi;
  window.WLPCanonicalAutoSyncCanary=publicApi;
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();
