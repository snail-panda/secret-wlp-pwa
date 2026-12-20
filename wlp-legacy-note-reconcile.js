/* WLP — WID4120 legacy compatibility rebase R2. Explicit, one-card, browser-local only.
 * No Cloud mutation, IndexedDB writes, sync trigger, or deletion of any Local Edit.
 * Unknown edits are never overwritten. The active legacy read gates remain unchanged.
 */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else api.bind(root);
})(typeof window!=='undefined'?window:this,function(){
  'use strict';
  const WID='4120', ID='e8c38981-5ecc-5b87-80e9-6a848ead048f';
  const LOCAL='wlp:local-overrides:v1', PENDING='WLP Canonical Local Edit Pending V1';
  const BACKUP_PREFIX='wlp:legacy-note-reconcile:backup:v1:';
  const KEY='v3:79a35fbf0c693e5f6fddfbfbb778180b0f4da14ac5f9fc57456d7c7f12636fdc';
  const MANIFEST='2ed3ad8fb1b9dfecfe9b66095f92ae644f8d0f88c5da5b752d06b26ca5897d63';
  const OLD_NOTE='Worth learning separately from defer = postpone. Common with experts, senior people, authorities, or someone better qualified.';
  const OLD_SOURCE='voca_0099–0109 | unmatched | folders: voca_0104 | searches: defer to someone';
  const FIELDS=Object.freeze({'Word':'word','IPA':'ipa','Part of Speech':'part_of_speech','Definition':'definition','Synonym(s)':'synonyms','Example Sentence':'example_sentence','Note(s)':'notes','Category':'category','Source':'source'});
  const EXPECTED=Object.freeze({
  "word": "defer to someone",
  "ipa": "/dɪˈfɝː tə ˈsʌm.wʌn/",
  "part_of_speech": "verb pattern",
  "definition": "To accept or follow another person's judgment, authority, expertise, or wishes instead of insisting on one's own.",
  "synonyms": "yield to, submit to, rely on, Let someone decide / It's up to someone, Listen to someone / Follow someone's advice, Trust someone's judgment",
  "example_sentence": "I'll defer to you on the technical details.",
  "notes": "Worth learning separately from defer = postpone. Common with experts, senior people, authorities, or someone better qualified. 日本語で一言なら「その人の判断に任せる／その人を立てて、その判断に従う」。'I'll defer to you on that.' =「そこはあなたの判断に任せるよ」。Often used with someone more expert or authoritative; it need not imply servility. Keep separate from defer + thing = postpone.",
  "category": "",
  "source": "voca_0099–0109 | unmatched | folders: voca_0104 | searches: defer to someone | voca_0123"
});
  const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
  const obj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
  const assert=(ok,m)=>{if(!ok)throw new Error(m);};
  const hex=/^[a-f0-9]{64}$/i;
  const stable=v=>Array.isArray(v)?v.map(stable):obj(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;
  const json=v=>JSON.stringify(stable(v));
  const same=(a,b)=>json(a)===json(b);
  function readMap(raw){const map=raw===null?{}:JSON.parse(raw);assert(obj(map),'Local Edit data is not a valid map.');return map;}
  function assertContent(content){
    assert(content?.card_id===ID,'Card content identity changed.');
    for(const key of Object.values(FIELDS))assert(content[key]===EXPECTED[key],`Canonical ${key} differs from the reviewed WID4120 content.`);
  }
  function assertEntry(e){
    assert(e?.kind==='official'&&e.cardId===ID&&e.card?.card_id===ID&&e.card.word_id===Number(WID)&&e.card.legacy_key===`wid:${WID}`&&e.card.status==='active'&&e.card.origin_kind==='official'&&e.localOverride===null,'WID4120 is not the reviewed Official card or has an active Cloud override.');
    assertContent(e.baseContent);assertContent(e.effectiveContent);
  }
  function plan(raw){
    const map=readMap(raw),old=map[WID];
    if(!own(map,WID))return {changes:[],absent:true};
    assert(obj(old),'WID4120 Local Edit is malformed.');
    const changes=[];
    // Require the exact previously reviewed full Local Edit. Unknown or missing
    // fields must not be filled from assumptions or silently overwritten.
    for(const [label,key] of Object.entries(FIELDS)){
      const value=old[label],next=EXPECTED[key];
      assert(typeof value==='string',`Missing or invalid local ${label}.`);
      if(value===next)continue;
      assert((label==='Note(s)'&&value===OLD_NOTE)||(label==='Source'&&value===OLD_SOURCE),`Unreviewed difference in WID4120 ${label}; local copy retained.`);
      changes.push({field:label,before:value,after:next});
    }
    if(!changes.length)return {changes,absent:false};
    const next={...old};for(const c of changes)next[c.field]=c.after;
    const nextMap={...map,[WID]:next};
    return {changes,absent:false,old,next,afterRaw:JSON.stringify(nextMap,null,2),otherEdits:Object.keys(map).length-1};
  }
  function assertAuthority(a){assert(a?.candidateKey===KEY&&a.headVersion===3&&a.snapshotManifestHash===MANIFEST,'Canonical Authority differs from the reviewed version.');}
  function assertBoundary(b,local){
    assertAuthority(b.authority);
    assert(b.accountKey===local.accountKey&&b.cursor===local.cursor,'Cloud account or cursor changed. Return Home to finish sync, then preview again.');
  }
  function checkLocals(s){
    const {active,projection,mirror,cursor,card,content,outbox,deviceKey,accountKey,userId}=s;
    assert(active?.source==='cloud'&&hex.test(active.accountKey||'')&&active.accountKey===accountKey&&active.authorityKey===KEY&&hex.test(active.libraryManifestHash||'')&&typeof active.generation==='string'&&active.generation.length>10&&Number.isSafeInteger(active.count)&&active.count>=6660&&Number.isSafeInteger(active.cursor)&&active.cursor>=614,'Verified account-bound Official projection is not available.');
    assertAuthority(mirror);assertAuthority(cursor);
    assert(userId&&mirror.userId===userId&&deviceKey&&mirror.deviceKey===deviceKey,'Mirror account/device identity mismatch.');
    assert(Number.isSafeInteger(mirror.materializedSyncCursor)&&mirror.materializedSyncCursor>=active.cursor&&mirror.lastSyncCursor===mirror.materializedSyncCursor&&cursor.lastSyncCursor===mirror.materializedSyncCursor,'Mirror cursor is not materialized.');
    assert(hex.test(mirror.materializedManifestHash||'')&&mirror.materializedManifestHash===cursor.materializedManifestHash,'Mirror manifest metadata mismatch.');
    assert(outbox===0,'Pending Outbox exists. Return Home and let sync finish.');
    assert(projection?.generation===active.generation&&projection.cardId===ID&&projection.wordId===Number(WID),'Official projection row identity mismatch.');
    assertEntry(projection.entry);
    // IndexedDB store name supplies the table identity. The production bootstrap,
    // foreground sync and repair writers persist {rowKey,payloadHash,tombstone,payload},
    // not tableName. If an older representation includes tableName, check it too.
    assert(card&&(card.tableName===undefined||card.tableName==='cards')&&card.rowKey===ID&&card.tombstone===false,'Mirror cards store row key/tombstone mismatch.');
    assert(card.payload?.card_id===ID&&card.payload.word_id===Number(WID)&&card.payload.legacy_key===`wid:${WID}`&&card.payload.status==='active'&&card.payload.origin_kind==='official','Mirror card payload identity/status mismatch.');
    assert(content&&(content.tableName===undefined||content.tableName==='card_content')&&content.rowKey===ID&&content.tombstone===false,'Mirror card_content store row key/tombstone mismatch.');assertContent(content.payload);
    assert(hex.test(card.payloadHash||'')&&hex.test(content.payloadHash||''),'Mirror row hash missing.');
    return {accountKey,deviceKey,generation:active.generation,projectionCursor:active.cursor,projectionManifest:active.libraryManifestHash,count:active.count,cursor:mirror.materializedSyncCursor,mirrorManifest:mirror.materializedManifestHash,cardHash:card.payloadHash,contentHash:content.payloadHash};
  }
  function assertCloud(read,pin){
    const lib=read?.library;
    assert(lib?.format==='WLP_CANONICAL_LIBRARY_EXPORT'&&lib.version===1&&hex.test(lib.libraryManifestHash||'')&&hex.test(lib.sourceCanonicalManifestHash||''),'Cloud Library verification failed.');
    assertBoundary({accountKey:read.accountKey,cursor:lib.highWaterChangeSeq,authority:lib.authority},pin);
    assert(Array.isArray(lib.officialCards)&&lib.officialCards.length===pin.count&&lib.summary?.officialCardCount===pin.count,'Official card count differs. Refresh Home before repair.');
    const matches=lib.officialCards.filter(e=>e.card?.word_id===Number(WID));assert(matches.length===1,'Cloud WID4120 missing or duplicated.');assertEntry(matches[0]);
    return {libraryManifest:lib.libraryManifestHash};
  }
  function requireNoPending(storage){assert(storage.getItem(PENDING)===null,'A Local Edit write is still pending. Finish it before repair.');}
  // Synchronous commit; stale map or pending journal -> stop before any edit.
  // A dedicated immutable backup is persisted and read back before the only
  // content write. Never emits the canonical-local-edit write event.
  function commit(storage,pinnedRaw,pin,p,nonce){
    requireNoPending(storage);
    assert(storage.getItem(LOCAL)===pinnedRaw,'Local Edit data changed during review. Preview again.');
    const checked=plan(pinnedRaw);assert(checked.changes.length&&same(checked.changes,p.changes)&&checked.afterRaw===p.afterRaw,'Reviewed changes no longer match.');
    assert(typeof nonce==='string'&&/^[a-z0-9-]+$/i.test(nonce),'Backup identity is invalid.');
    const backupKey=BACKUP_PREFIX+nonce;
    assert(storage.getItem(backupKey)===null,'Backup already exists; preview again.');
    const backup=JSON.stringify({format:'WLP_LEGACY_NOTE_RECONCILE_BACKUP_V1',createdAt:new Date().toISOString(),wordId:WID,cardId:ID,accountKey:pin.accountKey,cursor:pin.cursor,localEdit:checked.old,changes:checked.changes});
    storage.setItem(backupKey,backup);assert(storage.getItem(backupKey)===backup,'Could not verify previous Local Edit backup. No card change.');
    requireNoPending(storage);assert(storage.getItem(LOCAL)===pinnedRaw,'Local Edit changed while saving backup. Preview again.');
    storage.setItem(LOCAL,checked.afterRaw);
    assert(storage.getItem(LOCAL)===checked.afterRaw,'Local Edit readback changed. Backup retained; recheck before further editing.');
    return {backupKey,changes:checked.changes,otherEdits:checked.otherEdits};
  }
  const req=r=>new Promise((yes,no)=>{r.onsuccess=()=>yes(r.result);r.onerror=()=>no(r.error||Error('Saved data read failed.'));});
  const done=t=>new Promise((yes,no)=>{t.oncomplete=yes;t.onabort=()=>no(t.error||Error('Read transaction aborted.'));t.onerror=()=>no(t.error||Error('Read transaction failed.'));});
  async function readExisting(env,name,stores,read){
    const known=await env.indexedDB.databases();assert(known.some(x=>x.name===name),`${name} is not installed.`);
    const db=await new Promise((yes,no)=>{const r=env.indexedDB.open(name);r.onupgradeneeded=()=>{r.transaction.abort();no(Error('Database not installed.'));};r.onsuccess=()=>yes(r.result);r.onerror=()=>no(r.error);r.onblocked=()=>no(Error('Database busy.'));});
    try{assert(db.version===1&&stores.every(s=>db.objectStoreNames.contains(s)),'Unexpected saved database schema.');const t=db.transaction(stores,'readonly'),end=done(t);const value=await Promise.all([read(t),end]);return value[0];}finally{db.close();}
  }
  async function sha(env,value){const bytes=await env.crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));return Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('');}
  async function snapshot(env){
    requireNoPending(env.localStorage);
    const [config,session]=await readExisting(env,'wlp-cloud-shadow-v0',['meta'],t=>Promise.all([req(t.objectStore('meta').get('supabase_config')),req(t.objectStore('meta').get('supabase_session'))]));
    assert(config?.url&&session?.userId&&session?.accessToken,'Cloud account sign-in is missing.');
    const u=new URL(config.url);assert(u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash&&!u.pathname.replace(/\//g,''),'Cloud account URL invalid.');
    const accountKey=await sha(env,`wlp-shadow-p1b|${u.origin}|${session.userId}`);
    const [activeRec]=await readExisting(env,'wlp-official-shadow-p1-v1',['meta'],t=>Promise.all([req(t.objectStore('meta').get('active'))]));
    const active=activeRec?.value;
    assert(typeof active?.generation==='string','Official projection not installed.');
    const [activeAgain,projection]=await readExisting(env,'wlp-official-shadow-p1-v1',['meta','official'],t=>Promise.all([req(t.objectStore('meta').get('active')),req(t.objectStore('official').get([active.generation,ID]))]));
    assert(same(active,activeAgain?.value),'Official projection changed while reading.');
    const [mirror,cursor,card,content,outbox]=await readExisting(env,'wlp-cloud-v1',['sync_meta','cards','card_content','sync_outbox'],t=>Promise.all([req(t.objectStore('sync_meta').get('authority_mirror')),req(t.objectStore('sync_meta').get('sync_cursor')),req(t.objectStore('cards').get(ID)),req(t.objectStore('card_content').get(ID)),req(t.objectStore('sync_outbox').count())]));
    const pin=checkLocals({active,projection,mirror,cursor,card,content,outbox,deviceKey:env.localStorage.getItem('wlp:device-id:v1'),accountKey,userId:session.userId});
    assert(await sha(env,json(card.payload))===card.payloadHash&&await sha(env,json(content.payload))===content.payloadHash,'Mirror row payload hash mismatch.');
    return pin;
  }
  function bind(env){
    const $=id=>env.document.getElementById(id),section=$('legacy-note-reconcile');if(!section)return;
    const preview=$('legacy-note-preview'),apply=$('legacy-note-apply'),result=$('legacy-note-result'),diff=$('legacy-note-diff'),complete=$('legacy-note-complete');
    let stored=null,busy=false;
    function show(text){result.textContent=text;}
    function reset(){stored=null;apply.disabled=true;diff.hidden=true;complete.hidden=true;}
    function working(v){busy=v;preview.disabled=v;apply.disabled=v||!stored;}
    function paintPlan(p){diff.replaceChildren();for(const c of p.changes){const field=env.document.createElement('h3');field.textContent=c.field;const before=env.document.createElement('p');before.textContent='Current: '+c.before;const after=env.document.createElement('p');after.textContent='Verified Cloud: '+c.after;diff.append(field,before,after);}diff.hidden=false;}
    // Do not clutter the normal setup after a successful reconciliation.
    try{const p=plan(env.localStorage.getItem(LOCAL));if(!p.changes.length)return;}catch(_){section.hidden=false;}
    section.hidden=false;
    preview.addEventListener('click',async()=>{
      if(busy)return;reset();working(true);
      try{requireNoPending(env.localStorage);const raw=env.localStorage.getItem(LOCAL),p=plan(raw);if(!p.changes.length){show('Already reconciled. No data changed.');complete.hidden=false;return;}
        show('Checking this browser and authenticated Cloud Library. No card changes yet…');
        const reader=env.WLPCanonicalLibraryShadowReader;assert(typeof reader?.read==='function'&&typeof reader?.boundary==='function','Verified Cloud reader unavailable.');
        const pin=await snapshot(env),read=await reader.read();assertCloud(read,pin);
        const boundary=await reader.boundary();assertBoundary(boundary,pin);
        assert(same(pin,await snapshot(env)),'Local Library changed while checking. Preview again.');requireNoPending(env.localStorage);assert(env.localStorage.getItem(LOCAL)===raw,'Local Edit changed during check. Preview again.');
        stored={pin,raw,p};paintPlan(p);show(`PASS · ${p.changes.length} reviewed field(s) · cursor ${pin.cursor}. No card changes yet. Other ${p.otherEdits} Local Edits will be retained.`);
      }catch(e){show('BLOCKED · '+String(e?.message||e));reset();}finally{working(false);}
    });
    apply.addEventListener('click',async()=>{
      if(busy||!stored)return;const staged=stored;working(true);
      try{
        show('Rechecking current account, cursor and local copy…');
        const execute=async()=>{
          const boundary=await env.WLPCanonicalLibraryShadowReader.boundary();assertBoundary(boundary,staged.pin);
          assert(same(staged.pin,await snapshot(env)),'Local Library changed after preview. Preview again.');
          assert(env.document.visibilityState==='visible','Keep this page in the foreground.');
          return commit(env.localStorage,staged.raw,staged.pin,staged.p,env.crypto.randomUUID());
        };
        assert(typeof env.navigator.locks?.request==='function','Cross-tab safety lock unavailable in this browser.');
        const receipt=await env.navigator.locks.request('wlp:official-projection-auto:r1',{mode:'exclusive',ifAvailable:true},lock=>{assert(lock,'Another tab is refreshing the Official Library. Preview again.');return execute();});
        reset();show(`PASS · WID4120 updated (${receipt.changes.map(x=>x.field).join(', ')}). Previous Local Edit backed up; ${receipt.otherEdits} other Local Edits preserved. No Cloud or learning data written.`);complete.hidden=false;
      }catch(e){reset();show('CHECK · '+String(e?.message||e));}finally{working(false);}
    });
  }
  return Object.freeze({bind,plan,commit,checkLocals,assertCloud,assertBoundary,assertEntry,EXPECTED,OLD_NOTE,OLD_SOURCE,WID,ID,LOCAL,PENDING,BACKUP_PREFIX,KEY,MANIFEST});
});
