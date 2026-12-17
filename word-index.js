/* Word Index R1 — read-only discovery of published and verified Official cards. */
(function(root){
  'use strict';
  const clean = v => String(v ?? '').trim();
  const cmp = new Intl.Collator('en', {sensitivity:'base',numeric:true});
  const positive = v => /^\d+$/.test(clean(v)) && Number.isSafeInteger(Number(v)) && Number(v)>0 ? Number(v) : null;
  const fold = v => clean(v).normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
  const exactBatch = v => /^voca_\d{4,}$/i.test(clean(v)) ? clean(v).toLowerCase() : '';
  function parseTsv(text){
    text=String(text).replace(/^\uFEFF/,'');
    const table=[];let row=[],field='',quoted=false;
    function endRow(){row.push(field);if(row.some(x=>x.trim()))table.push(row);row=[];field='';}
    for(let i=0;i<text.length;i++){
      const c=text[i],n=text[i+1];
      if(quoted){
        if(c==='"'&&n==='"'){field+='"';i++;}
        else if(c==='"')quoted=false;
        else field+=c;
      } else if(c==='"'&&!field)quoted=true;
      else if(c==='\t'){row.push(field);field='';}
      else if(c==='\n'||c==='\r'){if(c==='\r'&&n==='\n')i++;endRow();}
      else field+=c;
    }
    if(quoted)throw Error('Unterminated quoted field in master.');
    if(field||row.length)endRow();
    const keys=(table.shift()||[]).map(clean);
    for(const key of ['Word','WordID','Batch #','Part of Speech','Source'])if(!keys.includes(key))throw Error('Missing master column: '+key);
    if(table.some(r=>r.length!==keys.length))throw Error('Unexpected master column count.');
    return table.map(r=>Object.fromEntries(keys.map((k,i)=>[k,clean(r[i])])));
  }
  function makeRows(raw,overrides={}){
    if(!Array.isArray(raw)||!raw.length)throw Error('No cards available.');
    const seen=new Set();
    return raw.map(row=>{
      const wid=positive(row.WordID);
      if(!wid||seen.has(wid))throw Error('Invalid or duplicate WordID.');
      seen.add(wid);
      const edit=overrides[String(wid)];
      const effective=edit&&typeof edit==='object'&&!Array.isArray(edit)?{...row,...Object.fromEntries(['Word','Part of Speech'].filter(k=>Object.prototype.hasOwnProperty.call(edit,k)).map(k=>[k,edit[k]]))}:row;
      const word=clean(effective.Word),pos=clean(effective['Part of Speech']);
      if(!word)throw Error('Missing headword: WID'+wid);
      const normalized=fold(word);
      // Do not infer a creation batch from an editorial note or a local override.
      return {wid,word,pos,deck:positive(row['Batch #']),guidance:positive(row['Guidance #']),batch:exactBatch(row.Source),normalized,
        letter:/^[a-z]/.test(normalized)?normalized[0].toUpperCase():'#',kind:/\s/.test(word)?'phrase':'word'};
    });
  }
  function posMatches(r,key){
    if(key==='all')return true;
    const p=fold(r.pos);
    const groups={
      noun:/\b(noun|n)\b/,
      verb:/\b(verb|v)\b/,
      adjective:/\b(adjective|adj|a)\b/,
      adverb:/\b(adverb|adv)\b/,
      idiom:/\bidiom(?:atic)?\b/,
      'phrasal verb':/\bphrasal\s+verb\b/,
      phrase:/\b(phrase|pattern|construction|expression|collocation)\b/
    };
    return key==='other'?!Object.values(groups).some(re=>re.test(p)):Boolean(groups[key]?.test(p));
  }
  function byDeck(a,b){return (a.deck??Infinity)-(b.deck??Infinity)||(a.guidance??Infinity)-(b.guidance??Infinity)||a.wid-b.wid;}
  function selectRows(rows,f){
    let result=rows;
    // "Latest 200" means the 200 highest WIDs in this library, before filtering.
    if(f.range!=='all')result=[...rows].sort((a,b)=>b.wid-a.wid).slice(0,Number(f.range));
    const q=fold(f.query).replace(/\s+/g,' ');
    result=result.filter(r=>(!q||r.normalized.replace(/\s+/g,' ').includes(q))&&
      (f.letter==='all'||r.letter===f.letter)&&(f.batch==='all'||r.batch===f.batch)&&
      (f.deck==='all'||String(r.deck??'none')===f.deck)&&(f.kind==='all'||r.kind===f.kind)&&posMatches(r,f.pos));
    const alpha=(a,b)=>cmp.compare(a.word,b.word)||a.wid-b.wid;
    const sorters={az:alpha,za:(a,b)=>-cmp.compare(a.word,b.word)||a.wid-b.wid,new:(a,b)=>b.wid-a.wid,old:(a,b)=>a.wid-b.wid,deck:byDeck};
    return result.sort(sorters[f.sort]||alpha);
  }
  const api={parseTsv,makeRows,selectRows,posMatches,exactBatch,byDeck};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  if(!root?.document)return;
  const $=id=>document.getElementById(id);
  const defaults={query:'',sort:'az',range:'all',batch:'all',deck:'all',kind:'all',pos:'all',letter:'all',compact:false,limit:'200',source:'master',page:1};
  const params=new URLSearchParams(location.search);
  let state={...defaults},rows=[],loaded=false,loading=false,revision=0,loadedSource='',timer;
  const ids=['query','sort','range','batch','deck','kind','pos','limit','source'];
  ids.filter(x=>!['batch','deck'].includes(x)).forEach(id=>{
    const v=params.get(id);
    if(v!==null&&(id==='query'||Array.from($(id).options).some(o=>o.value===v)))state[id]=v;
    $(id).value=state[id];
  });
  const initialLetter=params.get('letter');
  if(/^[A-Z#]$/.test(initialLetter||''))state.letter=initialLetter;
  state.compact=params.get('compact')==='1';$('compact').checked=state.compact;
  state.page=positive(params.get('page'))||1;
  const initialBatch=params.get('batch'),initialDeck=params.get('deck');
  const letters=['all',...'ABCDEFGHIJKLMNOPQRSTUVWXYZ','#'];
  letters.forEach(letter=>{
    const b=document.createElement('button');b.type='button';b.textContent=letter==='all'?'All':letter;
    b.dataset.letter=letter;b.setAttribute('aria-pressed',String(letter===state.letter));
    b.addEventListener('click',()=>{state.letter=letter;state.page=1;render();});$('letters').append(b);
  });
  function setOptions(id,values,label,desired){
    const select=$(id);
    select.replaceChildren(new Option(label,'all'),...values.map(([value,title])=>new Option(title,value)));
    state[id]=Array.from(select.options).some(o=>o.value===desired)?desired:'all';
    select.value=state[id];
  }
  function fillOptions(wantedBatch,wantedDeck){
    const batches=[...new Set(rows.map(r=>r.batch).filter(Boolean))].sort((a,b)=>cmp.compare(b,a));
    setOptions('batch',batches.map(x=>[x,x]),'All batches',wantedBatch);
    const decks=[...new Set(rows.map(r=>r.deck).filter(Boolean))].sort((a,b)=>a-b);
    const deckOptions=decks.map(x=>[String(x),'WLP'+String(x).padStart(3,'0')]);
    if(rows.some(r=>!r.deck))deckOptions.push(['none','Unassigned']);
    setOptions('deck',deckOptions,'All decks',wantedDeck);
  }
  function readOverrides(){
    const raw=localStorage.getItem('wlp:local-overrides:v1');
    const parsed=raw?JSON.parse(raw):{};
    if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw Error('Local edits could not be read safely.');
    return parsed;
  }
  async function load(wantedBatch=state.batch,wantedDeck=state.deck){
    const ticket=++revision,source=state.source;loading=true;loaded=false;rows=[];
    $('reload').disabled=true;$('source-info').textContent='Loading library…';render(false);
    try{
      const overrides=readOverrides();
      let raw,info;
      if(source==='official'){
        if(!root.WLPP1DStudyTrial?.readRows)throw Error('Verified Official reader unavailable.');
        const result=await root.WLPP1DStudyTrial.readRows(overrides);
        raw=result.rows;info=result.info;
      }else{
        const response=await fetch('./flashcards/wlp/wlp-flashcard-master.tsv?wordIndex=1',{cache:'no-store'});
        if(!response.ok)throw Error('Published master unavailable (HTTP '+response.status+').');
        raw=parseTsv(await response.text());
        info={cached:response.headers.get('X-WLP-Index-Cache')==='1'};
      }
      const next=makeRows(raw,source==='master'?overrides:{});
      if(ticket!==revision)return;
      rows=next;loaded=true;loadedSource=source;
      fillOptions(wantedBatch,wantedDeck);
      $('source-info').textContent=source==='official'
        ? rows.length.toLocaleString()+' Official cards · Local projection cursor '+info.cursor+' · Read-only'
        : rows.length.toLocaleString()+' master cards · '+(info.cached?'Offline cached copy · ':'')+'Local edits included';
    }catch(error){
      if(ticket!==revision)return;
      $('source-info').textContent=source==='official'?'Verified Official library unavailable. Select Published master to continue.':'Published library could not be loaded.';
      $('message').textContent=String(error?.message||error);
    }finally{
      if(ticket===revision){loading=false;$('reload').disabled=false;render();}
    }
  }
  function persist(){
    const p=new URLSearchParams();
    for(const [key,val] of Object.entries(state))if(val!==defaults[key])p.set(key,key==='compact'?'1':String(val));
    const query=p.toString();
    try{history.replaceState(null,'',location.pathname+(query?'?'+query:''));}catch(_){}
  }
  function linkFor(r){
    if(!r.deck)return null;
    return './flashcards/wlp/batch.html?batch='+String(r.deck).padStart(3,'0')+'&wordid='+r.wid+
      (loadedSource==='official'?'&wlpProjectionTrial=1':'');
  }
  function render(save=true){
    if(!loaded){$('table-wrap').hidden=true;$('pagination').hidden=true;$('message').hidden=loading;$('count').textContent=loading?'Loading…':'Unavailable';return;}
    const result=selectRows(rows,state);
    const limit=state.limit==='all'?Math.max(1,result.length):Number(state.limit);
    const totalPages=Math.max(1,Math.ceil(result.length/limit));
    state.page=Math.min(totalPages,Math.max(1,state.page));
    const start=(state.page-1)*limit,end=Math.min(start+limit,result.length);
    $('count').textContent=result.length.toLocaleString()+' of '+rows.length.toLocaleString()+' cards'+(result.length>limit?' · '+(start+1).toLocaleString()+'–'+end.toLocaleString():'');
    $('letters').querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.letter===state.letter)));
    $('table-wrap').classList.toggle('compact',state.compact);
    $('table-wrap').hidden=!result.length;$('message').hidden=!!result.length;
    if(!result.length)$('message').textContent='No entries match these filters.';
    const fragment=document.createDocumentFragment();
    for(const r of result.slice(start,end)){
      const tr=document.createElement('tr'),head=document.createElement('td'),href=linkFor(r);
      if(href){const a=document.createElement('a');a.href=href;a.textContent=r.word;a.title='Open WID'+r.wid;head.append(a);}
      else{head.textContent=r.word;head.title='No deck assigned';}
      tr.append(head);
      for(const txt of [r.pos||'—',r.deck?String(r.deck).padStart(3,'0'):'—',String(r.wid)]){
        const td=document.createElement('td');td.className='meta';td.textContent=txt;tr.append(td);
      }
      fragment.append(tr);
    }
    $('rows').replaceChildren(fragment);
    $('pagination').hidden=totalPages<=1;$('prev').disabled=state.page===1;$('next').disabled=state.page===totalPages;
    $('page-label').textContent='Page '+state.page+' of '+totalPages;
    if(save)persist();
  }
  ids.forEach(id=>{
    if(id==='query'){
      $(id).addEventListener('input',()=>{state.query=$(id).value;state.page=1;clearTimeout(timer);timer=setTimeout(render,80);});
    }else $(id).addEventListener('change',()=>{
      state[id]=$(id).value;state.page=1;
      if(id==='source'){load();return;}
      if(id==='range'&&state.range!=='all'){state.sort='new';$('sort').value='new';}
      render();
    });
  });
  $('compact').addEventListener('change',()=>{state.compact=$('compact').checked;render();});
  $('reset').addEventListener('click',()=>{
    state={...defaults,source:state.source,compact:state.compact,limit:state.limit};
    ids.forEach(id=>$(id).value=state[id]);render();
  });
  function turnPage(delta){state.page+=delta;render();$('count').scrollIntoView({block:'start',behavior:'auto'});}
  $('prev').addEventListener('click',()=>turnPage(-1));$('next').addEventListener('click',()=>turnPage(1));
  $('reload').addEventListener('click',()=>load());
  load(initialBatch||'all',initialDeck||'all');
})(typeof window!=='undefined'?window:globalThis);
