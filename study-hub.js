(() => {
  const MASTER_URL = './flashcards/wlp/wlp-flashcard-master.tsv?v=20260909';
  const LOCAL_OVERRIDES_KEY = 'wlp:local-overrides:v1';
  const PROGRESS_PREFIX = 'fc:wordid:';
  const RECENT_KEY = 'wlp:stage7:recent-decks:v1';
  const STUDYQ_EVENT_KEY = 'wlp:studyq-events:v1';
  const STUDYQ_EVENT_LIMIT = 1200;
  const STUDYQ_SESSION_KEY = 'wlp:studyq-sessions:v1';
  const STUDYQ_SESSION_LIMIT = 80;
  const RECENT_SESSION_INITIAL_LIMIT = 10;
  const DECK_PICKER_MODE_KEY = 'wlp:studyq:deck-picker-mode:v1';
  const STUDYQ_SESSION_SIZE_DEFAULT_KEY = 'wlp:studyq:session-size-default:v1';
  const TEMP_STUDY_SET_KEY = 'wlp:temporary-study-set:v1';
  const STUDYQ_STANDARD_VERSION = '2.0.1';
  const FORCE_LEGACY_REVIEW_PARAM = 'wlpLegacyStudyHubReview';
  const forceLegacyReview = new URLSearchParams(location.search).get(FORCE_LEGACY_REVIEW_PARAM) === '1';
  const studyContextApi = window.WLPStudyContext || null;
  // G4-1 candidate-first Standard save seam. Source remains OFF until the
  // authenticated E7b Journal driver has been separately integrated/reviewed.
  // There is deliberately no URL switch or auto-activation.
  // Release approval is a reviewed BUILD decision, never a URL/query/localStorage
  // switch. Current candidate is NOT approved for normal Cloud sync or Study.
  const G4_LOCAL_STANDARD_RELEASE_APPROVED = window.WLPStage7G4ReleasePolicy?.gate('study') === true;
  let G4_STANDARD_JOURNAL_SOURCE_ENABLED = false;
  let g4E7aNewSessionPilot = false;
  let g4E7aLease = null;
  let g4E7aRoute = null;
  let g4E7aStartReceipt = null;
  let g4NativeDriver = null;
  let g4PairedTransport = null;
  let g4ForegroundSync = null;
  function g4ShowForegroundStatus(state) {
    const el=document.getElementById('wlp-g4-foreground-status');
    if(!el||!state?.enabled)return;
    el.hidden=false;
    if(state.lastError){
      el.textContent='G4 Cloud sync HOLD: '+state.lastError+
        ' · Durable local actions are retained. Do not clear Library or Journal.';
      el.style.color='#a41c26';
    }else if(state.active){
      el.textContent='G4 Cloud sync · Checking durable local actions…';
      el.style.color='';
    }else if(state.lastCloudAck){
      el.textContent='G4 Cloud ACK verified for action '+state.lastCloudAck+
        ' · Inbox cursor '+String(state.lastPairedSeq??'not yet confirmed');
      el.style.color='';
    }else {
      el.textContent='G4 Cloud sync · Foreground auto-sync active; unacknowledged actions remain saved locally.';
      el.style.color='';
    }
  }
  window.addEventListener('wlp-g4-sync-status',e=>g4ShowForegroundStatus(e.detail));
  let g4CloudMirrorSelected = false;
  let g4ReceivedResume = null;
  let g4RemoteSessionBound = false;
  const g4WriterConfigured = () => G4_STANDARD_JOURNAL_SOURCE_ENABLED && !!g4NativeDriver;
  const g4DriverValid = () => g4NativeDriver?.approved === true &&
    g4NativeDriver?.cloudWrite === false &&
    typeof g4NativeDriver.refreshStartProof === 'function' &&
    typeof g4NativeDriver.prepareStart === 'function' &&
    typeof g4NativeDriver.onContextCreated === 'function' &&
    typeof g4NativeDriver.supportsSource === 'function' &&
    typeof g4NativeDriver.resumeExisting === 'function' &&
    typeof g4NativeDriver.commit === 'function' &&
    typeof g4NativeDriver.stageDraft === 'function' &&
    typeof g4NativeDriver.clearCommittedDraft === 'function';
  let g4JournalSessionBound = false;
  let g4StartBusy = false;
  let g4SessionTerminalSaved = false;
  const g4MayReplaceSession=()=>window.WLPStage7G4ReleasePolicy?.canReplaceG4Session?.({
    owned:g4JournalSessionBound||g4RemoteSessionBound,
    terminalSaved:g4SessionTerminalSaved,held:g4Held,saving:g4Saving,draftDirty:g4DraftDirty
  })===true;
  let g4Saving = false;
  let g4Held = false;
  let g4DraftTimer = 0;
  let g4DraftDirty = false;
  let g4DraftFlight = Promise.resolve();
  function g4DraftCandidate() {
    if (!g4NativeActive() || !currentAttempt) return null;
    const item = sessionQueue[sessionIndex];
    if (!item) return null;
    snapshotResponse(item);
    return {contextId:currentStudyContextId,sessionId:currentSessionId,
      wordId:clean(item.wordId),eventId:clean(currentAttempt.eventId),
      responseText:clean(currentAttempt.responseText).slice(0,800),
      selfRating:clean(currentAttempt.selfRating),hintCount:Number(currentAttempt.hintCount)||0,
      targetShown:currentAttempt.targetShown===true};
  }
  function g4QueueDraftCheckpoint() {
    if (!g4NativeActive() || g4Held || g4Saving) return;
    g4DraftDirty = true;
    clearTimeout(g4DraftTimer);
    g4DraftTimer = setTimeout(() => { void g4FlushDraftCheckpoint().catch(() => {}); }, 500);
  }
  async function g4FlushDraftCheckpoint() {
    clearTimeout(g4DraftTimer);
    if (!g4NativeActive() || g4Held) throw Error('native draft unavailable');
    if (!g4DraftDirty) return g4DraftFlight;
    const candidate = g4DraftCandidate();
    if (!candidate) throw Error('draft Session/card missing');
    g4DraftDirty = false;
    // Serialise all writes within a tab; the IDB lease rejects a competing tab.
    g4DraftFlight = g4DraftFlight.then(() => g4NativeDriver.stageDraft(candidate));
    try {
      const result = await g4DraftFlight;
      if (result?.saved !== true) throw Error('draft durable read-back unavailable');
      if (!g4DraftDirty && !g4Saving) {
        const note = $('study-self-check-status');
        if (note) note.textContent = 'Draft saved on this device · Continue / End & save to commit.';
      }
      return result;
    } catch (error) {
      g4Hold('unsaved draft checkpoint: '+String(error?.message||error));
      throw error;
    }
  }
  const g4NativeActive = () => g4JournalSessionBound && !!currentSessionId &&
    !!currentStudyContextId && !viewingSavedSession;
  function g4Hold(reason) {
    g4Held = true;
    const note = document.getElementById('study-self-check-status');
    if (note) note.textContent = 'HOLD: Journal save not verified. Keep this tab open.';
    // A pre-start HOLD has no experience screen to display the normal message.
    // Make it visible on the actual Start panel instead of silently doing nothing.
    const startNote = document.getElementById('study-start-note');
    const startPanel = document.getElementById('study-start-panel');
    if (startNote && startPanel && !startPanel.hidden) {
      startNote.textContent = 'G4 Stage11 HOLD — ' + String(reason || 'start blocked') + '. Do not click Start again, refresh, or create a second Session; report this message.';
      startNote.style.color = '#a32622';
      startNote.setAttribute('role', 'alert');
    }
    // A Remote Continue HOLD must not poison an unrelated new-session Journal.
    if (!g4RemoteSessionBound) { try { g4NativeDriver?.reportHold?.(String(reason || 'save failed')); } catch (_) {} }
  }
  const standardHistoryApi = window.WLPCanonicalStandardHistoryRead || null;
  const $ = id => document.getElementById(id);
  const StudySpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const STUDYQ_UA = navigator.userAgent || '';
  const STUDYQ_IS_IOS = /iPad|iPhone|iPod/i.test(STUDYQ_UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const STUDYQ_IS_IOS_SAFARI = STUDYQ_IS_IOS && /Safari/i.test(STUDYQ_UA) && !/CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo|Brave/i.test(STUDYQ_UA);
  const STUDYQ_IS_IOS_CHROME = STUDYQ_IS_IOS && /CriOS/i.test(STUDYQ_UA);

  let rows = [];
  let rowByWordId = new Map();
  let maxDeck = 1;
  let sourceMode = 'review';
  let coverageMode = 'all';
  let temporaryStudySet = null;
  let reviewByWordId = new Map();
  const reviewSourceState = { defaultCanonical:true, forcedLegacy:forceLegacyReview, active:false, fallbackToLegacy:false, source:'uninitialized', failure:'', reviewRows:0 };
  let currentPool = [];
  let sessionQueue = [];
  let sessionIndex = 0;
  let lastSessionSpec = null;
  let sessionAttempts = [];
  let currentAttempt = null;
  let currentSessionId = '';
  let currentSessionStartedAt = '';
  let currentSessionPlannedCount = 0;
  let currentStudyContextId = '';
  let viewingSavedSession = false;
  let deckPickerTargetId = '';
  let deckPickerMode = 'wheel';
  let deckPickerMajorRange = null;
  let deckPickerMinorRange = null;
  let studyVoiceRecognition = null;
  let studyVoiceListening = false;
  let studyVoiceTimeout = 0;
  let studyVoiceMicPrimed = false;
  const historyRatingEditGrace = new Set();
  const historyRatingNotice = new Map();
  let recentSessionVisibleLimit = RECENT_SESSION_INITIAL_LIMIT;
  let recentSessionShowTargets = false;

  const clean = value => String(value ?? '').trim();
  const stripInvisible = value => String(value ?? '').replace(/[\u200B-\u200D\u2060\uFEFF]/g, '').replace(/\u00A0/g, ' ');
  const clampDeck = value => Math.max(1, Math.min(maxDeck, Math.round(Number(value) || 1)));

  function applyStudyHubReturnNavigation() {
    const back = document.querySelector('.study-hub-back-link');
    const raw = clean(new URLSearchParams(location.search).get('return'));
    if (!back || !raw) return;
    try {
      const url = new URL(raw, location.href);
      if (url.origin !== location.origin || !url.pathname.endsWith('/deck-browser.html')) return;
      const returnMode = clean(url.searchParams.get('mode'));
      const label = returnMode === 'review' ? 'Back to Study Review' : 'Back to Continue';
      back.href = `${url.pathname}${url.search}${url.hash}`;
      back.setAttribute('aria-label', label);
      back.setAttribute('title', label);
      const span = back.querySelector('span');
      if (span) span.textContent = label;
    } catch (_) {}
  }

  function readTemporaryStudySet() {
    try {
      const parsed = JSON.parse(sessionStorage.getItem(TEMP_STUDY_SET_KEY) || 'null');
      if (!parsed || !Array.isArray(parsed.items)) return null;
      const seen = new Set();
      const items = parsed.items.map(item => ({
        wordId: clean(item?.wordId),
        batch: clean(item?.batch),
        word: clean(item?.word)
      })).filter(item => item.wordId && !seen.has(item.wordId) && (seen.add(item.wordId), true));
      return items.length ? { ...parsed, items } : null;
    } catch { return null; }
  }

  function studySetSummaryLines(snapshot) {
    if (!snapshot) return [];
    const lines = [];
    const stages = Array.isArray(snapshot.criteria?.searchStages) ? snapshot.criteria.searchStages : [];
    stages.forEach((stage, index) => {
      const query = clean(stage?.query);
      if (!query) return;
      const scopeNames = { anywhere:'Anywhere', headword:'Headword', synonyms:'Synonyms', 'card-content':'Card Content', classification:'Classification' };
      const scope = scopeNames[stage?.scope] || 'Anywhere';
      lines.push(`Search ${index + 1}: ${query} · ${scope} · ${stage?.mode === 'any' ? 'ANY' : 'ALL'}`);
    });
    const axisNames = { entryTypes:'Entry Type', usageTags:'Usage', topicTags:'Topic', discoveryTags:'Discovery' };
    Object.entries(axisNames).forEach(([field, label]) => {
      const axis = snapshot.criteria?.axes?.[field] || {};
      const parts = [];
      if (Array.isArray(axis.include) && axis.include.length) parts.push(`+${axis.include.join(', +')}`);
      if (Array.isArray(axis.exclude) && axis.exclude.length) parts.push(`−${axis.exclude.join(', −')}`);
      if (parts.length) lines.push(`${label}: ${parts.join(' · ')}`);
    });
    if (lines.length <= 4) return lines;
    return [...lines.slice(0, 3), `+${lines.length - 3} more filters`];
  }

  function renderTemporaryStudySetSource() {
    const button = $('study-source-study-set');
    const copy = $('study-source-study-set-copy');
    const count = $('study-current-set-count');
    const summary = $('study-current-set-summary');
    const tabs = document.querySelector('.study-source-tabs');
    const available = Boolean(temporaryStudySet?.items?.length);
    if (button) button.hidden = !available;
    tabs?.classList.toggle('has-study-set', available);
    if (!available) return;
    const total = temporaryStudySet.items.length;
    if (copy) copy.textContent = `${total.toLocaleString()} ${total === 1 ? 'card' : 'cards'}`;
    if (count) count.textContent = `Current Study Set · ${total.toLocaleString()} ${total === 1 ? 'card' : 'cards'}`;
    if (summary) {
      summary.textContent = '';
      studySetSummaryLines(temporaryStudySet).forEach(line => {
        const item = document.createElement('span');
        item.textContent = line;
        summary.appendChild(item);
      });
    }
  }

  function refreshTemporaryStudySet() {
    const snapshot = readTemporaryStudySet();
    if (!snapshot) { temporaryStudySet = null; renderTemporaryStudySetSource(); return null; }
    const items = snapshot.items.filter(item => rowByWordId.has(item.wordId));
    temporaryStudySet = items.length ? { ...snapshot, items } : null;
    renderTemporaryStudySetSource();
    return temporaryStudySet;
  }


  /* v1.8.6.157 — Standard Practice writes the same Study Context V1 model
     used by card Study. Existing Study Q session/event storage remains authoritative. */
  function ensureTemporaryStudySetBuild() {
    if (!studyContextApi || !temporaryStudySet?.items?.length) return null;
    const build = studyContextApi.ensureBuild(temporaryStudySet);
    if (!build) return null;
    if (temporaryStudySet.buildId !== build.buildId) {
      temporaryStudySet = { ...temporaryStudySet, buildId: build.buildId };
      try { sessionStorage.setItem(TEMP_STUDY_SET_KEY, JSON.stringify(temporaryStudySet)); } catch (_) {}
    }
    return build;
  }

  function standardStudyContextSource(mode = sourceMode, queue = sessionQueue) {
    if (!studyContextApi) return null;
    const wordIds = studyContextApi.uniqueWordIds(queue.map(item => clean(item?.wordId)));
    if (!wordIds.length) return null;

    if (mode === 'study-set') {
      const build = ensureTemporaryStudySetBuild();
      if (!build) return null;
      return {
        sourceType: 'built-set',
        source: { label: sourceLabel(mode), buildId: build.buildId, wordIds }
      };
    }
    if (mode === 'review') {
      return { sourceType: 'review-set', source: { label: sourceLabel(mode), wordIds } };
    }
    if (mode === 'range') {
      let start = clampDeck(lastSessionSpec?.rangeStart ?? $('study-range-start')?.value);
      let end = clampDeck(lastSessionSpec?.rangeEnd ?? $('study-range-end')?.value);
      if (start > end) [start, end] = [end, start];
      return { sourceType: 'range', source: { label: sourceLabel(mode), rangeStart: start, rangeEnd: end, wordIds } };
    }
    const deck = clampDeck(lastSessionSpec?.deck ?? $('study-deck')?.value);
    return { sourceType: 'deck', source: { label: sourceLabel('deck'), deck, wordIds } };
  }

  async function startStandardStudyContext() {
    if (!studyContextApi || document.body.classList.contains('wlp-ai-study-mode') || !currentSessionId || !sessionQueue.length) {
      currentStudyContextId = '';
      return null;
    }
    const sourceInfo = standardStudyContextSource(lastSessionSpec?.mode || sourceMode, sessionQueue);
    if (!sourceInfo) return null;
    if (g4JournalSessionBound) {
      // Fail BEFORE creating a new Context if the durable enrollment cannot start.
      try {
        if (g4NativeDriver.prepareStart(currentSessionId, sourceInfo) !== true)
          throw Error('Journal start witness rejected');
      } catch (error) { g4Hold('start witness: ' + String(error?.message || error)); return null; }
    }
    const context = studyContextApi.createContext({
      sourceType: sourceInfo.sourceType,
      practiceMode: 'standard',
      status: 'active',
      source: sourceInfo.source,
      progress: { currentIndex: 0, completedCount: 0, totalCount: currentSessionPlannedCount || sessionQueue.length, completedWordIds: [] },
      sessionRef: { type: 'standard', sessionId: currentSessionId }
    });
    currentStudyContextId = context?.contextId || '';
    if (g4JournalSessionBound) {
      if (!context) { g4Hold('Context creation failed'); return null; }
      // Enrollment is durable BEFORE the first question is displayed. A
      // failed enrollment can never dispatch the Legacy Writer on this SID.
      try {
        const enrolled=await g4NativeDriver.onContextCreated(JSON.parse(JSON.stringify(context)));
        if(enrolled?.enrolled!==true||enrolled.contextId!==currentStudyContextId)
          throw Error('durable new-Session enrollment not acknowledged');
        if(g4E7aNewSessionPilot){
          const ownership=await window.WLPG4StandardOwnerReadOnly.inspectEnrolledStart({
            indexedDB:window.indexedDB,sessionId:currentSessionId,
            contextId:currentStudyContextId,identity:g4E7aLease.identityNow()});
          if(ownership?.writer!=='g4-enrolled-start')
            throw Error('E7a enrollment owner read-back: '+String(ownership?.reason||'HOLD'));
          const pending=g4E7aStartReceipt;
          if(!pending||pending.decision.sessionId!==currentSessionId||
             !window.WLPStage7E7aPairedWitness?.seal)
            throw Error('E7a selected-card proof was not preserved from Start');
          // Reverify the real Mirror and Cloud after enrollment, then seal a
          // separate immutable receipt in the EXISTING Journal meta store.
          // An incomplete receipt causes HOLD; never let legacy Writer save SID.
          const identity=await g4E7aLease.verifyIdentity();
          await window.WLPStage7E7aPairedWitness.seal({indexedDB:window.indexedDB,
            identity,decision:pending.decision,proof:pending.proof,
            context:JSON.parse(JSON.stringify(context)),
            inspectFresh:async wordIds=>{
              const freshRows=wordIds.map(w=>rowByWordId.get(String(w)));
              if(freshRows.some(x=>!x))throw Error('E7a selected card disappeared');
              return window.WLPStage7E7aSessionOwnerGate.inspectReadOnly({
                indexedDB:window.indexedDB,storage:localStorage,
                boundary:window.WLPG4LibraryBoundary,studyRows:freshRows,cryptoImpl:crypto});
            }});
          g4E7aStartReceipt=null;
        }
      } catch(error){g4Hold('enrollment: '+String(error?.message||error));return null;}
    }
    return context;
  }

  function updateStandardStudyContext(status = 'active', wordIds = null, plannedCount = currentSessionPlannedCount || sessionQueue.length) {
    // Compatibility projection is owned by the driver AFTER an atomic Journal commit.
    if (g4JournalSessionBound || g4RemoteSessionBound) return null;
    if (!studyContextApi || !currentStudyContextId) return null;
    const attempted = wordIds
      ? studyContextApi.uniqueWordIds(wordIds)
      : studyContextApi.uniqueWordIds(attemptedSessionSlices().queue.map(item => clean(item?.wordId)));
    const totalCount = Math.max(attempted.length, Number(plannedCount) || 0);
    const currentWordId = attempted[attempted.length - 1] || clean(sessionQueue[sessionIndex]?.wordId);
    const currentIndex = currentWordId
      ? Math.max(0, sessionQueue.findIndex(item => clean(item?.wordId) === currentWordId))
      : Math.max(0, sessionIndex);
    return studyContextApi.updateContext(currentStudyContextId, {
      status,
      lastMeaningfulAt: new Date().toISOString(),
      progress: {
        currentIndex,
        currentWordId,
        completedWordIds: status === 'completed' ? [] : attempted,
        completedCount: attempted.length,
        totalCount
      },
      sessionRef: { type: 'standard', sessionId: currentSessionId }
    });
  }


  function standardModeForContext(context) {
    return ({ deck: 'deck', range: 'range', 'built-set': 'study-set', 'review-set': 'review' })[context?.sourceType] || 'deck';
  }

  function restoreBuiltSetForContext(context) {
    if (!studyContextApi || context?.sourceType !== 'built-set') return true;
    const build = studyContextApi.getBuild(context.source?.buildId);
    if (!build) return false;
    const items = (build.wordIds || []).map(wordId => {
      const row = rowByWordId.get(clean(wordId));
      if (!row) return null;
      return { wordId: clean(row.WordID), batch: clean(row['Batch #']), word: clean(row.Word) };
    }).filter(Boolean);
    if (!items.length) return false;
    const snapshot = {
      version: 1,
      createdAt: clean(build.createdAt) || new Date().toISOString(),
      criteria: build.recipe || {},
      buildId: build.buildId,
      items
    };
    try { sessionStorage.setItem(TEMP_STUDY_SET_KEY, JSON.stringify(snapshot)); }
    catch { return false; }
    temporaryStudySet = snapshot;
    renderTemporaryStudySetSource();
    return true;
  }

  function inferStandardSpecFromContext(context, mode) {
    const source = context?.source || {};
    const total = Math.max(1, Number(context?.progress?.totalCount) || (source.wordIds || []).length || 1);
    return {
      mode,
      coverage: 'all',
      deck: clampDeck(source.deck || 1),
      rangeStart: clampDeck(source.rangeStart || source.deck || 1),
      rangeEnd: clampDeck(source.rangeEnd || source.deck || 1),
      size: total
    };
  }

  function applyStandardContextControls(context, spec, mode) {
    if (mode === 'deck' && context.source?.deck) $('study-deck').value = String(clampDeck(context.source.deck));
    if (mode === 'range') {
      $('study-range-start').value = String(clampDeck(context.source?.rangeStart || spec.rangeStart));
      $('study-range-end').value = String(clampDeck(context.source?.rangeEnd || spec.rangeEnd));
    }
    if (mode === 'study-set' && !restoreBuiltSetForContext(context)) return false;
    setCoverageMode(spec.coverage === 'situations' ? 'situations' : 'all');
    setSourceMode(mode);
    return true;
  }

  function generatedExperienceForWordId(wordId) {
    const row = rowByWordId.get(clean(wordId));
    if (!row) return null;
    const experiences = experiencesForRow(row);
    return experiences[0] || null;
  }

  async function openStandardContextFromContinue(contextId, { restart = false } = {}) {
    const requestedRemote = !!g4ReceivedResume?.isRemoteContext(contextId);
    if (requestedRemote && restart) {
      g4Hold('Received Session cannot be restarted through the Legacy Writer');
      return false;
    }
    if (!studyContextApi) return false;
    let remotePair = null;
    if (requestedRemote) {
      try { remotePair = g4ReceivedResume.open(contextId); }
      catch (error) { g4Hold(String(error.message || error)); return false; }
    }
    const context = remotePair?.context || studyContextApi.getContext(contextId);
    if (!context || context.practiceMode !== 'standard') return false;
    const sourceIds = studyContextApi.uniqueWordIds(context.source?.wordIds || []);
    if (!sourceIds.length) return false;

    // Reuse the durable G3-B Journal's own keys to check ownership before any
    // legacy Continue UI, Context update, or local Session projection can run.
    // The full G4 driver is still OFF; this seam only prevents re-claiming an
    // already Journal-owned Session through the legacy Writer.
    const ownerReader = window.WLPG4StandardOwnerReadOnly;
    let durableResumeWriter = requestedRemote ? 'received-g4' : 'legacy-canonical';
    if (!requestedRemote) {
      if (!ownerReader || typeof ownerReader.inspectResume !== 'function') {
        g4Hold('Session ownership reader unavailable; no Legacy fallback');
        return false;
      }
      const ownership = await ownerReader.inspectResume({indexedDB:window.indexedDB,
        sessionId:context.sessionRef?.sessionId, contextId});
      durableResumeWriter = ownership?.writer;
      if (durableResumeWriter !== 'legacy-canonical' && durableResumeWriter !== 'g4-journal') {
        g4Hold('Standard session ownership not proven ('+
          String(ownership?.reason || 'unavailable')+'); no fallback');
        return false;
      }
      if (durableResumeWriter === 'g4-journal') {
        if (!g4WriterConfigured() || restart) {
          g4Hold(restart ? 'Journal-owned Session cannot restart without separate verified enrollment' :
            'Journal-owned Session needs the exact verified G4 driver; no Legacy fallback');
          return false;
        }
      } else if (g4CloudMirrorSelected) {
        // A protected NEW G4 Mirror can never Resume under the E7a Legacy writer.
        g4Hold('Protected G4 Mirror has no durable G4 owner for this Session');
        return false;
      }
    }
    const sessions = readStudySessions();
    const savedRecord = remotePair?.session ||
      sessions.find(item => clean(item?.sessionId) === clean(context.sessionRef?.sessionId)) || null;
    const mode = standardModeForContext(context);
    const spec = savedRecord?.spec && typeof savedRecord.spec === 'object'
      ? { ...savedRecord.spec, mode }
      : inferStandardSpecFromContext(context, mode);
    // Preserve normal source-OFF behavior; the native path delays UI changes
    // until independent Journal & original-pair validation has completed.
    if (durableResumeWriter === 'legacy-canonical') {
      // Mixed existing-E7a sources: a previously created Legacy Session remains
      // with v400 even if newly started sessions can later use the G4 Journal.
      g4JournalSessionBound = false;
      lastSessionSpec = spec;
      if (!applyStandardContextControls(context, spec, mode)) return false;
    }

    const savedByWordId = new Map();
    (Array.isArray(savedRecord?.experiences) ? savedRecord.experiences : []).forEach(experience => {
      const wordId = clean(experience?.wordId);
      if (wordId && !savedByWordId.has(wordId)) savedByWordId.set(wordId, experience);
    });

    const nextQueue = [];
    const nextAttempts = [];
    sourceIds.forEach(wordId => {
      const snapshot = savedByWordId.get(wordId);
      const item = snapshot ? itemFromSavedExperience(snapshot) : generatedExperienceForWordId(wordId);
      if (!item) return;
      nextQueue.push(item);
      if (restart || !snapshot?.attempt) nextAttempts.push(null);
      else nextAttempts.push({ ...snapshot.attempt, _elapsedBaseMs: Number(snapshot.attempt?.elapsedMs) || 0, _visitStartedMs: Date.now() });
    });
    if (!nextQueue.length) return false;
    if (requestedRemote) {
      // Proven receiver/overlay owns this pair, never claim it with new-session Journal.
      if (nextQueue.length !== sourceIds.length || !savedRecord?.experiences?.length) {
        g4Hold('Remote Resume card witness not complete');return false;
      }
      g4RemoteSessionBound = true;
      g4JournalSessionBound = false;
      g4Held = false;
      lastSessionSpec = spec;
      if (!applyStandardContextControls(context,spec,mode)) {
        g4RemoteSessionBound=false;g4Hold('Received source unavailable');return false;
      }
    } else if (durableResumeWriter === 'g4-journal') {
      try {
        if(!g4DriverValid()||!savedRecord||!g4NativeDriver.supportsSource(context))
          throw Error('original native Session/source cannot be verified');
        if (nextQueue.length !== sourceIds.length || !savedRecord.experiences?.length)
          throw Error('missing source cards or durable experiences');
        const proof=await g4NativeDriver.refreshStartProof();
        if(proof?.ready!==true||g4NativeDriver.ready!==true)
          throw Error('authenticated Resume proof not fresh');
        const verified=await g4NativeDriver.resumeExisting({context,session:savedRecord});
        if(verified?.bound!==true||verified.contextId!==contextId||
           verified.sessionId!==savedRecord.sessionId)
          throw Error('Journal enrollment not restored');
        g4JournalSessionBound=true;g4Held=false;
        lastSessionSpec=spec;
        if (!applyStandardContextControls(context,spec,mode))
          throw Error('verified source could not be displayed');
      } catch(error) {
        g4Hold('Resume HOLD: '+String(error?.message||error));
        return false;
      }
    }

    sessionQueue = nextQueue;
    currentSessionPlannedCount = Math.max(nextQueue.length, Number(context.progress?.totalCount) || 0);
    viewingSavedSession = false;
    currentPool = nextQueue;

    if (restart) {
      sessionAttempts = Array(nextQueue.length).fill(null);
      sessionIndex = 0;
      currentAttempt = null;
      currentSessionId = makeEventId().replace(/^studyq-/, 'studyq-session-');
      currentSessionStartedAt = new Date().toISOString();
      currentStudyContextId = '';
      startStandardStudyContext();
      renderExperience();
      return true;
    }

    sessionAttempts = nextAttempts;
    const completedIds = new Set(studyContextApi.uniqueWordIds(
      context.progress?.completedWordIds?.length
        ? context.progress.completedWordIds
        : (savedRecord?.wordIds || [])
    ));
    let resumeIndex = nextQueue.findIndex(item => !completedIds.has(clean(item.wordId)));
    if (resumeIndex < 0) resumeIndex = Math.min(nextQueue.length - 1, Math.max(0, Number(context.progress?.currentIndex) || 0));
    sessionIndex = resumeIndex;
    currentAttempt = sessionAttempts[sessionIndex] || null;
    currentSessionId = clean(savedRecord?.sessionId || context.sessionRef?.sessionId) || makeEventId().replace(/^studyq-/, 'studyq-session-');
    currentSessionStartedAt = clean(savedRecord?.startedAt || context.createdAt) || new Date().toISOString();
    currentStudyContextId = context.contextId;
    // Never pre-project Resume to compatibility storage. The next candidate
    // Journal Commit owns that write after durable confirmation.
    if (!g4JournalSessionBound && !g4RemoteSessionBound)
      studyContextApi.updateContext(context.contextId, { status: 'active', lastMeaningfulAt: new Date().toISOString() });
    renderExperience();
    return true;
  }

  async function openRequestedContinueContext() {
    const params = new URLSearchParams(location.search);
    const resumeId = clean(params.get('resumecontext'));
    const restartId = clean(params.get('restartcontext'));
    if (resumeId) return openStandardContextFromContinue(resumeId, { restart: false });
    if (restartId) return openStandardContextFromContinue(restartId, { restart: true });
    return false;
  }

  function standardSessionSizeValue() {
    const select = $('study-session-size');
    const value = Math.max(1, Math.floor(Number(select?.value) || 10));
    return value;
  }

  function standardSessionSizeText(value) {
    const size = Math.max(1, Math.floor(Number(value) || 1));
    return `${size} ${size === 1 ? 'experience' : 'experiences'}`;
  }

  function savedStandardSessionSize() {
    try {
      const value = Math.max(0, Math.floor(Number(localStorage.getItem(STUDYQ_SESSION_SIZE_DEFAULT_KEY)) || 0));
      return value || 0;
    } catch { return 0; }
  }

  function syncStandardSessionSizePreferenceUI() {
    const remember = $('study-standard-remember-session-size');
    const label = $('study-standard-session-default-label');
    const status = $('study-standard-session-default-status');
    if (!remember || !label || !status) return;
    const size = standardSessionSizeValue();
    const saved = savedStandardSessionSize();
    remember.checked = saved === size;
    label.textContent = `Use current choice (${standardSessionSizeText(size)}) as my Standard Practice default`;
    status.textContent = saved
      ? `Saved Standard Practice default: ${standardSessionSizeText(saved)}`
      : 'No Standard Practice default saved yet.';
  }

  function applySavedStandardSessionSize() {
    const saved = savedStandardSessionSize();
    const select = $('study-session-size');
    if (saved && select) {
      const option = Array.from(select.options || []).find(item => Number(item.value) === saved);
      if (option) select.value = String(saved);
    }
    syncStandardSessionSizePreferenceUI();
  }

  function persistStandardSessionSizePreference() {
    const remember = $('study-standard-remember-session-size');
    if (!remember) return;
    const size = standardSessionSizeValue();
    const saved = savedStandardSessionSize();
    try {
      if (remember.checked) localStorage.setItem(STUDYQ_SESSION_SIZE_DEFAULT_KEY, String(size));
      else if (saved === size) localStorage.removeItem(STUDYQ_SESSION_SIZE_DEFAULT_KEY);
    } catch (_) {}
    syncStandardSessionSizePreferenceUI();
  }

  function parseTSV(text) {
    const table = [];
    let row = [], field = '', quoted = false;
    const source = String(text || '').replace(/^\uFEFF/, '');
    for (let i = 0; i < source.length; i++) {
      const ch = source[i], next = source[i + 1];
      if (ch === '"') {
        if (quoted && next === '"') { field += '"'; i++; }
        else quoted = !quoted;
        continue;
      }
      if (ch === '\t' && !quoted) { row.push(field); field = ''; continue; }
      if ((ch === '\n' || ch === '\r') && !quoted) {
        if (ch === '\r' && next === '\n') i++;
        row.push(field);
        if (row.some(value => clean(value))) table.push(row);
        row = []; field = '';
        continue;
      }
      field += ch;
    }
    row.push(field);
    if (row.some(value => clean(value))) table.push(row);
    if (!table.length) return [];
    const headers = table[0].map(clean);
    return table.slice(1).map(cols => Object.fromEntries(headers.map((header, index) => [header, clean(cols[index])] )));
  }

  function readOverrides() {
    try {
      const value = JSON.parse(localStorage.getItem(LOCAL_OVERRIDES_KEY) || '{}');
      return value && typeof value === 'object' ? value : {};
    } catch { return {}; }
  }

  function applyOverrides(masterRows) {
    const overrides = readOverrides();
    return masterRows.map(row => {
      const wordId = clean(row.WordID);
      const edit = overrides[wordId];
      return edit && typeof edit === 'object'
        ? { ...row, ...edit, WordID: row.WordID, 'Batch #': row['Batch #'] }
        : { ...row };
    });
  }

  function readLegacyReviewMap() {
    const out = new Map();
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(PROGRESS_PREFIX)) continue;
      try {
        const data = JSON.parse(localStorage.getItem(key) || '{}');
        const wordId = clean(data.wordId || key.slice(PROGRESS_PREFIX.length));
        const isReview = data.review === true || data.lastResult === 'review';
        if (!wordId || !isReview) continue;
        const level = ['high', 'medium', 'light'].includes(clean(data.reviewLevel).toLowerCase())
          ? clean(data.reviewLevel).toLowerCase() : '';
        out.set(wordId, { ...data, wordId, reviewLevel: level });
      } catch (error) {
        console.warn('Could not read Study Q legacy Review record', key, error);
      }
    }
    return out;
  }

  function reviewMapFromRecords(records) {
    const out = new Map();
    (Array.isArray(records) ? records : []).forEach(data => {
      const wordId = clean(data?.wordId);
      if (!wordId || data?.review !== true) return;
      const level = ['high', 'medium', 'light'].includes(clean(data?.reviewLevel).toLowerCase())
        ? clean(data.reviewLevel).toLowerCase() : '';
      out.set(wordId, { ...data, wordId, reviewLevel: level });
    });
    return out;
  }

  async function canonicalReviewProviderAfterDomReady() {
    let provider = window.WLPCanonicalStorageCompatibilityFacade;
    if (provider?.open) return provider;
    if (document.readyState === 'loading') {
      await new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, { once:true }));
    }
    provider = window.WLPCanonicalStorageCompatibilityFacade;
    return provider;
  }

  async function readReviewMap() {
    if (forceLegacyReview) {
      const legacy = readLegacyReviewMap();
      Object.assign(reviewSourceState, { active:false, fallbackToLegacy:false, source:'legacy-localStorage-forced', failure:'', reviewRows:legacy.size });
      return legacy;
    }
    try {
      const provider = await canonicalReviewProviderAfterDomReady();
      if (!provider?.open || provider.readOnly !== true) throw new Error('Read-only Canonical Storage Compatibility Facade is unavailable.');
      const facade = await provider.open();
      if (!facade?.readOnly || typeof facade.readReviewRecords !== 'function') throw new Error('Canonical Review reader is unavailable.');
      const canonical = reviewMapFromRecords(facade.readReviewRecords());
      Object.assign(reviewSourceState, { active:true, fallbackToLegacy:false, source:`canonical-facade-v${Number(facade.meta?.headVersion || 0) || '?'}`, failure:'', reviewRows:canonical.size });
      return canonical;
    } catch (error) {
      const legacy = readLegacyReviewMap();
      Object.assign(reviewSourceState, { active:false, fallbackToLegacy:true, source:'legacy-localStorage-fallback', failure:error?.message || String(error), reviewRows:legacy.size });
      console.warn('Study Hub Canonical Review source fell back to legacy localStorage:', error);
      return legacy;
    }
  }

  async function refreshReviewMapFromAuthority() {
    reviewByWordId = await readReviewMap();
    if (rows.length) updateEligibility();
    return reviewByWordId;
  }

  function metadataFor(wordId) {
    const api = window.WLPLearningHooks;
    if (!api || typeof api.getForMaster !== 'function') return null;
    const meta = api.getForMaster(wordId);
    return meta && typeof meta === 'object' ? meta : null;
  }

  function escapeRegex(value) {
    return String(value ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function normalizeTargetText(value) {
    return stripInvisible(clean(value)).normalize('NFKC').replace(/\s+/g, ' ');
  }

  function simpleWordForms(value, options = {}) {
    const word = normalizeTargetText(value);
    const out = new Set([word]);
    if (!/^[A-Za-z][A-Za-z'-]{2,}$/.test(word)) return Array.from(out);
    const lower = word.toLowerCase();
    const verb = options.verb === true;
    const noun = options.noun === true;
    if (noun && !/ing$/i.test(lower)) {
      if (/(?:s|x|z|ch|sh)$/i.test(word)) out.add(`${word}es`);
      else if (/[^aeiou]y$/i.test(word)) out.add(`${word.slice(0, -1)}ies`);
      else out.add(`${word}s`);
    }
    if (verb && !/(?:ing|ed)$/i.test(lower)) {
      if (/[^aeiou]y$/i.test(word)) {
        out.add(`${word.slice(0, -1)}ies`);
        out.add(`${word.slice(0, -1)}ied`);
        out.add(`${word}ing`);
      } else {
        if (/(?:s|x|z|ch|sh|o)$/i.test(word)) out.add(`${word}es`);
        else out.add(`${word}s`);
        if (lower.endsWith('e')) {
          out.add(`${word}d`);
          out.add(`${word.slice(0, -1)}ing`);
        } else {
          out.add(`${word}ed`);
          out.add(`${word}ing`);
          if (/[^aeiou][aeiou][^aeiouwxy]$/i.test(word) && word.length <= 5) {
            out.add(`${word}${word.slice(-1)}ed`);
            out.add(`${word}${word.slice(-1)}ing`);
          }
        }
      }
    }
    return Array.from(out);
  }

  function leakFamilyForms(value) {
    const word = normalizeTargetText(value);
    const out = new Set();
    if (!/^[A-Za-z][A-Za-z'-]{3,}$/.test(word)) return Array.from(out);
    const lower = word.toLowerCase();

    // Leak detection must be stricter than answer matching. A hint that prints
    // the obvious base form of a stored inflection/gerund effectively reveals
    // the target (e.g. target "tampering" -> hint "tamper with X"). Keep these
    // variants leak-only; they are NOT automatically accepted as answers.
    if (lower.endsWith('ing') && word.length > 5) {
      const stem = word.slice(0, -3);
      if (stem.length >= 3) {
        out.add(stem);
        // Handles forms such as making -> make / continuing -> continue.
        out.add(`${stem}e`);
        // Handles doubled final consonants such as running -> run.
        if (/([A-Za-z])\\1$/i.test(stem)) out.add(stem.slice(0, -1));
      }
    }
    if (lower.endsWith('ed') && word.length > 4) {
      const stem = word.slice(0, -2);
      if (stem.length >= 3) {
        out.add(stem);
        out.add(`${stem}e`);
        if (/([A-Za-z])\\1$/i.test(stem)) out.add(stem.slice(0, -1));
      }
    }
    if (lower.endsWith('ies') && word.length > 4) out.add(`${word.slice(0, -3)}y`);
    if (lower.endsWith('es') && word.length > 4) out.add(word.slice(0, -2));
    if (lower.endsWith('s') && !lower.endsWith('ss') && word.length > 4) out.add(word.slice(0, -1));

    return Array.from(out).filter(candidate => candidate.length >= 3 && normalizeAnswer(candidate) !== normalizeAnswer(word));
  }

  function thirdPersonForm(value) {
    const word = normalizeTargetText(value);
    if (!/^[A-Za-z][A-Za-z'-]{2,}$/.test(word)) return '';
    if (/[^aeiou]y$/i.test(word)) return `${word.slice(0, -1)}ies`;
    if (/(?:s|x|z|ch|sh|o)$/i.test(word)) return `${word}es`;
    return `${word}s`;
  }

  function targetProfile(input) {
    const row = input && typeof input === 'object' && !Array.isArray(input) && ('Word' in input || 'Part of Speech' in input) ? input : null;
    const raw = normalizeTargetText(row ? row.Word : input);
    const pos = clean(row?.['Part of Speech']);
    const profile = {
      raw,
      pos,
      kind: 'simple',
      label: '',
      parts: [],
      accepted: [],
      leakVariants: [],
      practiceTarget: raw,
      displayTarget: raw,
      patternDisplay: '',
      genericDefinitionSafe: true
    };
    if (!raw) return profile;

    let base = raw;
    const labelMatch = raw.match(/^(.+?)\s*:\s*(synonyms?(?:\s*(?:and|&|\/)\s*near[- ]synonyms?)?|near[- ]synonyms?|usage(?:\s+notes?)?|contrast(?:s)?|related expressions?)$/i);
    if (labelMatch) {
      base = normalizeTargetText(labelMatch[1]);
      profile.kind = 'labeled';
      profile.label = normalizeTargetText(labelMatch[2]);
    }

    let rawParts = [base];
    if (/\s+(?:vs\.?|versus)\s+/i.test(base)) {
      rawParts = base.split(/\s+(?:vs\.?|versus)\s+/i).map(normalizeTargetText).filter(Boolean);
      profile.kind = 'contrast';
      profile.genericDefinitionSafe = false;
    } else if (/\s+\/\s+/.test(base)) {
      rawParts = base.split(/\s+\/\s+/).map(normalizeTargetText).filter(Boolean);
      profile.kind = 'family';
    }

    const accepted = new Set();
    const leaks = new Set();
    const posParts = pos.split(/\s*\/\s*/).map(clean).filter(Boolean);
    const partProfiles = rawParts.map((part, partIndex) => {
      const cleanPart = normalizeTargetText(part.replace(/\s*\([^)]*\)\s*/g, ' '));
      const placeholderRe = /\b(?:do\s+something|doing\s+something|something|someone|somebody|somewhere|oneself|one['’]s|someone['’]s|somebody['’]s|sth\.?|sb\.?)\b/i;
      const placeholderMatch = cleanPart.match(placeholderRe);
      let fixedPrefix = '';
      let pattern = cleanPart;
      if (placeholderMatch) {
        fixedPrefix = normalizeTargetText(cleanPart.slice(0, placeholderMatch.index).replace(/[\s,;:/-]+$/g, ''));
        pattern = cleanPart
          .replace(/\bdo\s+something\b/ig, '+ verb')
          .replace(/\bdoing\s+something\b/ig, '+ -ing')
          .replace(/\b(?:something|someone|somebody|somewhere|oneself|one['’]s|someone['’]s|somebody['’]s|sth\.?|sb\.?)\b/ig, '…')
          .replace(/\s+/g, ' ')
          .trim();
        if (fixedPrefix.split(/\s+/).filter(Boolean).length >= 2) {
          accepted.add(fixedPrefix);
          leaks.add(fixedPrefix);
          const fixedTokens = fixedPrefix.split(/\s+/);
          const firstToken = fixedTokens[0];
          const rest = fixedTokens.slice(1).join(' ');
          const thirdPerson = thirdPersonForm(firstToken);
          if (thirdPerson && normalizeAnswer(thirdPerson) !== normalizeAnswer(firstToken)) {
            const phrase = `${thirdPerson}${rest ? ` ${rest}` : ''}`;
            accepted.add(phrase);
            leaks.add(phrase);
          }
        }
      }
      if (!placeholderMatch) {
        accepted.add(cleanPart);
        leaks.add(cleanPart);
      }
      if (/^[A-Za-z][A-Za-z'-]{2,}$/.test(cleanPart)) {
        const partPos = (profile.kind === 'family' && posParts.length === rawParts.length ? posParts[partIndex] : pos).toLowerCase();
        simpleWordForms(cleanPart, { verb: partPos.includes('verb'), noun: partPos.includes('noun') }).forEach(form => { accepted.add(form); leaks.add(form); });
        leakFamilyForms(cleanPart).forEach(form => leaks.add(form));
      }
      return { raw: part, clean: cleanPart, fixedPrefix, pattern, hasPlaceholder: Boolean(placeholderMatch), pos: profile.kind === 'family' && posParts.length === rawParts.length ? posParts[partIndex] : pos };
    });

    profile.parts = partProfiles;
    if (profile.kind === 'simple' && partProfiles[0]?.hasPlaceholder) profile.kind = 'construction';
    const first = partProfiles[0];
    profile.practiceTarget = first?.fixedPrefix || first?.clean || base;
    profile.patternDisplay = first?.pattern || profile.practiceTarget;
    profile.displayTarget = profile.kind === 'construction' ? profile.patternDisplay : profile.practiceTarget;
    if (profile.kind === 'family') {
      const firstSimple = partProfiles.find(part => !part.hasPlaceholder)?.clean;
      profile.practiceTarget = firstSimple || partProfiles[0]?.fixedPrefix || partProfiles[0]?.clean || base;
      profile.displayTarget = profile.practiceTarget;
    }
    if (profile.kind === 'contrast') {
      profile.practiceTarget = partProfiles[0]?.clean || base;
      profile.displayTarget = profile.practiceTarget;
    }
    if (profile.kind === 'labeled') {
      profile.practiceTarget = normalizeTargetText(base);
      profile.displayTarget = profile.practiceTarget;
      accepted.add(profile.practiceTarget);
      leaks.add(profile.practiceTarget);
      const posLower = pos.toLowerCase();
      simpleWordForms(profile.practiceTarget, { verb: posLower.includes('verb'), noun: posLower.includes('noun') }).forEach(form => { accepted.add(form); leaks.add(form); });
      leakFamilyForms(profile.practiceTarget).forEach(form => leaks.add(form));
    }
    // Always retain the raw headword as a display/accepted value, but do not
    // rely on it alone for leakage detection.
    accepted.add(raw);
    profile.accepted = Array.from(accepted).filter(Boolean).sort((a, b) => b.length - a.length);
    profile.leakVariants = Array.from(leaks).filter(value => value.length >= 2).sort((a, b) => b.length - a.length);
    return profile;
  }

  function targetVariants(target) {
    const profile = target && typeof target === 'object' && Array.isArray(target.leakVariants) ? target : targetProfile(target);
    return profile.leakVariants || [];
  }

  function targetAnswerVariants(item) {
    const profile = item?.targetProfile || targetProfile(item?.row || item?.answerTarget || '');
    const out = new Set(profile.accepted || []);
    if (item?.answerTarget) out.add(clean(item.answerTarget));
    if (Array.isArray(item?.acceptedAnswers)) item.acceptedAnswers.forEach(value => out.add(clean(value)));
    return Array.from(out).filter(Boolean).sort((a, b) => b.length - a.length);
  }

  function variantPattern(variant) {
    return variant
      .split(/\s+/)
      .filter(Boolean)
      .map(token => escapeRegex(token).replace(/['’]/g, "['’]").replace(/-/g, '[-‐‑‒–—]'))
      .join('\\s+');
  }

  function matchingTargetSurfaces(value, target) {
    const text = stripInvisible(clean(value)).normalize('NFKC');
    const profile = target && typeof target === 'object' && Array.isArray(target.leakVariants) ? target : targetProfile(target);
    const matches = [];
    targetVariants(profile).forEach(variant => {
      const pattern = variantPattern(variant);
      if (!pattern) return;
      const regex = new RegExp(`(^|[^A-Za-z0-9])(${pattern})(?=$|[^A-Za-z0-9])`, 'giu');
      let match;
      while ((match = regex.exec(text))) {
        matches.push({ variant, surface: match[2], index: match.index + match[1].length });
        if (!match[0].length) regex.lastIndex++;
      }
    });
    const seen = new Set();
    return matches.filter(match => {
      const key = `${normalizeAnswer(match.surface)}@${match.index}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).sort((a, b) => a.index - b.index || b.surface.length - a.surface.length);
  }

  function redactTarget(value, target) {
    let text = stripInvisible(clean(value)).normalize('NFKC');
    let changed = false;
    const profile = target && typeof target === 'object' && Array.isArray(target.leakVariants) ? target : targetProfile(target);
    if (!text || !profile.raw) return { text, changed };
    targetVariants(profile).forEach(variant => {
      const pattern = variantPattern(variant);
      if (!pattern) return;
      const regex = new RegExp(`(^|[^A-Za-z0-9])(${pattern})(?=$|[^A-Za-z0-9])`, 'giu');
      text = text.replace(regex, (match, prefix) => {
        changed = true;
        return `${prefix}_____`;
      });
    });
    return { text: text.replace(/\s{2,}/g, ' ').trim(), changed };
  }

  function hasTargetLeak(value, target) {
    return redactTarget(value, target).changed;
  }

  function substantialMultiwordLeak(value, target) {
    const textTokens = normalizeTargetText(value).toLowerCase().match(/[a-z0-9]+(?:['’-][a-z0-9]+)*/g) || [];
    const profile = target && typeof target === 'object' && Array.isArray(target.leakVariants) ? target : targetProfile(target);
    const targetText = clean(profile.practiceTarget || profile.raw);
    const targetTokens = normalizeTargetText(targetText).toLowerCase().match(/[a-z0-9]+(?:['’-][a-z0-9]+)*/g) || [];
    if (targetTokens.length < 3 || textTokens.length < 2) return false;

    // Articles/determiners/pronouns may legitimately vary inside the same
    // expression (e.g. target "continue down the path" vs stored note
    // "continue down this path"). Ignore those light tokens and detect a
    // near-verbatim ordered skeleton instead. This is leak detection only.
    const light = new Set(['a','an','the','this','that','these','those','my','your','his','her','its','our','their','one','ones','someone','somebody','something']);
    const skeleton = targetTokens.filter(token => !light.has(token));
    if (skeleton.length < 2) return false;

    let cursor = -1;
    let first = -1;
    let last = -1;
    for (const token of skeleton) {
      let found = -1;
      for (let i = cursor + 1; i < textTokens.length; i++) {
        if (textTokens[i] === token) { found = i; break; }
      }
      if (found < 0) return false;
      if (first < 0) first = found;
      last = found;
      cursor = found;
    }
    // Keep the match local: the target's lexical skeleton must occur within a
    // compact phrase, not merely as unrelated words scattered through a note.
    return last - first <= skeleton.length + 2;
  }

  function hasAnyHintLeak(value, item) {
    return hintLeakProfiles(item).some(profile =>
      hasTargetLeak(value, profile) || substantialMultiwordLeak(value, profile)
    );
  }

  function safePrompt(value, target) {
    const redacted = redactTarget(value, target);
    if (!meaningfulPrompt(redacted.text)) return { text: '', changed: redacted.changed };
    if (hasTargetLeak(redacted.text, target)) return { text: '', changed: true };
    return redacted;
  }

  function definitionCue(value, target) {
    const profile = target && typeof target === 'object' && Array.isArray(target.leakVariants) ? target : targetProfile(target);
    if (!profile.genericDefinitionSafe) return '';
    const redacted = safePrompt(value, profile);
    let prompt = redacted.text;
    if (!prompt || !redacted.changed) return prompt;

    let match = prompt.match(/^(Depending on context,\s*)?(?:an?\s+|the\s+)?_+\s+(?:may|can)\s+be\s+(.+)$/i);
    if (match) {
      const lead = match[1] ? 'Depending on context, ' : '';
      prompt = `${lead}possible senses include ${match[2]}`;
      return prompt.charAt(0).toUpperCase() + prompt.slice(1);
    }

    match = prompt.match(/^(?:an?\s+|the\s+)?_+\s+(?:means?|refers? to|is|are)\s+(.+)$/i);
    if (match && meaningfulPrompt(match[1])) {
      const rest = match[1].trim();
      return rest.charAt(0).toUpperCase() + rest.slice(1);
    }
    return prompt;
  }

  function meaningfulPrompt(value) {
    const text = clean(value).replace(/_+/g, '').replace(/[\s.,;:!?"'`()\[\]{}<>/\\|~@#$%^&*+=—–-]+/g, '');
    return text.length >= 8;
  }

  function sanitizeSituationPrompt(value, target) {
    let text = clean(value);
    if (!text) return '';

    // If a stored Situation ends with an explicit example that contains the
    // target (e.g. "The ending felt overwrought."), drop that example first.
    // This keeps Situation → Expression an open retrieval prompt instead of
    // turning it into an accidental cloze whenever possible.
    const exampleMarker = /\b(?:e\.?\s*g\.?|for example|for instance|example)\s*[:.,-]?\s*/ig;
    const matches = Array.from(text.matchAll(exampleMarker));
    for (const match of matches) {
      const trailing = text.slice(match.index);
      if (redactTarget(trailing, target).changed) {
        const before = text.slice(0, match.index).replace(/[\s,:;–—-]+$/g, '').trim();
        if (meaningfulPrompt(before)) {
          text = before;
          break;
        }
      }
    }

    return safePrompt(text, target).text;
  }

  function splitExamples(value) {
    return clean(value)
      .split(/\s+\/\s+|<br\s*\/?\s*>|\r?\n+/i)
      .map(clean)
      .filter(Boolean)
      .slice(0, 4);
  }

  function noteExcerpt(value) {
    const text = clean(value).replace(/\s+/g, ' ');
    if (text.length <= 360) return text;
    const slice = text.slice(0, 360);
    const boundary = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('; '), slice.lastIndexOf(', '));
    return `${slice.slice(0, boundary >= 160 ? boundary + 1 : 357).trim()}…`;
  }

  function cueKey(value) {
    return normalizeAnswer(clean(value).replace(/_+/g, ' '));
  }

  function cuesOverlap(left, right) {
    const a = cueKey(left);
    const b = cueKey(right);
    if (!a || !b) return false;
    return a === b || (a.length >= 18 && b.includes(a)) || (b.length >= 18 && a.includes(b));
  }

  function practiceFrameFor(item) {
    const profile = item.targetProfile || targetProfile(item.row || '');
    const cues = [];
    const add = (label, text) => {
      const value = clean(text);
      if (!meaningfulPrompt(value) || cues.some(cue => cuesOverlap(cue.text, value)) || cuesOverlap(item.promptText, value)) return;
      cues.push({ label, text: value });
    };

    const need = safePrompt(item.communicativeNeed, profile).text;
    if (meaningfulPrompt(need)) add('Situation focus', need);

    const sense = safePrompt(item.meta?.senseHook, profile).text;
    if (meaningfulPrompt(sense)) add('Sense / nuance', sense);

    if (cues.length < 2) {
      const condition = usageConditionCue(item.row?.['Note(s)'], profile);
      if (meaningfulPrompt(condition)) add('Usage condition', condition);
    }

    if (cues.length < 2) {
      const definition = definitionCue(item.row?.Definition, profile);
      if (meaningfulPrompt(definition)) add('Sense / nuance', definition);
    }
    return cues.slice(0, 2);
  }

  function splitRelatedExpressions(value) {
    const text = clean(value);
    if (!text) return [];
    const out = [];
    let current = '';
    let depth = 0;
    const push = () => {
      const value = clean(current).replace(/\s*\([^)]*\)\s*$/g, '').trim();
      if (value) out.push(value);
      current = '';
    };
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (char === '(') depth++;
      if (char === ')' && depth > 0) depth--;
      const spacedSlash = char === '/' && /\s/.test(text[i - 1] || '') && /\s/.test(text[i + 1] || '');
      if (depth === 0 && (char === ',' || char === ';' || spacedSlash)) {
        push();
        continue;
      }
      current += char;
    }
    push();
    return out;
  }

  function relatedExpressionsFor(item) {
    const profile = item.targetProfile || targetProfile(item.row || '');
    const targetKeys = new Set(targetAnswerVariants(item).map(normalizeAnswer));
    const seen = new Set();
    return splitRelatedExpressions(item.row?.['Synonym(s)'])
      .filter(value => {
        const key = normalizeAnswer(value);
        if (!key || key.length < 2 || targetKeys.has(key) || seen.has(key) || hasTargetLeak(value, profile)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 8);
  }

  function usageConditionCue(value, target) {
    const text = noteExcerpt(value);
    if (!text) return '';
    const parts = text.split(/(?<=[.!?])\s+|\s*;\s*/).map(clean).filter(Boolean);
    const condition = parts.find(part => /\b(?:formal|informal|literary|spoken|written|slang|derogatory|disapproving|approving|polite|impolite|technical|academic|legal|business|register|tone)\b/i.test(part));
    return safePrompt(condition || '', target).text;
  }

  function usageNoteCue(value, target) {
    const text = noteExcerpt(value);
    if (!text) return '';
    const parts = text.split(/(?<=[.!?])\s+|\s*;\s*/).map(clean).filter(Boolean);
    const useful = parts.find(part => {
      if (!/\b(?:collocat|pattern|frame|construction|preposition|followed by|commonly|often|typically|usually|used with|used for|register)\b/i.test(part)) return false;
      // Skip labels that technically mention a pattern but teach almost nothing.
      if (/^(?:very\s+)?(?:productive|common|useful|frequent)\s+(?:pattern|construction|collocation)\.?$/i.test(part)) return false;
      return clean(part).replace(/[^A-Za-z0-9]+/g, '').length >= 18;
    });
    return safePrompt(useful || '', target).text;
  }

  function nearMeaningHintFor(item) {
    const profile = item.targetProfile || targetProfile(item.row || '');
    const pos = normalizeAnswer(item.row?.['Part of Speech']);
    const entryType = normalizeAnswer(item.meta?.entryType);
    const practice = clean(item.answerTarget || profile.practiceTarget || profile.raw);
    const multiword = practice.split(/\s+/).filter(Boolean).length > 1;

    // For plain noun-identification items, a synonym clue often just restates
    // the definition and collapses the task into label recall. Keep Phase 2
    // conservative there; expressions, verbs, adjectives, etc. get the bridge.
    if (!multiword && /^n(?:oun)?$/.test(pos) && !entryType) return '';

    const upfront = practiceFrameFor(item).map(cue => cue.text);
    const prompt = clean(item.promptText);
    const candidates = [];
    const addCandidate = value => {
      const text = clean(value);
      if (!text || hasTargetLeak(text, profile)) return;
      if (candidates.some(existing => normalizeAnswer(existing) === normalizeAnswer(text))) return;
      if (upfront.some(cue => cuesOverlap(cue, text)) || cuesOverlap(prompt, text)) return;
      candidates.push(text);
    };

    relevantAlternatives(item).forEach(alt => addCandidate(alt?.expression));
    relatedExpressionsFor(item).forEach(addCandidate);

    if (!candidates.length) return '';
    return `Nearby expressions: ${candidates.slice(0, 2).join(' / ')}.`;
  }

  function whyItFitsFor(item) {
    const profile = item.targetProfile || targetProfile(item.row || '');
    const need = safePrompt(item.communicativeNeed, profile).text;
    const sense = safePrompt(item.meta?.senseHook, profile).text;
    const definition = definitionCue(item.row?.Definition, profile);
    if (meaningfulPrompt(need) && meaningfulPrompt(sense)) return `This target serves the communicative need here: ${need} Its core sense in this card is: ${sense}`;
    if (meaningfulPrompt(sense)) return `Here the target is being practiced in this sense: ${sense}`;
    if (meaningfulPrompt(need)) return `This target fits the communicative need in this situation: ${need}`;
    if (meaningfulPrompt(definition)) return `Here the target is being used in the sense of: ${definition}`;
    return '';
  }

  function typicalUsageFor(item) {
    const profile = item.targetProfile || targetProfile(item.row || '');
    if (profile.kind === 'construction' && clean(profile.patternDisplay)) {
      return { label: 'Typical pattern', text: clean(profile.patternDisplay) };
    }

    const note = clean(item.row?.['Note(s)']);
    const labeled = note.match(/(?:KEY\s+(?:FRAME|COLLOCATION|PATTERN)|COMMON\s+(?:FRAME|COLLOCATION|PATTERN)|(?:FRAME|COLLOCATION|PATTERN))\s*:\s*([^.!?]+[.!?]?)/i);
    if (labeled && clean(labeled[1])) return { label: 'Typical pattern', text: clean(labeled[1]) };

    const example = splitExamples(item.row?.['Example Sentence']).find(value => hasTargetLeak(value, profile)) || splitExamples(item.row?.['Example Sentence'])[0];
    if (clean(example)) return { label: 'Usage example', text: clean(example) };
    return { label: '', text: '' };
  }

  function baseExperience(row, meta, review) {
    const wordId = clean(row.WordID);
    const profile = targetProfile(row);
    return {
      wordId,
      row,
      meta: meta || {},
      targetProfile: profile,
      answerTarget: profile.displayTarget || profile.practiceTarget || clean(row.Word),
      acceptedAnswers: profile.accepted || [],
      alternatives: Array.isArray(meta?.alternativeExpressions) ? meta.alternativeExpressions : [],
      review: review || null
    };
  }

  function situationExperiences(row, meta, review) {
    const profile = targetProfile(row);
    const base = baseExperience(row, meta, review);
    const situations = Array.isArray(meta?.situations) ? meta.situations.filter(item => clean(item?.anchor)) : [];
    const out = [];
    situations.forEach(situation => {
      const anchor = sanitizeSituationPrompt(situation?.anchor, profile);
      if (!meaningfulPrompt(anchor)) return;
      const title = safePrompt(situation?.title, profile).text;
      const need = safePrompt(situation?.communicativeNeed, profile).text;
      out.push({
        ...base,
        kind: 'situation',
        situation,
        promptLabel: 'Situation',
        promptTitle: meaningfulPrompt(title) ? title : '',
        promptText: anchor,
        question: 'What might you naturally say?',
        responseHelp: 'More than one answer can be natural. The goal is to connect this situation to the WLP target; Standard Practice does not automatically judge every alternative.',
        communicativeNeed: meaningfulPrompt(need) ? need : ''
      });
    });
    return out;
  }

  function exampleExperiences(row, meta, review) {
    const profile = targetProfile(row);
    const base = baseExperience(row, meta, review);
    return splitExamples(row['Example Sentence']).map(example => {
      const matches = matchingTargetSurfaces(example, profile);
      // Contrast cards are useful only when this example points to one side
      // clearly. If both prestige and prestigious are present, for example,
      // skip that example instead of creating an ambiguous cloze.
      const distinct = Array.from(new Set(matches.map(match => normalizeAnswer(match.surface)).filter(Boolean)));
      if (profile.kind === 'contrast' && distinct.length !== 1) return null;
      const redacted = safePrompt(example, profile);
      if (!redacted.changed || !meaningfulPrompt(redacted.text)) return null;
      const surface = matches[0]?.surface || profile.practiceTarget || clean(row.Word);
      return {
        ...base,
        kind: 'example',
        situation: null,
        answerTarget: clean(surface),
        acceptedAnswers: profile.kind === 'contrast' ? [clean(surface)] : profile.accepted,
        promptLabel: 'Example context',
        promptTitle: '',
        promptText: redacted.text,
        question: 'What expression fits naturally here?',
        responseHelp: 'More than one answer may work. Use the context and sense first; Reveal shows the WLP target for this card.',
        communicativeNeed: ''
      };
    }).filter(Boolean);
  }

  function definitionExperience(row, meta, review) {
    const profile = targetProfile(row);
    if (!profile.genericDefinitionSafe) return null;
    const prompt = definitionCue(row.Definition, profile);
    if (!meaningfulPrompt(prompt)) return null;
    return {
      ...baseExperience(row, meta, review),
      kind: 'definition',
      situation: null,
      promptLabel: 'Meaning cue',
      promptTitle: '',
      promptText: prompt,
      question: 'What word or expression matches this meaning?',
      responseHelp: 'Other expressions may fit too. Focus on the sense first; Reveal shows the WLP target for this card.',
      communicativeNeed: ''
    };
  }

  function noteExperience(row, meta, review) {
    const profile = targetProfile(row);
    if (profile.kind === 'contrast') return null;
    const prompt = safePrompt(noteExcerpt(row['Note(s)']), profile).text;
    if (!meaningfulPrompt(prompt)) return null;
    return {
      ...baseExperience(row, meta, review),
      kind: 'note',
      situation: null,
      promptLabel: 'Usage clue',
      promptTitle: '',
      promptText: prompt,
      question: 'What expression is this usage note pointing to?',
      responseHelp: 'Use the clue to reconstruct the intended sense. Reveal shows the WLP target for this card.',
      communicativeNeed: ''
    };
  }

  function experiencesForRow(row) {
    const wordId = clean(row.WordID);
    const meta = metadataFor(wordId) || {};
    const review = reviewByWordId.get(wordId) || null;
    const situations = situationExperiences(row, meta, review);
    if (coverageMode === 'situations') return situations;
    if (situations.length) return situations;
    const examples = exampleExperiences(row, meta, review);
    if (examples.length) return examples;
    const definition = definitionExperience(row, meta, review);
    if (definition) return [definition];
    const note = noteExperience(row, meta, review);
    return note ? [note] : [];
  }

  function experiencePoolFor(mode = sourceMode) {
    let selectedRows = rows;
    if (mode === 'review') selectedRows = rows.filter(row => reviewByWordId.has(clean(row.WordID)));
    if (mode === 'deck') {
      const deck = clampDeck($('study-deck').value);
      selectedRows = rows.filter(row => Number(row['Batch #']) === deck);
    }
    if (mode === 'range') {
      let start = clampDeck($('study-range-start').value);
      let end = clampDeck($('study-range-end').value);
      if (start > end) [start, end] = [end, start];
      selectedRows = rows.filter(row => {
        const deck = Number(row['Batch #']);
        return deck >= start && deck <= end;
      });
    }
    if (mode === 'study-set') {
      selectedRows = (temporaryStudySet?.items || []).map(item => rowByWordId.get(item.wordId)).filter(Boolean);
    }

    const pool = [];
    selectedRows.forEach(row => pool.push(...experiencesForRow(row)));
    return pool;
  }

  function sourceLabel(mode = sourceMode) {
    if (mode === 'review') return 'Review';
    if (mode === 'deck') return `WLP${String(clampDeck($('study-deck').value)).padStart(3, '0')}`;
    if (mode === 'study-set') {
      const total = temporaryStudySet?.items?.length || 0;
      return total ? `Study Set · ${total.toLocaleString()} ${total === 1 ? 'card' : 'cards'}` : 'Study Set';
    }
    let start = clampDeck($('study-range-start').value), end = clampDeck($('study-range-end').value);
    if (start > end) [start, end] = [end, start];
    return `WLP${String(start).padStart(3, '0')}–${String(end).padStart(3, '0')}`;
  }

  function readRecentDecks() {
    try {
      const value = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
      return Array.isArray(value) ? value.map(Number).filter(deck => Number.isFinite(deck) && deck >= 1 && deck <= maxDeck) : [];
    } catch { return []; }
  }

  function readDeckPickerMode() {
    const saved = clean(localStorage.getItem(DECK_PICKER_MODE_KEY));
    return saved === 'browse' ? 'browse' : 'wheel';
  }

  function pickerMinimumDeck() {
    if (deckPickerTargetId !== 'study-range-end') return 1;
    return clampDeck($('study-range-start')?.value || 1);
  }

  function availableDeckNumbers(minimum = 1) {
    return Array.from(new Set(rows.map(row => Number(row['Batch #']) || 0).filter(deck => deck >= minimum))).sort((a, b) => a - b);
  }

  function populateDeckPickerOptions(selectedDeck = 1) {
    const select = $('study-deck-picker-select');
    if (!select) return;
    const minimum = pickerMinimumDeck();
    const decks = availableDeckNumbers(minimum);
    select.replaceChildren(...decks.map(deck => {
      const option = document.createElement('option');
      option.value = String(deck);
      option.textContent = `WLP${padDeck(deck)}`;
      return option;
    }));
    const safeSelected = Math.max(minimum, clampDeck(selectedDeck));
    if (decks.includes(safeSelected)) select.value = String(safeSelected);
    else if (decks.length) select.value = String(decks[0]);
  }

  function selectedPickerDeck() {
    const select = $('study-deck-picker-select');
    return clampDeck(select?.value || pickerMinimumDeck());
  }

  function updateDeckPickerPreview() {
    const deck = selectedPickerDeck();
    const minimum = pickerMinimumDeck();
    const preview = $('study-deck-picker-preview');
    if (preview) {
      preview.textContent = deckPickerTargetId === 'study-range-end' && minimum > 1
        ? `Range end · WLP${padDeck(deck)} (from WLP${padDeck(minimum)})`
        : `Selected · WLP${padDeck(deck)}`;
    }
    $('study-deck-picker-recent-list')?.querySelectorAll('button').forEach(button => {
      button.classList.toggle('is-selected', Number(button.dataset.deck) === deck);
    });
    renderDeckPickerBrowseSelection();
  }

  function renderDeckPickerRecent(selectedDeck) {
    const wrap = $('study-deck-picker-recent');
    const list = $('study-deck-picker-recent-list');
    if (!wrap || !list) return;
    const minimum = pickerMinimumDeck();
    const recent = readRecentDecks().filter(deck => deck >= minimum).slice(0, 8);
    list.replaceChildren();
    wrap.hidden = !recent.length;
    recent.forEach(deck => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.deck = String(deck);
      button.textContent = `WLP${padDeck(deck)}`;
      button.classList.toggle('is-selected', deck === selectedDeck);
      button.addEventListener('click', () => {
        $('study-deck-picker-select').value = String(deck);
        updateDeckPickerPreview();
      });
      list.append(button);
    });
  }

  function setDeckPickerMode(mode, { remember = true } = {}) {
    deckPickerMode = mode === 'browse' ? 'browse' : 'wheel';
    document.querySelectorAll('[data-deck-picker-mode]').forEach(button => {
      const selected = button.dataset.deckPickerMode === deckPickerMode;
      button.classList.toggle('is-active', selected);
      button.setAttribute('aria-pressed', selected ? 'true' : 'false');
    });
    $('study-deck-picker-wheel').hidden = deckPickerMode !== 'wheel';
    $('study-deck-picker-browse').hidden = deckPickerMode !== 'browse';
    if (remember) {
      try { localStorage.setItem(DECK_PICKER_MODE_KEY, deckPickerMode); } catch (_) {}
    }
    if (deckPickerMode === 'browse') renderDeckPickerBrowse();
  }

  function pickerMajorFor(deck) {
    const start = Math.floor((Math.max(1, deck) - 1) / 50) * 50 + 1;
    return { start, end: Math.min(start + 49, maxDeck) };
  }

  function pickerMinorFor(deck, major) {
    const start = Math.floor((Math.max(major.start, deck) - major.start) / 10) * 10 + major.start;
    return { start, end: Math.min(start + 9, major.end) };
  }

  function resetDeckPickerBrowse(selectedDeck, focusNearSelected = false) {
    deckPickerMajorRange = null;
    deckPickerMinorRange = null;
    if (focusNearSelected) {
      deckPickerMajorRange = pickerMajorFor(selectedDeck);
      deckPickerMinorRange = pickerMinorFor(selectedDeck, deckPickerMajorRange);
    }
    renderDeckPickerBrowse();
  }

  function deckPickerRangeButton(start, end, level) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'study-deck-picker-range-card';
    button.innerHTML = `<strong>WLP${padDeck(start)}–${padDeck(end)}</strong><span>${level === 'major' ? '50-deck range' : '10-deck group'}</span>`;
    button.addEventListener('click', () => {
      if (level === 'major') {
        deckPickerMajorRange = { start, end };
        deckPickerMinorRange = null;
      } else {
        deckPickerMinorRange = { start, end };
      }
      renderDeckPickerBrowse();
    });
    return button;
  }

  function renderDeckPickerBreadcrumbs() {
    const crumbs = $('study-deck-picker-breadcrumbs');
    if (!crumbs) return;
    crumbs.replaceChildren();
    if (!deckPickerMajorRange) {
      crumbs.hidden = true;
      return;
    }
    crumbs.hidden = false;
    const all = document.createElement('button');
    all.type = 'button';
    all.textContent = 'All ranges';
    all.addEventListener('click', () => {
      deckPickerMajorRange = null;
      deckPickerMinorRange = null;
      renderDeckPickerBrowse();
    });
    crumbs.append(all);
    const sep = document.createElement('span');
    sep.textContent = '›';
    crumbs.append(sep);
    const major = document.createElement('button');
    major.type = 'button';
    major.textContent = `${padDeck(deckPickerMajorRange.start)}–${padDeck(deckPickerMajorRange.end)}`;
    major.addEventListener('click', () => { deckPickerMinorRange = null; renderDeckPickerBrowse(); });
    crumbs.append(major);
    if (deckPickerMinorRange) {
      const sep2 = document.createElement('span');
      sep2.textContent = '›';
      crumbs.append(sep2);
      const minor = document.createElement('span');
      minor.textContent = `${padDeck(deckPickerMinorRange.start)}–${padDeck(deckPickerMinorRange.end)}`;
      crumbs.append(minor);
    }
  }

  function renderDeckPickerBrowseSelection() {
    const selected = selectedPickerDeck();
    $('study-deck-picker-grid')?.querySelectorAll('[data-picker-deck]').forEach(button => {
      button.classList.toggle('is-selected', Number(button.dataset.pickerDeck) === selected);
    });
  }

  function renderDeckPickerBrowse() {
    const grid = $('study-deck-picker-grid');
    const meta = $('study-deck-picker-browse-meta');
    const back = $('study-deck-picker-browse-back');
    if (!grid || !meta || !back) return;
    const minimum = pickerMinimumDeck();
    grid.replaceChildren();
    renderDeckPickerBreadcrumbs();

    if (!deckPickerMajorRange) {
      meta.textContent = minimum > 1 ? `Choose a 50-deck range · WLP${padDeck(minimum)} or later` : 'Choose a 50-deck range';
      back.hidden = true;
      const firstMajorStart = Math.floor((minimum - 1) / 50) * 50 + 1;
      for (let start = firstMajorStart; start <= maxDeck; start += 50) {
        const end = Math.min(start + 49, maxDeck);
        if (end < minimum) continue;
        grid.append(deckPickerRangeButton(start, end, 'major'));
      }
      return;
    }

    back.hidden = false;
    if (!deckPickerMinorRange) {
      meta.textContent = `Choose a 10-deck group inside WLP${padDeck(deckPickerMajorRange.start)}–${padDeck(deckPickerMajorRange.end)}`;
      for (let start = deckPickerMajorRange.start; start <= deckPickerMajorRange.end; start += 10) {
        const end = Math.min(start + 9, deckPickerMajorRange.end);
        if (end < minimum) continue;
        grid.append(deckPickerRangeButton(start, end, 'minor'));
      }
      return;
    }

    meta.textContent = `Choose a deck · WLP${padDeck(deckPickerMinorRange.start)}–${padDeck(deckPickerMinorRange.end)}`;
    availableDeckNumbers(minimum)
      .filter(deck => deck >= deckPickerMinorRange.start && deck <= deckPickerMinorRange.end)
      .forEach(deck => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'study-deck-picker-deck-button';
        button.dataset.pickerDeck = String(deck);
        button.textContent = `WLP${padDeck(deck)}`;
        button.classList.toggle('is-selected', deck === selectedPickerDeck());
        button.addEventListener('click', () => {
          $('study-deck-picker-select').value = String(deck);
          updateDeckPickerPreview();
        });
        grid.append(button);
      });
  }

  function openDeckPicker(targetId) {
    const target = $(targetId);
    if (!target || !$('study-deck-picker-modal')) return;
    deckPickerTargetId = targetId;
    const minimum = pickerMinimumDeck();
    let selected = Math.max(minimum, clampDeck(target.value));
    if (targetId === 'study-range-end') selected = Math.max(selected, clampDeck($('study-range-start').value));
    const labels = {
      'study-deck': 'Choose a deck',
      'study-range-start': 'Choose range start',
      'study-range-end': 'Choose range end'
    };
    $('study-deck-picker-title').textContent = labels[targetId] || 'Choose deck';
    populateDeckPickerOptions(selected);
    renderDeckPickerRecent(selected);
    updateDeckPickerPreview();
    resetDeckPickerBrowse(selected, targetId === 'study-range-end');
    setDeckPickerMode(readDeckPickerMode(), { remember: false });
    $('study-deck-picker-modal').hidden = false;
    document.body.classList.add('study-deck-picker-open');
    if (deckPickerMode === 'wheel') setTimeout(() => $('study-deck-picker-select').focus({ preventScroll: true }), 0);
  }

  function closeDeckPicker() {
    $('study-deck-picker-modal').hidden = true;
    document.body.classList.remove('study-deck-picker-open');
    deckPickerTargetId = '';
    deckPickerMajorRange = null;
    deckPickerMinorRange = null;
  }

  function useDeckPicker() {
    if (!deckPickerTargetId) return closeDeckPicker();
    const target = $(deckPickerTargetId);
    if (!target) return closeDeckPicker();
    const deck = selectedPickerDeck();
    target.value = String(deck);
    target.dispatchEvent(new Event('input', { bubbles: true }));
    target.dispatchEvent(new Event('change', { bubbles: true }));
    closeDeckPicker();
  }

  function renderReviewSourceSummary() {
    const box = $('study-review-source-summary');
    if (!box) return;
    const counts = { high: 0, medium: 0, light: 0, unset: 0 };
    reviewByWordId.forEach(record => {
      const level = clean(record?.reviewLevel).toLowerCase();
      if (level === 'high' || level === 'medium' || level === 'light') counts[level]++;
      else counts.unset++;
    });
    const total = reviewByWordId.size;
    box.textContent = `${total} Review ${total === 1 ? 'card' : 'cards'} · High ${counts.high} · Medium ${counts.medium} · Light ${counts.light} · Unset ${counts.unset}`;
  }

  function updateEligibility() {
    renderReviewSourceSummary();
    currentPool = experiencePoolFor();
    const entries = new Set(currentPool.map(item => item.wordId)).size;
    const experiences = currentPool.length;
    const box = $('study-eligibility');
    if (!experiences) {
      box.innerHTML = coverageMode === 'situations'
        ? '<strong>No safe saved situations here</strong><span>Try All eligible cards, another source, or add Situation metadata.</span>'
        : '<strong>No eligible card material here</strong><span>Try another source or deck.</span>';
      $('study-start').disabled = true;
      $('study-start').textContent = 'Start Experience';
      syncStandardSessionSizePreferenceUI();
      return;
    }
    const savedSituations = currentPool.filter(item => item.kind === 'situation').length;
    const cardCues = experiences - savedSituations;
    const requested = Math.max(1, Number($('study-session-size').value) || 10);
    const sessionLength = Math.min(entries, requested);
    let detail = '';
    if (coverageMode === 'situations') detail = `${savedSituations} saved ${savedSituations === 1 ? 'situation' : 'situations'} available · one target appears once per session`;
    else if (savedSituations && cardCues) detail = `${savedSituations} saved situations + ${cardCues} card-based cues · one target appears once per session`;
    else if (savedSituations) detail = `${savedSituations} saved ${savedSituations === 1 ? 'situation' : 'situations'} · one target appears once per session`;
    else detail = `${cardCues} card-based ${cardCues === 1 ? 'cue' : 'cues'} · one target appears once per session`;
    box.innerHTML = `<strong>${entries} eligible ${entries === 1 ? 'entry' : 'entries'} · ${sessionLength} this session</strong><span>${detail}</span>`;
    $('study-start').disabled = false;
    $('study-start').textContent = `Start ${standardSessionSizeText(sessionLength)}`;
    syncStandardSessionSizePreferenceUI();
  }

  function setSourceMode(mode) {
    const allowed = ['review', 'deck', 'range'];
    if (temporaryStudySet?.items?.length) allowed.push('study-set');
    sourceMode = allowed.includes(mode) ? mode : 'review';
    document.querySelectorAll('[data-source-mode]').forEach(button => button.classList.toggle('is-active', button.dataset.sourceMode === sourceMode));
    document.querySelectorAll('[data-source-config]').forEach(block => { block.hidden = block.dataset.sourceConfig !== sourceMode; });
    updateEligibility();
  }

  function setCoverageMode(mode) {
    coverageMode = mode === 'situations' ? 'situations' : 'all';
    document.querySelectorAll('[data-coverage-mode]').forEach(button => {
      const active = button.dataset.coverageMode === coverageMode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    updateEligibility();
  }

  function shuffle(items) {
    const copy = [...items];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function reviewRank(item) {
    return ({ high: 0, medium: 1, light: 2, '': 3 })[clean(item?.review?.reviewLevel).toLowerCase()] ?? 3;
  }

  function buildQueue(pool, size, mode) {
    const groups = new Map();
    pool.forEach(item => {
      if (!groups.has(item.wordId)) groups.set(item.wordId, []);
      groups.get(item.wordId).push(item);
    });
    let groupEntries = shuffle(Array.from(groups.entries()));
    if (mode === 'review') groupEntries.sort((a, b) => reviewRank(a[1][0]) - reviewRank(b[1][0]));
    return groupEntries
      .slice(0, Math.max(1, size))
      .map(([, items]) => shuffle(items)[0])
      .filter(Boolean);
  }

  function normalizeAnswer(value) {
    return stripInvisible(clean(value)).normalize('NFKC').toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9'\s-]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function normalizedContains(haystack, needle) {
    const text = normalizeAnswer(haystack);
    const target = normalizeAnswer(needle);
    return Boolean(text && target && (` ${text} `).includes(` ${target} `));
  }

  function editDistance(a, b) {
    const left = String(a || ''), right = String(b || '');
    if (!left) return right.length;
    if (!right) return left.length;
    const row = Array.from({ length: right.length + 1 }, (_, i) => i);
    for (let i = 1; i <= left.length; i++) {
      let previous = row[0];
      row[0] = i;
      for (let j = 1; j <= right.length; j++) {
        const old = row[j];
        row[j] = left[i - 1] === right[j - 1]
          ? previous
          : Math.min(previous + 1, row[j] + 1, row[j - 1] + 1);
        previous = old;
      }
    }
    return row[right.length];
  }

  function responseMatch(item, answerValue = $('study-response').value) {
    const answer = clean(answerValue);
    if (!answer) return { kind: 'blank', alternative: '', matchedTarget: '' };
    const preferred = clean(item.targetProfile?.practiceTarget || item.answerTarget || item.row?.Word);
    const candidates = targetAnswerVariants(item);
    const exact = candidates.find(candidate => normalizeAnswer(answer) === normalizeAnswer(candidate));
    if (exact) return { kind: 'target-exact', alternative: '', matchedTarget: exact };
    const contained = candidates.find(candidate => normalizedContains(answer, candidate));
    if (contained) return { kind: 'target-contained', alternative: '', matchedTarget: contained };
    const matchedAlternative = relevantAlternatives(item).find(alt => normalizedContains(answer, alt.expression));
    if (matchedAlternative) return { kind: 'alternative', alternative: clean(matchedAlternative.expression), matchedTarget: '' };
    const matchedRelated = relatedExpressionsFor(item).find(expression => normalizedContains(answer, expression));
    if (matchedRelated) return { kind: 'related', alternative: clean(matchedRelated), matchedTarget: '' };
    const normalizedTarget = normalizeAnswer(preferred);
    if (/^[a-z][a-z'-]{3,}$/.test(normalizedTarget)) {
      const closeToken = normalizeAnswer(answer).split(/\s+/).find(token => Math.abs(token.length - normalizedTarget.length) <= 1 && editDistance(token, normalizedTarget) <= 1);
      if (closeToken) return { kind: 'near-target', alternative: '', matchedTarget: preferred };
    }
    return { kind: 'other', alternative: '', matchedTarget: '' };
  }

  function makeEventId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    return `studyq-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function readStudyEvents() {
    try {
      const value = JSON.parse(localStorage.getItem(STUDYQ_EVENT_KEY) || '[]');
      return Array.isArray(value) ? value : [];
    } catch { return []; }
  }

  function readStudySessions() {
    try {
      const value = JSON.parse(localStorage.getItem(STUDYQ_SESSION_KEY) || '[]');
      return Array.isArray(value) ? value.filter(item => item && typeof item === 'object') : [];
    } catch { return []; }
  }

  function historySessionsForRead() {
    let sessions = readStudySessions();
    try {
      const canonical = standardHistoryApi?.getSessions?.();
      if (Array.isArray(canonical)) sessions = canonical;
    } catch (error) {
      console.warn('Canonical Standard history read is unavailable; using local compatibility history.', error);
    }
    // G4-1 source integration candidate: no provider is installed in the
    // ordinary WLP app. A future reviewed, account-verified receiver may
    // inject this read-only adapter. No URL/localStorage opt-in is accepted.
    try {
      const inbound = window.WLPG4VerifiedStandardHistory;
      if (inbound?.isReady?.() === true) return inbound.mergeSessions(sessions);
    } catch (error) {
      console.warn('G4 received Standard history held; local/canonical history unchanged.', error);
    }
    // Received Standard history is read from the same account-scoped E7b
    // runtime as Resume. It is NOT copied into Legacy session storage.
    if (g4ReceivedResume && window.WLPE7bContinueRuntime?.ready?.() === true) {
      try { sessions = window.WLPE7bContinueRuntime.sessions(sessions); }
      catch(error){ console.warn('Remote history read HOLD; legacy history unchanged',error); }
    }
    return sessions;
  }

  function writeStudySessions(sessions) {
    try {
      localStorage.setItem(STUDYQ_SESSION_KEY, JSON.stringify(sessions.slice(-STUDYQ_SESSION_LIMIT)));
    } catch (error) {
      console.warn('Could not save Study Q session history', error);
    }
  }

  function ratingCounts(attempts = sessionAttempts) {
    const counts = { 'got-it': 0, almost: 0, 'not-yet': 0, 'no-idea': 0, unrated: 0 };
    attempts.forEach(attempt => {
      const rating = clean(attempt?.selfRating);
      if (rating && Object.prototype.hasOwnProperty.call(counts, rating)) counts[rating]++;
      else counts.unrated++;
    });
    return counts;
  }

  function compactAttempt(attempt = {}) {
    return {
      eventId: clean(attempt.eventId),
      wordId: clean(attempt.wordId),
      batch: Number(attempt.batch) || 0,
      target: clean(attempt.target),
      cardHeadword: clean(attempt.cardHeadword),
      promptKind: clean(attempt.promptKind),
      responseText: clean(attempt.responseText),
      autoMatch: clean(attempt.autoMatch),
      matchedAlternative: clean(attempt.matchedAlternative),
      matchedTarget: clean(attempt.matchedTarget),
      selfRating: clean(attempt.selfRating),
      communicativeNeedShown: attempt.communicativeNeedShown === true,
      hintShown: attempt.hintShown === true,
      hintCount: Number(attempt.hintCount) || 0,
      hintTypes: Array.isArray(attempt.hintTypes) ? attempt.hintTypes.map(clean).filter(Boolean) : [],
      targetShown: attempt.targetShown === true,
      elapsedMs: Number(attempt.elapsedMs) || 0
    };
  }

  function compactExperience(item, attempt) {
    return {
      wordId: clean(item.wordId),
      batch: Number(item.row?.['Batch #']) || 0,
      cardHeadword: clean(item.row?.Word),
      answerTarget: clean(item.answerTarget || item.targetProfile?.practiceTarget || item.row?.Word),
      targetKind: clean(item.targetProfile?.kind),
      promptKind: clean(item.kind),
      promptLabel: clean(item.promptLabel),
      promptTitle: clean(item.promptTitle),
      promptText: clean(item.promptText).slice(0, 900),
      question: clean(item.question),
      attempt: compactAttempt(attempt)
    };
  }

  function attemptHasActivity(attempt) {
    if (!attempt || typeof attempt !== 'object') return false;
    return Boolean(
      clean(attempt.responseText) ||
      attempt.communicativeNeedShown ||
      Number(attempt.hintCount) > 0 ||
      attempt.targetShown ||
      clean(attempt.selfRating)
    );
  }

  function attemptedSessionSlices() {
    const queue = [];
    const attempts = [];
    sessionQueue.forEach((item, index) => {
      const attempt = sessionAttempts[index];
      if (!attemptHasActivity(attempt)) return;
      queue.push(item);
      attempts.push(attempt);
    });
    return { queue, attempts };
  }

  function sessionTimestampValue(session) {
    return new Date(session?.completedAt || session?.endedAt || session?.startedAt || 0).getTime() || 0;
  }


  function validStudyRating(value) {
    return ['got-it', 'almost', 'not-yet', 'no-idea'].includes(clean(value));
  }

  function latestSavedAttemptForWord(wordId, sessions = historySessionsForRead()) {
    const target = clean(wordId);
    if (!target) return null;
    const ordered = (Array.isArray(sessions) ? sessions.slice() : [])
      .sort((a, b) => sessionTimestampValue(b) - sessionTimestampValue(a));
    for (const session of ordered) {
      const experience = Array.isArray(session?.experiences)
        ? session.experiences.find(item => clean(item?.wordId) === target)
        : null;
      if (experience) return { session, experience, attempt: experience.attempt || {} };
    }
    return null;
  }

  function historyRatingEditPolicy(sessionId, wordId, attempt, sessions = historySessionsForRead()) {
    // A Cloud-origin history entry cannot be edited through legacy localStorage
    // rating controls until its candidate-first revision writer is integrated.
    if (window.WLPG4VerifiedStandardHistory?.isCloudSession?.(sessionId) === true ||
      (g4ReceivedResume && window.WLPE7bContinueRuntime?.isRemoteSession?.(sessionId) === true))
      return { editable: false, reason: 'cloud-read-only' };
    const rating = clean(attempt?.selfRating);
    const eventId = clean(attempt?.eventId);
    if (!eventId) return { editable: false, reason: 'missing-event' };
    if (!rating) return { editable: true, reason: 'unrated' };
    if (eventId && historyRatingEditGrace.has(eventId)) return { editable: true, reason: 'filled-this-view' };
    const latest = latestSavedAttemptForWord(wordId, sessions);
    const editable = Boolean(
      latest &&
      clean(latest.session?.sessionId) === clean(sessionId) &&
      clean(latest.attempt?.eventId) === eventId
    );
    return { editable, reason: editable ? 'latest' : 'older-rated' };
  }

  function updateSavedSessionRating(sessionId, eventId, rating) {
    // In candidate-first mode, rating edits require their own REVISE Action.
    // Until that path is integrated, ALL history edits stay locked.
    if (G4_STANDARD_JOURNAL_SOURCE_ENABLED ||
      (g4ReceivedResume && window.WLPE7bContinueRuntime?.isRemoteSession?.(sessionId) === true))
      return {ok:false,reason:'journal-history-rating-edit-locked'};
    if (window.WLPG4VerifiedStandardHistory?.isCloudSession?.(sessionId) === true)
      return { ok: false, reason: 'cloud-read-only' };
    if (!validStudyRating(rating)) return { ok: false, reason: 'invalid-rating' };
    const localSessions = readStudySessions();
    const localIndex = localSessions.findIndex(item => clean(item?.sessionId) === clean(sessionId));
    const historySessions = historySessionsForRead();
    const historyRecord = historySessions.find(item => clean(item?.sessionId) === clean(sessionId));
    if (!historyRecord && localIndex < 0) return { ok: false, reason: 'session-not-found' };
    const record = historyRecord ? JSON.parse(JSON.stringify(historyRecord)) : localSessions[localIndex];
    const experience = Array.isArray(record.experiences)
      ? record.experiences.find(item => clean(item?.attempt?.eventId) === clean(eventId))
      : null;
    if (!experience) return { ok: false, reason: 'attempt-not-found' };
    const attempt = experience.attempt || (experience.attempt = {});
    const policy = historyRatingEditPolicy(record.sessionId, experience.wordId, attempt, historySessions);
    if (!policy.editable) return { ok: false, reason: policy.reason };

    const previousRating = clean(attempt.selfRating);
    const wasUnrated = !previousRating;
    const ratingUpdatedAt = new Date().toISOString();
    attempt.selfRating = rating;
    if (wasUnrated && clean(eventId)) historyRatingEditGrace.add(clean(eventId));
    record.counts = ratingCounts(record.experiences.map(item => item?.attempt || {}));

    if (localIndex >= 0) {
      localSessions[localIndex] = record;
      writeStudySessions(localSessions);
      try {
        const events = readStudyEvents();
        const eventIndex = events.findIndex(item => clean(item?.eventId) === clean(eventId));
        if (eventIndex >= 0) {
          events[eventIndex] = { ...events[eventIndex], selfRating: rating, ratingUpdatedAt };
          localStorage.setItem(STUDYQ_EVENT_KEY, JSON.stringify(events.slice(-STUDYQ_EVENT_LIMIT)));
        }
      } catch (error) {
        console.warn('Could not update Study Q activity rating', error);
      }
    }
    try { standardHistoryApi?.applyRatingOverlay?.(record.sessionId, eventId, rating); } catch (_) {}

    const liveIndex = sessionAttempts.findIndex(item => clean(item?.eventId) === clean(eventId));
    if (liveIndex >= 0) sessionAttempts[liveIndex].selfRating = rating;
    if (clean(currentAttempt?.eventId) === clean(eventId)) currentAttempt.selfRating = rating;
    historyRatingNotice.set(clean(eventId), 'Rating saved in Standard Practice history. Review attention is unchanged for now.');
    if (previousRating !== rating) {
      window.dispatchEvent(new CustomEvent('wlp-standard-practice-rating-corrected', {
        detail: {
          sessionId: clean(record.sessionId),
          eventId: clean(eventId),
          wordId: clean(experience.wordId),
          previousRating,
          rating,
          ratingUpdatedAt
        }
      }));
    }
    return { ok: true, reason: policy.reason, record, previousRating, rating, ratingUpdatedAt };
  }

  function refreshOpenSessionSummary() {
    const record = historySessionsForRead().find(item => clean(item?.sessionId) === clean(currentSessionId));
    if (!record) return;
    const summary = sessionRatingSummary(record.counts || ratingCounts(sessionAttempts));
    $('study-finished-summary').hidden = false;
    setNumericEmphasis($('study-finished-summary'), `${summary || 'No self-check ratings'} · ${Number(record.hintCount) || 0} hints used · saved in Standard Practice history.`);
  }

  function g4BuildExistingSessionRecord({ status = 'completed', queue = sessionQueue, attempts = sessionAttempts, plannedCount = currentSessionPlannedCount || sessionQueue.length } = {}) {
    const now = new Date().toISOString();
    const counts = ratingCounts(attempts);
    const decks = Array.from(new Set(queue.map(item => Number(item.row?.['Batch #']) || 0).filter(Boolean)));
    const hintCount = attempts.reduce((sum, attempt) => sum + (Number(attempt?.hintCount) || 0), 0);
    const elapsedMs = attempts.reduce((sum, attempt) => sum + (Number(attempt?.elapsedMs) || 0), 0);
    const isComplete = status === 'completed';
    const record = {
      schemaVersion: 2,
      sessionId: currentSessionId,
      status,
      startedAt: currentSessionStartedAt || now,
      completedAt: isComplete ? now : '',
      endedAt: isComplete ? '' : now,
      sourceMode: lastSessionSpec?.mode || sourceMode,
      sourceLabel: sourceLabel(lastSessionSpec?.mode || sourceMode),
      coverageMode: lastSessionSpec?.coverage || coverageMode,
      spec: lastSessionSpec ? { ...lastSessionSpec } : null,
      experienceCount: queue.length,
      plannedExperienceCount: Math.max(queue.length, Number(plannedCount) || queue.length),
      wordIds: queue.map(item => clean(item.wordId)).filter(Boolean),
      decks,
      counts,
      hintCount,
      elapsedMs,
      experiences: queue.map((item, index) => compactExperience(item, attempts[index] || {}))
    };
    return record;
  }

  function persistCurrentSession({ status = 'completed', queue = sessionQueue, attempts = sessionAttempts, plannedCount = currentSessionPlannedCount || sessionQueue.length } = {}) {
    if (!currentSessionId || !queue.length || viewingSavedSession) return null;
    // Do not write even one local history record before its journal Action is durable.
    // In source-OFF mode, existing WLP behavior remains unchanged.
    if (g4JournalSessionBound || g4RemoteSessionBound) return null;
    const record = g4BuildExistingSessionRecord({status, queue, attempts, plannedCount});
    const isComplete = status === 'completed';
    const sessions = readStudySessions();
    const index = sessions.findIndex(item => item?.sessionId === currentSessionId);
    if (index >= 0) sessions[index] = record;
    else sessions.push(record);
    writeStudySessions(sessions);
    updateStandardStudyContext(isComplete ? 'completed' : 'incomplete', record.wordIds, record.plannedExperienceCount);
    if (isComplete) {
      window.dispatchEvent(new CustomEvent('wlp-standard-practice-session-completed', { detail: { session: JSON.parse(JSON.stringify(record)) } }));
    }
    return record;
  }

  function formatSessionWhen(value) {
    const date = new Date(value || 0);
    if (!Number.isFinite(date.getTime())) return '';
    return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  function setNumericEmphasis(element, text) {
    if (!element) return;
    element.replaceChildren();
    String(text || '').split(/(\d+)/).forEach(part => {
      if (!part) return;
      if (/^\d+$/.test(part)) {
        const strong = document.createElement('strong');
        strong.className = 'study-summary-number';
        strong.textContent = part;
        element.append(strong);
      } else {
        element.append(document.createTextNode(part));
      }
    });
  }

  function sessionRatingSummary(counts = {}) {
    const parts = [];
    if (counts['got-it']) parts.push(`${counts['got-it']} Got it`);
    if (counts.almost) parts.push(`${counts.almost} Almost`);
    if (counts['not-yet']) parts.push(`${counts['not-yet']} Not yet`);
    if (counts['no-idea']) parts.push(`${counts['no-idea']} No idea`);
    if (counts.unrated) parts.push(`${counts.unrated} not rated`);
    return parts.join(' · ');
  }

  function sessionExperienceTargets(session) {
    const experiences = Array.isArray(session?.experiences) ? session.experiences : [];
    const seen = new Set();
    return experiences.map(experience => {
      const label = clean(experience?.cardHeadword || experience?.answerTarget);
      const wordId = clean(experience?.wordId);
      const key = `${wordId}|${label}`;
      if (!label || seen.has(key)) return null;
      seen.add(key);
      return { label, wordId, batch: Number(experience?.batch) || 0 };
    }).filter(Boolean);
  }

  function renderRecentSessions() {
    const section = $('study-history');
    const list = $('study-history-list');
    const countLabel = $('study-history-count');
    if (!section || !list) return;
    const allSessions = historySessionsForRead().sort((a, b) => sessionTimestampValue(b) - sessionTimestampValue(a));
    const visibleLimit = Number.isFinite(recentSessionVisibleLimit) ? recentSessionVisibleLimit : allSessions.length;
    const sessions = allSessions.slice(0, visibleLimit);
    list.replaceChildren();
    section.hidden = !allSessions.length;

    document.querySelectorAll('[data-study-history-limit]').forEach(button => {
      const value = button.dataset.studyHistoryLimit === 'all' ? Infinity : Number(button.dataset.studyHistoryLimit);
      button.setAttribute('aria-pressed', String(value === recentSessionVisibleLimit));
    });
    const targetToggle = $('study-history-show-targets');
    if (targetToggle) targetToggle.checked = recentSessionShowTargets;
    if (countLabel) countLabel.textContent = allSessions.length ? `Showing ${sessions.length} of ${allSessions.length}` : '';

    sessions.forEach(session => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'study-history-item';
      button.dataset.studyqSessionId = clean(session.sessionId);
      const top = document.createElement('span');
      top.className = 'study-history-item-top';
      const title = document.createElement('strong');
      const when = document.createElement('time');
      when.textContent = formatSessionWhen(session.completedAt || session.endedAt || session.startedAt);

      const experiences = Array.isArray(session?.experiences) ? session.experiences : [];
      const count = Number(session.experienceCount) || experiences.length || 0;
      const targets = sessionExperienceTargets(session);
      const deckValues = Array.isArray(session?.decks) && session.decks.length ? session.decks : experiences.map(item => Number(item?.batch) || 0);
      const decks = Array.from(new Set(deckValues.map(Number).filter(Boolean)));
      const sourceLabelText = clean(session.sourceLabel) || 'Standard Practice';

      if (count === 1) {
        title.textContent = recentSessionShowTargets && targets[0] ? targets[0].label : sourceLabelText;
      } else {
        title.textContent = `${count} ${count === 1 ? 'experience' : 'experiences'} · ${decks.length} ${decks.length === 1 ? 'deck' : 'decks'}`;
      }
      top.append(title, when);

      const context = document.createElement('small');
      context.className = 'study-history-item-context';
      if (count === 1) {
        const firstExperience = experiences[0] || {};
        const singleBatch = Number(targets[0]?.batch) || Number(firstExperience?.batch) || 0;
        const singleWordId = clean(targets[0]?.wordId || firstExperience?.wordId);
        const deckLabel = singleBatch ? `WLP${String(singleBatch).padStart(3, '0')}` : '';
        const contextParts = recentSessionShowTargets && targets[0] ? [sourceLabelText] : [];
        if (deckLabel && deckLabel !== sourceLabelText) contextParts.push(deckLabel);
        if (singleWordId) contextParts.push(`WID${singleWordId}`);
        context.textContent = contextParts.filter(Boolean).join(' · ');
      } else if (count > 1) {
        const contextParts = [sourceLabelText];
        if (recentSessionShowTargets) {
          const preview = targets.slice(0, 3).map(item => item.label);
          const remainder = Math.max(0, targets.length - preview.length);
          if (preview.length) contextParts.push(`Targets: ${preview.join(' · ')}${remainder ? ` · +${remainder} more` : ''}`);
        }
        context.textContent = contextParts.filter(Boolean).join(' · ');
      }
      context.hidden = !context.textContent;

      const summary = document.createElement('small');
      summary.className = 'study-history-item-summary';
      const ratings = sessionRatingSummary(session.counts || {});
      const planned = Number(session.plannedExperienceCount) || count;
      const status = clean(session.status);
      const statusText = status === 'ended-early' ? `Ended early · ${count}/${planned}` : status === 'incomplete' ? `Left early · ${count}/${planned}` : count === 1 ? '1 experience' : '';
      setNumericEmphasis(summary, [statusText, ratings].filter(Boolean).join(' · ') || 'No self-check ratings');
      button.append(top, context, summary);
      list.append(button);
    });
  }


  function itemFromSavedExperience(snapshot) {
    const wordId = clean(snapshot?.wordId);
    const row = rowByWordId.get(wordId) || {
      WordID: wordId,
      'Batch #': Number(snapshot?.batch) || 0,
      Word: clean(snapshot?.cardHeadword || snapshot?.answerTarget)
    };
    const meta = metadataFor(wordId) || {};
    const profile = targetProfile(row);
    return {
      ...baseExperience(row, meta, reviewByWordId.get(wordId) || null),
      kind: clean(snapshot?.promptKind) || 'history',
      promptLabel: clean(snapshot?.promptLabel) || 'Experience',
      promptTitle: clean(snapshot?.promptTitle),
      promptText: clean(snapshot?.promptText),
      question: clean(snapshot?.question),
      answerTarget: clean(snapshot?.answerTarget) || profile.displayTarget || profile.practiceTarget || clean(row.Word),
      acceptedAnswers: profile.accepted || [],
      targetProfile: profile,
      communicativeNeed: ''
    };
  }

  function showSavedSession(sessionId) {
    historyRatingEditGrace.clear();
    historyRatingNotice.clear();
    const record = historySessionsForRead().find(item => clean(item?.sessionId) === clean(sessionId));
    if (!record || !Array.isArray(record.experiences)) return false;
    viewingSavedSession = true;
    currentSessionId = clean(record.sessionId);
    currentSessionStartedAt = clean(record.startedAt);
    lastSessionSpec = record.spec && typeof record.spec === 'object' ? { ...record.spec } : null;
    sessionQueue = record.experiences.map(itemFromSavedExperience);
    currentSessionPlannedCount = Number(record.plannedExperienceCount) || sessionQueue.length;
    sessionAttempts = record.experiences.map(experience => ({ ...experience.attempt, _elapsedBaseMs: Number(experience.attempt?.elapsedMs) || 0, _visitStartedMs: Date.now() }));
    sessionIndex = Math.max(0, sessionQueue.length - 1);
    currentAttempt = sessionAttempts[sessionIndex] || null;
    $('study-experience').hidden = true;
    $('study-start-panel').hidden = true;
    $('study-finished').hidden = false;
    const savedStatus = clean(record.status);
    const savedCount = Number(record.experienceCount) || sessionQueue.length;
    const savedPlanned = Number(record.plannedExperienceCount) || savedCount;
    $('study-finished').querySelector('h2').textContent = savedStatus === 'completed' || !savedStatus ? 'You finished this set.' : 'Saved partial session.';
    $('study-finished-copy').textContent = `Saved session · ${clean(record.sourceLabel) || 'Standard Practice'} · ${formatSessionWhen(record.completedAt || record.endedAt || record.startedAt)}${savedStatus && savedStatus !== 'completed' ? ` · ${savedCount}/${savedPlanned} experiences` : ''}.`;
    const summary = sessionRatingSummary(record.counts || ratingCounts(sessionAttempts));
    $('study-finished-summary').hidden = false;
    setNumericEmphasis($('study-finished-summary'), `${summary || 'No self-check ratings'} · ${Number(record.hintCount) || 0} hints used · saved in Standard Practice history.`);
    renderFinishedDeckLinks();
    renderSessionReview();
    $('study-finished').scrollIntoView({ behavior: 'smooth', block: 'start' });
    return true;
  }

  function persistAttempt(attempt, completed = false) {
    if (!attempt) return;
    // No pre-Journal Event write on the candidate-first path.
    if (g4JournalSessionBound || g4RemoteSessionBound) return;
    try {
      const now = new Date().toISOString();
      attempt.updatedAt = now;
      if (completed && !attempt.completedAt) attempt.completedAt = now;
      const serializable = { ...attempt };
      delete serializable._startedMs;
      delete serializable._elapsedBaseMs;
      delete serializable._visitStartedMs;
      const events = readStudyEvents();
      const index = events.findIndex(event => event?.eventId === serializable.eventId);
      if (index >= 0) events[index] = serializable;
      else events.push(serializable);
      localStorage.setItem(STUDYQ_EVENT_KEY, JSON.stringify(events.slice(-STUDYQ_EVENT_LIMIT)));
      if (completed && serializable.completedAt) {
        window.dispatchEvent(new CustomEvent('wlp-standard-practice-completed', { detail: { attempt: serializable } }));
      }
    } catch (error) {
      console.warn('Could not save Study Q activity', error);
    }
  }

  function beginAttempt(item) {
    const now = new Date().toISOString();
    currentAttempt = {
      schemaVersion: 1,
      eventId: makeEventId(),
      startedAt: now,
      updatedAt: now,
      completedAt: '',
      wordId: item.wordId,
      batch: Number(item.row?.['Batch #']) || 0,
      target: clean(item.answerTarget || item.targetProfile?.practiceTarget || item.row?.Word),
      cardHeadword: clean(item.row?.Word),
      targetKind: clean(item.targetProfile?.kind),
      sessionId: currentSessionId,
      entryType: clean(item.meta?.entryType),
      sourceMode: lastSessionSpec?.mode || sourceMode,
      sourceLabel: sourceLabel(lastSessionSpec?.mode || sourceMode),
      coverageMode: lastSessionSpec?.coverage || coverageMode,
      promptKind: item.kind,
      situationId: clean(item.situation?.situationId),
      communicativeNeedShown: false,
      hintShown: false,
      hintCount: 0,
      hintTypes: [],
      targetShown: false,
      responseText: '',
      autoMatch: 'blank',
      matchedAlternative: '',
      selfRating: '',
      elapsedMs: 0,
      _elapsedBaseMs: 0,
      _visitStartedMs: Date.now()
    };
    sessionAttempts[sessionIndex] = currentAttempt;
  }

  function activateAttempt(item) {
    const existing = sessionAttempts[sessionIndex];
    if (!existing) {
      beginAttempt(item);
      return currentAttempt;
    }
    currentAttempt = existing;
    currentAttempt._elapsedBaseMs = Number(currentAttempt.elapsedMs) || 0;
    currentAttempt._visitStartedMs = Date.now();
    if (!Number.isFinite(Number(currentAttempt.hintCount))) currentAttempt.hintCount = currentAttempt.hintShown ? 1 : 0;
    if (!Array.isArray(currentAttempt.hintTypes)) currentAttempt.hintTypes = [];
    return currentAttempt;
  }

  function snapshotResponse(item) {
    if (!currentAttempt || !item) return;
    const answer = clean($('study-response').value).slice(0, 800);
    const match = responseMatch(item, answer);
    currentAttempt.responseText = answer;
    currentAttempt.autoMatch = match.kind;
    currentAttempt.matchedAlternative = match.alternative || '';
    currentAttempt.matchedTarget = match.matchedTarget || '';
    currentAttempt.elapsedMs = Math.max(0, (Number(currentAttempt._elapsedBaseMs) || 0) + Date.now() - (currentAttempt._visitStartedMs || Date.now()));
  }

  function setSelfRating(rating) {
    if (!currentAttempt || !['got-it', 'almost', 'not-yet', 'no-idea'].includes(rating)) return;
    const item = sessionQueue[sessionIndex];
    if (item) { snapshotResponse(item); renderCurrentAnswerReview(item); }
    currentAttempt.selfRating = rating;
    currentAttempt.elapsedMs = Math.max(0, (Number(currentAttempt._elapsedBaseMs) || 0) + Date.now() - (currentAttempt._visitStartedMs || Date.now()));
    document.querySelectorAll('[data-study-rating]').forEach(button => {
      const selected = button.dataset.studyRating === rating;
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-pressed', selected ? 'true' : 'false');
    });
    const labels = { 'got-it': 'Got it', almost: 'Almost', 'not-yet': 'Not yet', 'no-idea': 'No idea' };
    $('study-self-check-status').textContent = g4JournalSessionBound
      ? `Self-check: ${labels[rating]} · pending Journal save on Continue / End & save.`
      : `Saved locally · self-check: ${labels[rating]}.`;
    persistAttempt(currentAttempt, false);
    if (g4JournalSessionBound) g4QueueDraftCheckpoint();
  }

  function finalizeCurrentAttempt() {
    const item = sessionQueue[sessionIndex];
    if (!currentAttempt || !item) return;
    snapshotResponse(item);
    currentAttempt.elapsedMs = Math.max(0, (Number(currentAttempt._elapsedBaseMs) || 0) + Date.now() - (currentAttempt._visitStartedMs || Date.now()));
    persistAttempt(currentAttempt, true);
  }

  function formHintFor(item) {
    const profile = item.targetProfile || targetProfile(item.row || '');
    const entryTypeRaw = clean(item.meta?.entryType);
    const entryType = entryTypeRaw === 'conversational frame' ? 'conversational frame' : entryTypeRaw;
    const pos = clean(item.row?.['Part of Speech']);
    const practice = clean(item.answerTarget || profile.practiceTarget);
    const count = practice.split(/\s+/).filter(Boolean).length;
    const countLabel = count === 1 ? 'one word' : (count > 1 ? `${count}-word expression` : '');
    const bits = [];

    if (profile.kind === 'contrast') {
      if (countLabel) bits.push(countLabel);
      bits.push('one side of a contrast card');
    } else if (profile.kind === 'family') {
      const normalizedPractice = normalizeAnswer(practice);
      const exactPart = (profile.parts || []).find(part => normalizeAnswer(part.clean) === normalizedPractice);
      const derivedPart = exactPart || (profile.parts || []).find(part => {
        const root = normalizeAnswer(part.clean);
        return root && normalizedPractice.startsWith(root) && part.pos;
      });
      if (derivedPart?.pos) bits.push(derivedPart.pos);
      else {
        const slashPos = pos.split(/\s*\/\s*/).map(clean).filter(Boolean);
        if (slashPos.length > 1) bits.push(`form family: ${slashPos.join(' / ')}`);
        else if (entryType) bits.push(entryType);
        else bits.push('related form family');
      }
      if (countLabel) bits.push(countLabel);
    } else if (profile.kind === 'construction') {
      if (entryType) bits.push(entryType);
      else if (pos) bits.push(pos);
      if (profile.patternDisplay) {
        const safePattern = safePrompt(profile.patternDisplay, profile).text;
        // Never let the form hint print the target itself (e.g. "pattern: same with …").
        if (meaningfulPrompt(safePattern)) bits.push(`pattern: ${safePattern}`);
      }
    } else if (profile.kind === 'labeled') {
      if (countLabel) bits.push(countLabel);
    } else {
      if (entryType) bits.push(entryType);
      if (pos && normalizeAnswer(pos) !== normalizeAnswer(entryType) && !/contrast/i.test(pos)) bits.push(pos);
      if (countLabel) bits.push(countLabel);
    }
    return bits.length ? `Form: ${Array.from(new Set(bits)).join(' · ')}.` : '';
  }

  function hintLeakProfiles(item) {
    const profiles = [];
    const push = value => {
      const text = clean(value);
      if (!text) return;
      const profile = targetProfile(text);
      if (!profile.raw) return;
      if (profiles.some(existing => normalizeAnswer(existing.raw) === normalizeAnswer(profile.raw))) return;
      profiles.push(profile);
    };
    push(item?.targetProfile?.raw || item?.row?.Word);
    push(item?.answerTarget);
    (item?.acceptedAnswers || []).forEach(push);
    return profiles;
  }

  function redactAllHintTargets(value, item) {
    let text = clean(value);
    let changed = false;
    hintLeakProfiles(item).forEach(profile => {
      const redacted = redactTarget(text, profile);
      text = redacted.text;
      changed = changed || redacted.changed;
    });
    return { text: clean(text), changed };
  }

  function safeHintText(value, item) {
    const redacted = redactAllHintTargets(value, item);
    if (!meaningfulPrompt(redacted.text)) return '';
    // Hard safety pass: no reveal-before-Reveal, even when a stored pattern and
    // the practice target were derived through different profile paths.
    if (hasAnyHintLeak(redacted.text, item)) return '';
    return redacted.text;
  }

  function structureHintFor(item) {
    const profile = item.targetProfile || targetProfile(item.row || '');
    const pattern = clean(profile.patternDisplay);
    const practice = clean(item.answerTarget || profile.practiceTarget || '');
    if (!pattern || !practice || normalizeAnswer(pattern) === normalizeAnswer(practice)) return '';

    // First remove the answer itself. Then, for a multi-word target, turn the
    // blank into initials only ("p… a…") so the structure can help without
    // printing "put all" or another answer verbatim.
    const redacted = redactAllHintTargets(pattern, item);
    if (!redacted.changed || !meaningfulPrompt(redacted.text)) return '';
    const initials = practice.split(/\s+/).filter(Boolean).map(word => `${Array.from(word)[0] || ''}…`).filter(Boolean).join(' ');
    const text = redacted.text.replace(/_{3,}/, initials || '…');
    const safe = safeHintText(text, item);
    if (!safe || normalizeAnswer(safe) === normalizeAnswer(formHintFor(item))) return '';
    return `Structure: ${safe}`;
  }

  function hintStepsFor(item) {
    const hints = [];
    const seen = new Set();
    const upfront = practiceFrameFor(item).map(cue => cue.text);
    const add = (type, text) => {
      const value = safeHintText(text, item);
      const key = normalizeAnswer(value);
      if (!value || !key || seen.has(key) || upfront.some(cue => cuesOverlap(cue, value))) return;
      seen.add(key);
      hints.push({ type, text: value });
    };

    // V2 Phase 3 ladder:
    // Context + Practice Frame are already visible. Hints therefore move from
    // usage -> form -> semantic bridge -> structure/initial -> Reveal.
    // Synonyms deliberately do NOT come first.
    const profile = item.targetProfile || targetProfile(item.row || '');
    const usageNote = usageNoteCue(item.row?.['Note(s)'], profile);
    // Notes are useful only while they remain genuinely indirect. If a stored
    // note contains the target itself (for example: “If we continue down this
    // path…”), do not turn the redacted quotation into a pseudo-hint. Skip it
    // and let the ladder continue with form / semantic / structure clues.
    const usageLeakCheck = redactAllHintTargets(usageNote, item);
    if (meaningfulPrompt(usageNote) && !usageLeakCheck.changed && !hasAnyHintLeak(usageNote, item)) {
      add('usage', `Usage / collocation: ${usageNote}`);
    }

    const example = splitExamples(item.row?.['Example Sentence'])
      .map(value => ({ value, safe: safePrompt(value, profile) }))
      .find(entry => entry.safe.changed && meaningfulPrompt(entry.safe.text) && !cuesOverlap(entry.safe.text, item.promptText));
    if (example) add('usage', `Usage frame: ${example.safe.text}`);

    add('form', formHintFor(item));

    const nearMeaning = nearMeaningHintFor(item);
    if (meaningfulPrompt(nearMeaning)) add('near-meaning', nearMeaning);

    add('structure', structureHintFor(item));

    const firstTarget = clean(profile.practiceTarget || item.answerTarget || profile.raw);
    const first = Array.from(firstTarget.trim())[0] || '';
    if (first) add('first-letter', `Starts with “${first}”.`);

    return hints;
  }

  function renderHintState(item) {
    const hints = hintStepsFor(item);
    const count = Math.max(0, Math.min(Number(currentAttempt?.hintCount) || 0, hints.length));
    $('study-hint-list').replaceChildren();
    hints.slice(0, count).forEach((hint, index) => {
      const row = document.createElement('div');
      row.className = 'study-hint-item';
      const label = document.createElement('b');
      label.textContent = `Hint ${index + 1}`;
      const copy = document.createElement('p');
      copy.textContent = hint.text;
      row.append(label, copy);
      $('study-hint-list').append(row);
    });
    $('study-hint-block').hidden = count === 0;
    $('study-show-hint').hidden = hints.length === 0;
    $('study-show-hint').disabled = Boolean(hints.length && count >= hints.length);
    $('study-show-hint').textContent = count === 0 ? 'Give me a hint' : (count < hints.length ? 'Give me another hint' : 'No more hints');
  }

  function showNextHint() {
    const item = sessionQueue[sessionIndex];
    if (!item || !currentAttempt) return;
    const hints = hintStepsFor(item);
    const current = Math.max(0, Number(currentAttempt.hintCount) || 0);
    if (!hints.length || current >= hints.length) return;
    const next = current + 1;
    currentAttempt.hintShown = true;
    currentAttempt.hintCount = next;
    currentAttempt.hintTypes = hints.slice(0, next).map(hint => hint.type);
    currentAttempt.hintShownAt = new Date().toISOString();
    renderHintState(item);
    persistAttempt(currentAttempt, false);
    if (g4JournalSessionBound) g4QueueDraftCheckpoint();
    $('study-hint-block').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function relevantAlternatives(item) {
    const situationId = clean(item.situation?.situationId);
    return (item.alternatives || []).filter(alt => {
      const ids = Array.isArray(alt?.situationIds) ? alt.situationIds.map(clean).filter(Boolean) : [];
      return clean(alt?.expression) && (!ids.length || (situationId && ids.includes(situationId)));
    });
  }

  function revealAlternatives(item) {
    const linked = relevantAlternatives(item).map(alt => ({
      expression: clean(alt.expression),
      note: clean(alt.note) || 'Linked natural alternative for this card or situation.',
      kind: 'linked'
    }));
    const linkedKeys = new Set(linked.map(alt => normalizeAnswer(alt.expression)));
    const related = relatedExpressionsFor(item)
      .filter(expression => !linkedKeys.has(normalizeAnswer(expression)))
      .map(expression => ({
        expression,
        note: '',
        kind: 'related'
      }));
    return [...linked, ...related].slice(0, 10);
  }

  function renderPracticeFrame(item) {
    const box = $('study-practice-frame');
    const list = $('study-practice-frame-list');
    if (!box || !list) return;
    const cues = practiceFrameFor(item);
    list.replaceChildren();
    cues.forEach(cue => {
      const row = document.createElement('div');
      row.className = 'study-practice-frame-item';
      const label = document.createElement('span');
      label.textContent = cue.label;
      const copy = document.createElement('p');
      copy.textContent = cue.text;
      row.append(label, copy);
      list.append(row);
    });
    box.hidden = !cues.length;
  }

  function renderTargetLearning(item) {
    const why = whyItFitsFor(item);
    const usage = typicalUsageFor(item);
    $('study-why-it-fits').textContent = why;
    $('study-why-it-fits-block').hidden = !why;
    $('study-typical-pattern-label').textContent = usage.label || 'Typical pattern';
    $('study-typical-pattern').textContent = usage.text;
    $('study-typical-pattern-block').hidden = !usage.text;
    $('study-target-learning').hidden = !(why || usage.text);
  }

  function responseNote(item) {
    const match = responseMatch(item);
    if (match.kind === 'blank') return 'No typed response to compare. You can still self-check based on what you said or thought.';
    if (match.kind === 'target-exact') return 'Matches the stored WLP target — exact form.';
    if (match.kind === 'target-contained') return 'Your response includes the stored WLP target.';
    if (match.kind === 'alternative') return `Matches a linked natural alternative: ${match.alternative}.`;
    if (match.kind === 'related') return `Matches a listed related expression: ${match.alternative}. Standard Practice cannot confirm that its exact form, collocation, or register fits this context; compare it with the target.`;
    if (match.kind === 'near-target') return 'Very close to the stored WLP target form. You decide whether this counts for you.';
    return 'Different from the stored WLP target. Compare them, then make your own self-check.';
  }

  function selfCheckGuidance(item) {
    const match = responseMatch(item);
    if (match.kind === 'target-exact') return { exact: true, text: 'You got it — exact WLP target match. Still choose the rating that reflects how independently it came to you.' };
    if (match.kind === 'target-contained') return { exact: true, text: 'Your response includes the stored WLP target. Nice — still rate how independently it came to you.' };
    if (match.kind === 'alternative') return { exact: true, text: 'That matches a linked natural alternative. Nice — rate how solid it felt for you.' };
    if (match.kind === 'related') return { exact: false, text: 'That matches a related expression on the card. Compare its form, collocation, and nuance with the WLP target before rating it.' };
    if (match.kind === 'near-target') return { exact: false, text: 'Very close to the stored target form. You decide whether that feels like Almost, Got it, or something else.' };
    if (match.kind === 'other') return { exact: false, text: 'Different from the stored WLP target. Compare them, then rate what happened for you.' };
    return { exact: false, text: 'You decide. A hint, a small spelling slip, or a natural alternative does not have to become an automatic fail.' };
  }

  function updateSelfCheckGuidance(item) {
    const copy = $('study-self-check-guidance');
    const box = $('study-self-check');
    if (!copy || !box) return;
    if (!currentAttempt?.targetShown) {
      copy.textContent = 'You decide. A hint, a small spelling slip, or a natural alternative does not have to become an automatic fail.';
      box.classList.remove('is-exact');
      return;
    }
    const guidance = selfCheckGuidance(item);
    if (responseMatch(item).kind === 'target-exact') {
      copy.replaceChildren();
      const lead = document.createElement('strong');
      lead.className = 'study-match-lead';
      lead.textContent = '✓ You got it!';
      copy.append(lead, document.createTextNode(' — exact WLP target match. Still choose the rating that reflects how independently it came to you.'));
    } else {
      copy.textContent = guidance.text;
    }
    box.classList.toggle('is-exact', guidance.exact);
  }

  function renderExperience() {
    stopStudyVoice();
    const item = sessionQueue[sessionIndex];
    if (!item) return finishSession();
    $('study-start-panel').hidden = true;
    $('study-finished').hidden = true;
    $('study-experience').hidden = false;
    $('study-experience-source').textContent = sourceLabel(lastSessionSpec?.mode || sourceMode);
    $('study-experience-progress').textContent = `${sessionIndex + 1} / ${sessionQueue.length}`;
    $('study-previous').hidden = sessionIndex <= 0;

    $('study-prompt-label').textContent = item.promptLabel || 'Situation';
    const title = clean(item.promptTitle);
    $('study-situation-title').hidden = !title;
    $('study-situation-title').textContent = title;
    $('study-situation-anchor').textContent = clean(item.promptText);
    $('study-response-question').textContent = item.question || 'What might you naturally say?';
    $('study-response-help').textContent = item.responseHelp || 'Multiple answers can be natural.';

    const attempt = activateAttempt(item);
    $('study-response').value = clean(attempt?.responseText);

    const need = clean(item.communicativeNeed);
    // V2 surfaces the useful Situation/Sense frame before retrieval instead of
    // hiding the core meaning behind a rescue button.
    renderPracticeFrame(item);
    $('study-show-need').hidden = true;
    $('study-need').textContent = need;
    $('study-need-block').hidden = true;
    renderHintState(item);

    $('study-target').textContent = clean(item.answerTarget || item.targetProfile?.practiceTarget || item.row?.Word) || `WID ${item.wordId}`;
    renderTargetLearning(item);
    const entryType = clean(item.meta?.entryType);
    $('study-target-type').hidden = !entryType;
    $('study-target-type').textContent = entryType ? `type: ${entryType === 'conversational frame' ? 'conv. frame' : entryType}` : '';
    $('study-response-note').hidden = true;
    $('study-response-note').textContent = '';
    $('study-answer-review').hidden = true;
    $('study-answer-text').textContent = '';
    $('study-answer-review-action').replaceChildren();

    document.querySelectorAll('[data-study-rating]').forEach(button => {
      const selected = button.dataset.studyRating === clean(attempt?.selfRating);
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-pressed', selected ? 'true' : 'false');
    });
    $('study-self-check-status').textContent = attempt?.selfRating
      ? `Recorded · self-check: ${ratingLabel(attempt.selfRating)}.`
      : 'Not rated yet · this attempt is still recorded.';

    $('study-open-card').dataset.wordId = item.wordId;
    $('study-next').textContent = sessionIndex === sessionQueue.length - 1 ? 'Finish Session' : 'Next Experience';

    const alternatives = revealAlternatives(item);
    $('study-alternatives').hidden = !alternatives.length;
    const hasRelatedAlternatives = alternatives.some(alt => alt.kind === 'related');
    $('study-alternatives-title').textContent = hasRelatedAlternatives ? 'Alternatives & related expressions' : 'Near alternatives';
    $('study-alternatives-note').hidden = !hasRelatedAlternatives;
    $('study-alternatives-note').textContent = hasRelatedAlternatives
      ? 'Nearby expressions from this card are useful for comparison, but they are not automatically verified as interchangeable in this exact context.'
      : '';
    $('study-alternative-list').innerHTML = alternatives.map(alt => {
      const note = clean(alt.note);
      return `<div class="study-alternative-item ${alt.kind === 'related' ? 'is-related' : 'is-linked'}"><strong>${escapeHtml(alt.expression)}</strong>${note ? `<p>${escapeHtml(note)}</p>` : ''}</div>`;
    }).join('');

    const targetShown = Boolean(attempt?.targetShown);
    $('study-target-reveal').hidden = !targetShown;
    if (targetShown) {
      const note = responseNote(item);
      $('study-response-note').hidden = !note;
      $('study-response-note').textContent = note;
      renderCurrentAnswerReview(item);
    }
    updateSelfCheckGuidance(item);

    $('study-experience').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  }


  function padDeck(value) {
    return String(Math.max(0, Number(value) || 0)).padStart(3, '0');
  }

  function cardHrefForRow(row) {
    const deck = Number(row?.['Batch #']) || 0;
    const wordId = clean(row?.WordID);
    return deck && wordId
      ? `./flashcards/wlp/batch.html?batch=${encodeURIComponent(padDeck(deck))}&wordid=${encodeURIComponent(wordId)}&solo=1`
      : './deck-browser.html';
  }

  function exactHeadwordRows(answer) {
    const normalized = normalizeAnswer(answer);
    if (!normalized) return [];
    return rows.filter(row => {
      const profile = targetProfile(row);
      return normalizeAnswer(row?.Word) === normalized || (profile.accepted || []).some(value => normalizeAnswer(value) === normalized);
    });
  }

  function searchHrefFor(answer) {
    const query = clean(answer);
    return `./global-search.html?q=${encodeURIComponent(query)}&return=${encodeURIComponent('study-hub.html')}`;
  }

  function deckHref(deck) {
    const value = Number(deck) || 0;
    return value ? `./flashcards/wlp/batch.html?batch=${encodeURIComponent(padDeck(value))}` : './deck-browser.html';
  }

  function renderFinishedDeckLinks() {
    const decks = [];
    const seen = new Set();
    sessionQueue.forEach(item => {
      const deck = Number(item.row?.['Batch #']) || 0;
      if (!deck || seen.has(deck)) return;
      seen.add(deck);
      decks.push(deck);
    });
    const holder = $('study-finished-deck-links');
    holder.replaceChildren();
    if (!decks.length) {
      $('study-finished-decks').hidden = true;
      return;
    }
    $('study-finished-decks').hidden = false;
    $('study-finished-decks-copy').textContent = decks.length === 1
      ? 'Go straight to the deck you just practiced.'
      : 'Open any deck that appeared in this session — no need to choose it again.';
    decks.forEach((deck, index) => {
      const link = document.createElement('a');
      link.href = deckHref(deck);
      link.textContent = decks.length === 1 ? `Study WLP${padDeck(deck)}` : `WLP${padDeck(deck)}`;
      if (decks.length === 1 || index === 0) link.classList.add('is-primary');
      holder.append(link);
    });
  }

  function ratingLabel(rating) {
    return ({ 'got-it': 'Got it', almost: 'Almost', 'not-yet': 'Not yet', 'no-idea': 'No idea' })[rating] || 'Not rated';
  }

  function matchLabel(attempt) {
    const kind = clean(attempt?.autoMatch);
    if (kind === 'target-exact') return 'Matches target · exact form';
    if (kind === 'target-contained') return 'Includes the WLP target';
    if (kind === 'alternative') return attempt?.matchedAlternative ? `Linked alternative · ${attempt.matchedAlternative}` : 'Linked alternative';
    if (kind === 'related') return attempt?.matchedAlternative ? `Related expression · ${attempt.matchedAlternative}` : 'Related expression';
    if (kind === 'near-target') return 'Very close to target form';
    if (kind === 'other') return 'Different from stored target';
    return 'No typed answer';
  }

  function appendAnswerAction(container, answer, compact = false) {
    container.replaceChildren();
    const value = clean(answer);
    if (!value) return;
    const matches = exactHeadwordRows(value);
    if (matches.length === 1) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.quickCardWordId = clean(matches[0].WordID);
      button.textContent = compact ? 'Open answer card' : 'Check answer card';
      container.append(button);
      return;
    }
    const link = document.createElement('a');
    link.href = searchHrefFor(value);
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = matches.length > 1 ? 'Search matching cards ↗' : 'Search WLP ↗';
    container.append(link);
  }

  function renderCurrentAnswerReview(item) {
    const answer = clean($('study-response').value);
    if (!answer) {
      $('study-answer-review').hidden = true;
      $('study-answer-text').textContent = '';
      $('study-answer-review-action').replaceChildren();
      return;
    }
    $('study-answer-review').hidden = false;
    $('study-answer-text').textContent = answer;
    appendAnswerAction($('study-answer-review-action'), answer);
  }

  function quickCardField(label, value) {
    const text = clean(value);
    if (!text) return null;
    const field = document.createElement('div');
    field.className = 'study-quick-card-field';
    const title = document.createElement('span');
    title.textContent = label;
    const copy = document.createElement('p');
    copy.textContent = text;
    field.append(title, copy);
    return field;
  }

  function openQuickCard(wordId) {
    const row = rowByWordId.get(clean(wordId));
    if (!row) return;
    const meta = metadataFor(clean(wordId)) || {};
    $('study-quick-card-title').textContent = clean(row.Word) || `WID ${wordId}`;
    const deck = Number(row['Batch #']) || 0;
    $('study-quick-card-location').textContent = `${deck ? `WLP${padDeck(deck)} · ` : ''}WID${clean(row.WordID)}`;
    const metaBits = [clean(row.IPA), clean(row['Part of Speech']), clean(meta.entryType) ? `type: ${meta.entryType}` : ''].filter(Boolean);
    $('study-quick-card-meta').textContent = metaBits.join(' · ');
    const fields = [
      quickCardField('Definition', row.Definition),
      quickCardField('Synonyms', row['Synonym(s)']),
      quickCardField('Example', row['Example Sentence']),
      quickCardField('Notes', row['Note(s)']),
      quickCardField('Sense Hook', meta.senseHook),
      quickCardField('Memory Hook', meta.memoryHook)
    ].filter(Boolean);
    $('study-quick-card-fields').replaceChildren(...fields);
    $('study-quick-card-full').href = cardHrefForRow(row);
    $('study-quick-card-modal').hidden = false;
    document.body.classList.add('study-quick-card-open');
    setTimeout(() => $('study-quick-card-close').focus({ preventScroll: true }), 0);
  }

  function closeQuickCard() {
    $('study-quick-card-modal').hidden = true;
    document.body.classList.remove('study-quick-card-open');
  }

  function buildSessionRatingEditor(item, attempt) {
    const policy = historyRatingEditPolicy(currentSessionId, item.wordId, attempt);
    if (!policy.editable) return null;
    const eventId = clean(attempt?.eventId);
    const wrap = document.createElement('div');
    wrap.className = 'study-session-rating-edit';
    const title = document.createElement('span');
    title.textContent = clean(attempt?.selfRating) ? 'Change rating' : 'Rate this attempt';
    const options = document.createElement('div');
    options.className = 'study-session-rating-edit-options';
    ['got-it', 'almost', 'not-yet', 'no-idea'].forEach(value => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.studyHistoryRating = value;
      button.dataset.studyqSessionId = currentSessionId;
      button.dataset.studyqEventId = eventId;
      button.textContent = ratingLabel(value);
      const selected = clean(attempt?.selfRating) === value;
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-pressed', selected ? 'true' : 'false');
      options.append(button);
    });
    const note = document.createElement('small');
    note.textContent = historyRatingNotice.get(eventId) || (
      policy.reason === 'unrated'
        ? 'This attempt was left unrated, so you can fill it in even if the session is older.'
        : policy.reason === 'filled-this-view'
          ? 'Saved. You can still adjust it while this session review stays open.'
          : 'This is the latest Standard Practice attempt for this card, so its rating can be corrected.'
    );
    wrap.append(title, options, note);
    return wrap;
  }

  function renderSessionReview() {
    const list = $('study-session-review-list');
    list.replaceChildren();
    sessionQueue.forEach((item, index) => {
      const attempt = sessionAttempts[index] || {};
      const article = document.createElement('article');
      article.className = 'study-session-review-item';

      const top = document.createElement('div');
      top.className = 'study-session-review-top';
      const idx = document.createElement('span');
      idx.className = 'study-session-review-index';
      idx.textContent = `${index + 1} · ${item.promptLabel || item.kind || 'Experience'}`;
      const rating = document.createElement('span');
      rating.className = 'study-session-review-rating';
      if (['got-it', 'almost', 'not-yet', 'no-idea'].includes(clean(attempt.selfRating))) {
        rating.classList.add(`is-${clean(attempt.selfRating)}`);
      }
      rating.textContent = ratingLabel(attempt.selfRating);
      top.append(idx, rating);

      const prompt = document.createElement('p');
      prompt.className = 'study-session-review-prompt';
      prompt.textContent = clean(item.promptText) || 'Prompt not available.';

      const target = document.createElement('div');
      target.className = 'study-session-review-target';
      const targetWord = document.createElement('strong');
      targetWord.textContent = clean(item.answerTarget || item.targetProfile?.practiceTarget || item.row?.Word) || `WID ${item.wordId}`;
      const targetButton = document.createElement('button');
      targetButton.type = 'button';
      targetButton.dataset.quickCardWordId = item.wordId;
      targetButton.textContent = 'Open Card';
      target.append(targetWord, targetButton);

      const answerBox = document.createElement('div');
      answerBox.className = 'study-session-review-answer';
      const answerLabel = document.createElement('span');
      answerLabel.textContent = 'Your answer';
      const answerRow = document.createElement('div');
      answerRow.className = 'study-session-review-answer-row';
      const answerText = document.createElement('p');
      answerText.textContent = clean(attempt.responseText) || '—';
      const answerActions = document.createElement('div');
      answerActions.className = 'study-session-review-answer-actions';
      appendAnswerAction(answerActions, attempt.responseText, true);
      answerRow.append(answerText, answerActions);
      const match = document.createElement('div');
      match.className = 'study-session-review-match';
      const hintCount = Number(attempt.hintCount) || 0;
      if (clean(attempt?.autoMatch) === 'target-exact') {
        const matched = document.createElement('strong');
        matched.className = 'study-session-review-match-hit';
        matched.textContent = '✓ Matches target';
        match.append(matched, document.createTextNode(` · exact form${hintCount ? ` · ${hintCount} hint${hintCount === 1 ? '' : 's'}` : ''}`));
      } else {
        match.textContent = `${matchLabel(attempt)}${hintCount ? ` · ${hintCount} hint${hintCount === 1 ? '' : 's'}` : ''}`;
      }
      answerBox.append(answerLabel, answerRow, match);

      article.append(top, prompt, target, answerBox);
      const ratingEditor = buildSessionRatingEditor(item, attempt);
      if (ratingEditor) article.append(ratingEditor);
      list.append(article);
    });
    $('study-session-review').hidden = !sessionQueue.length;
  }

  function showTarget() {
    const item = sessionQueue[sessionIndex];
    if (!item) return;
    if (currentAttempt?.targetShown) {
      $('study-target-reveal').hidden = false;
      $('study-target-reveal').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      return;
    }
    snapshotResponse(item);
    if (currentAttempt) {
      currentAttempt.targetShown = true;
      currentAttempt.targetShownAt = new Date().toISOString();
      persistAttempt(currentAttempt, false);
      if (g4JournalSessionBound) g4QueueDraftCheckpoint();
    }
    const note = responseNote(item);
    $('study-response-note').hidden = !note;
    $('study-response-note').textContent = note;
    renderCurrentAnswerReview(item);
    updateSelfCheckGuidance(item);
    $('study-target-reveal').hidden = false;
    $('study-target-reveal').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function saveCurrentAttempt(completed = false) {
    const item = sessionQueue[sessionIndex];
    if (!currentAttempt || !item) return;
    snapshotResponse(item);
    currentAttempt.elapsedMs = Math.max(0, (Number(currentAttempt._elapsedBaseMs) || 0) + Date.now() - (currentAttempt._visitStartedMs || Date.now()));
    persistAttempt(currentAttempt, completed);
  }

  // Native G3-B Journal candidate-first save; no Cloud send or ACK here.
  // A driver must prove both atomic Journal durability and verified projection
  // before the WLP Study Hub is permitted to change cards or end a session.
  async function g4CommitBeforeTransition(status = 'incomplete') {
    if (!g4NativeActive() || g4Saving || g4Held) return {ok:false, reason:'unavailable-or-held'};
    const attempted = attemptedSessionSlices();
    if (!attempted.queue.length) return {ok:false, reason:'no-activity'};
    const source = studyContextApi?.getContext?.(currentStudyContextId);
    if (source?.sessionRef?.sessionId !== currentSessionId)
      return {ok:false, reason:'Context/Session owner mismatch'};
    const record = g4BuildExistingSessionRecord({status,queue:attempted.queue,
      attempts:attempted.attempts,plannedCount:currentSessionPlannedCount || sessionQueue.length});
    if (status === 'incomplete') record.endedAt = '';
    const progressIds = record.wordIds.map(clean);
    const total = Math.max(progressIds.length,Number(record.plannedExperienceCount)||0);
    const last = progressIds[progressIds.length-1] || '';
    const lastIndex = last ? Math.max(0,sessionQueue.findIndex(e=>clean(e.wordId)===last)) : sessionIndex;
    const context = {...source, status:status === 'completed'?'completed':'incomplete',
      lastMeaningfulAt:new Date().toISOString(),
      progress:{currentIndex:lastIndex,currentWordId:last,completedWordIds:status==='completed'?[]:progressIds,
        completedCount:progressIds.length,totalCount:total},
      sessionRef:{type:'standard',sessionId:currentSessionId}};
    const snapshot = JSON.parse(JSON.stringify({context,session:record,
      contextId:currentStudyContextId,sessionId:currentSessionId}));
    const next = $('study-next'),prev = $('study-previous');
    const beforeNext = !!next?.disabled,beforePrev = !!prev?.disabled;
    let journalCommitConfirmed = false;
    g4Saving = true;
    if(next)next.disabled = true;
    if(prev)prev.disabled = true;
    try {
      // Typed work must finish its own durable draft checkpoint before a
      // canonical candidate is committed. Neither path uses pagehide.
      await g4FlushDraftCheckpoint();
      const saved = await g4NativeDriver.commit(snapshot);
      if (!(saved?.durable === true && saved?.projected === true && saved?.status === 'pending')) {
        g4Hold('durable/projection not verified: '+String(saved?.status||'unknown'));
        return {ok:false,reason:'journal-or-projection-hold'};
      }
      journalCommitConfirmed = true;
      // Only a terminal result permits changing set / beginning another Session.
      const committedItem=sessionQueue[sessionIndex];
      if (committedItem && currentAttempt) {
        await g4NativeDriver.clearCommittedDraft({contextId:currentStudyContextId,
          sessionId:currentSessionId,wordId:clean(committedItem.wordId),
          eventId:clean(currentAttempt.eventId)},saved);
      }
      if(status==='completed'||status==='ended-early')g4SessionTerminalSaved=true;
      g4ForegroundSync?.journalCommitted();
      return {ok:true,actionId:saved.actionId};
    } catch(error) {
      g4Hold((journalCommitConfirmed ? 'Journal was committed but draft cleanup failed; DO NOT RECOMMIT: ' : 'commit result unresolved; DO NOT RETRY: ')+String(error?.message||error));
      return {ok:false,reason:'commit-exception'};
    } finally {
      g4Saving = false;
      if(next)next.disabled = g4Held || beforeNext;
      if(prev)prev.disabled = g4Held || beforePrev;
    }
  }

  // Remote Continue is a separate Writer. Complete pair persists synchronously
  // through E7b's existing account-scoped Overlay, and its already-proven
  // Remote Revision Journal stages the pending mutation asynchronously.
  // An unresolved result must HOLD without advancing a card or invoking Legacy.
  async function g4CommitRemoteBeforeTransition(status='incomplete') {
    if(!g4RemoteSessionBound || g4Held || g4Saving || !g4ReceivedResume || !currentStudyContextId)
      return {ok:false,reason:'remote-not-active-or-save-pending'};
    g4Saving=true;
    const next=$('study-next'),prev=$('study-previous');
    const priorNextDisabled=!!next?.disabled,priorPrevDisabled=!!prev?.disabled;
    if(next)next.disabled=true;
    if(prev)prev.disabled=true;
    try {
      const existing=g4ReceivedResume.open(currentStudyContextId);
      if(existing.sessionId!==currentSessionId)throw Error('Remote session identity changed');
      const attempted=attemptedSessionSlices();
      if(!attempted.queue.length)throw Error('No activity to save');
      const record=g4BuildExistingSessionRecord({status,queue:attempted.queue,
        attempts:attempted.attempts,plannedCount:currentSessionPlannedCount||sessionQueue.length});
      if(status==='incomplete')record.endedAt='';
      const ids=record.wordIds.map(clean),last=ids[ids.length-1]||'';
      const index=last?Math.max(0,sessionQueue.findIndex(e=>clean(e.wordId)===last)):sessionIndex;
      const context={...existing.context,
        status:status==='completed'?'completed':'incomplete',
        lastMeaningfulAt:new Date().toISOString(),
        progress:{currentIndex:index,currentWordId:last,
          completedWordIds:status==='completed'?[]:ids,completedCount:ids.length,
          totalCount:Math.max(ids.length,Number(record.plannedExperienceCount)||0)},
        sessionRef:{type:'standard',sessionId:currentSessionId}};
      const result=await g4ReceivedResume.save({contextId:currentStudyContextId,
        session:record,contextPatch:context});
      if(result?.saved!==true || result?.durable!==true)
        throw Error('Remote IndexedDB revision not confirmed');
      if(status==='completed'||status==='ended-early')g4SessionTerminalSaved=true;
      g4ForegroundSync?.journalCommitted();
      return {ok:true,localRevision:result.localRevision,actionId:result.actionId};
    }catch(error){g4Hold('Remote revision not confirmed; DO NOT RETRY: '+
      String(error?.message||error));return {ok:false,reason:'remote-save-hold'};}
    finally{
      g4Saving=false;
      if(next)next.disabled=g4Held||priorNextDisabled;
      if(prev)prev.disabled=g4Held||priorPrevDisabled;
    }
  }

  function previousExperience() {
    if(g4RemoteSessionBound){
      if(g4Held || g4Saving || sessionIndex<=0)return;
      const item=sessionQueue[sessionIndex];if(item)snapshotResponse(item);
      void g4CommitRemoteBeforeTransition('incomplete').then(result=>{
        if(result.ok){sessionIndex--;renderExperience();}
      });
      return;
    }
    if (g4JournalSessionBound) {
      if (g4Held || g4Saving || sessionIndex <= 0) return;
      const item = sessionQueue[sessionIndex]; if(item) snapshotResponse(item);
      void g4CommitBeforeTransition('incomplete').then(result=>{
        if(result.ok){sessionIndex--;renderExperience();}
      });
      return;
    }
    if (sessionIndex <= 0) return;
    saveCurrentAttempt(false);
    updateStandardStudyContext('active');
    sessionIndex--;
    renderExperience();
  }

  function nextExperience() {
    if(g4RemoteSessionBound){
      if(g4Held || g4Saving)return;
      const item=sessionQueue[sessionIndex];if(item)snapshotResponse(item);
      const last=sessionIndex>=sessionQueue.length-1;
      void g4CommitRemoteBeforeTransition(last?'completed':'incomplete').then(result=>{
        if(!result.ok)return;
        if(last)finishSession(false);else{sessionIndex++;renderExperience();}
      });
      return;
    }
    if (g4JournalSessionBound) {
      if(g4Held || g4Saving) return;
      const item=sessionQueue[sessionIndex];if(item)snapshotResponse(item);
      const last=sessionIndex>=sessionQueue.length-1;
      void g4CommitBeforeTransition(last?'completed':'incomplete').then(result=>{
        if(!result.ok)return;
        if(last)finishSession(false);
        else {sessionIndex++;renderExperience();}
      });
      return;
    }
    saveCurrentAttempt(true);
    updateStandardStudyContext('active');
    if (sessionIndex >= sessionQueue.length - 1) return finishSession(false);
    sessionIndex++;
    renderExperience();
  }

  function finishSession(finalize = true) {
    if(g4RemoteSessionBound && finalize){
      if(g4Held || g4Saving)return;
      const item=sessionQueue[sessionIndex];if(item)snapshotResponse(item);
      void g4CommitRemoteBeforeTransition('completed').then(result=>{
        if(result.ok)finishSession(false);
      });
      return;
    }
    if (g4JournalSessionBound && finalize) {
      if(g4Held || g4Saving)return;
      const item=sessionQueue[sessionIndex];if(item)snapshotResponse(item);
      void g4CommitBeforeTransition('completed').then(result=>{
        if(result.ok)finishSession(false);
      });
      return;
    }
    if (finalize) finalizeCurrentAttempt();
    $('study-experience').hidden = true;
    $('study-start-panel').hidden = true;
    $('study-finished').hidden = false;
    $('study-finished').querySelector('h2').textContent = 'You finished this set.';
    $('study-finished-copy').textContent = `You worked through ${sessionQueue.length} ${sessionQueue.length === 1 ? 'experience' : 'experiences'} from ${sourceLabel(lastSessionSpec?.mode || sourceMode)}.`;
    const counts = ratingCounts(sessionAttempts);
    const summary = sessionRatingSummary(counts);
    const record = persistCurrentSession({ status: 'completed' });
    $('study-finished-summary').hidden = false;
    setNumericEmphasis($('study-finished-summary'), `${summary || 'No self-check ratings'}${record ? ` · ${record.hintCount} hints used` : ''}. ${g4RemoteSessionBound ? 'Remote revision staged in local Journal; Cloud ACK pending.' : 'Saved in Standard Practice history.'}`);
    renderFinishedDeckLinks();
    renderSessionReview();
    renderRecentSessions();
    $('study-finished').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function closeEndSessionDialog() {
    const modal = $('study-end-session-modal');
    if (!modal) return;
    modal.hidden = true;
    document.body.classList.remove('study-end-session-open');
  }

  function openEndSessionDialog() {
    if (viewingSavedSession || !sessionQueue.length) return;
    const item = sessionQueue[sessionIndex];
    if (item && currentAttempt) snapshotResponse(item);
    const attempted = attemptedSessionSlices();
    const count = attempted.queue.length;
    const planned = currentSessionPlannedCount || sessionQueue.length;
    const copy = $('study-end-session-copy');
    if (copy) {
      copy.textContent = count
        ? `${count} of ${planned} experiences have activity. End now and save that work as a partial session?`
        : 'No experience has activity yet. You can end now without saving a session.';
    }
    const save = $('study-end-session-save');
    if (save) save.textContent = count ? `End & save ${count}/${planned}` : 'End session';
    $('study-end-session-modal').hidden = false;
    document.body.classList.add('study-end-session-open');
  }

  function endSessionEarly() {
    if(g4RemoteSessionBound){
      if(g4Held || g4Saving)return;
      const item=sessionQueue[sessionIndex];if(item)snapshotResponse(item);
      const attempted=attemptedSessionSlices();
      if(!attempted.queue.length)return;
      void g4CommitRemoteBeforeTransition('ended-early').then(result=>{
        if(!result.ok)return;
        sessionQueue=attempted.queue;sessionAttempts=attempted.attempts;
        sessionIndex=Math.max(0,sessionQueue.length-1);currentAttempt=sessionAttempts[sessionIndex]||null;
        closeEndSessionDialog();
        $('study-experience').hidden=true;$('study-start-panel').hidden=true;$('study-finished').hidden=false;
        $('study-finished').querySelector('h2').textContent='Session ended.';
        $('study-finished-copy').textContent='Partial Session staged in local Journal; Cloud ACK pending.';
        setNumericEmphasis($('study-finished-summary'),'Local Remote Revision staged; Cloud ACK pending.');
        $('study-finished-summary').hidden=false;
        renderFinishedDeckLinks();renderSessionReview();renderRecentSessions();
      });
      return;
    }
    if (g4JournalSessionBound) {
      if(g4Held || g4Saving || !g4NativeActive())return;
      const item=sessionQueue[sessionIndex];if(item)snapshotResponse(item);
      const attempted=attemptedSessionSlices();
      const count=attempted.queue.length;
      const planned=currentSessionPlannedCount||sessionQueue.length;
      if(!count){$('study-end-session-copy').textContent='No activity yet. Continue before saving.';return;}
      const button=$('study-end-session-save');if(button)button.disabled=true;
      void g4CommitBeforeTransition('ended-early').then(result=>{
        if(!result.ok)return;
        sessionQueue=attempted.queue;sessionAttempts=attempted.attempts;
        sessionIndex=Math.max(0,sessionQueue.length-1);currentAttempt=sessionAttempts[sessionIndex]||null;
        closeEndSessionDialog();
        $('study-experience').hidden=true;$('study-start-panel').hidden=true;$('study-finished').hidden=false;
        $('study-finished').querySelector('h2').textContent='Session ended.';
        $('study-finished-copy').textContent=`You worked through ${count} of ${planned} experiences from ${sourceLabel(lastSessionSpec?.mode||sourceMode)}.`;
        $('study-finished-summary').hidden=false;
        setNumericEmphasis($('study-finished-summary'),'Partial session durably saved in local Journal.');
        renderFinishedDeckLinks();renderSessionReview();renderRecentSessions();
      }).finally(()=>{if(button)button.disabled=g4Held;});
      return;
    }
    if (viewingSavedSession) return closeEndSessionDialog();
    const item = sessionQueue[sessionIndex];
    if (item && currentAttempt) {
      snapshotResponse(item);
      if (attemptHasActivity(currentAttempt)) persistAttempt(currentAttempt, true);
    }
    const attempted = attemptedSessionSlices();
    const planned = currentSessionPlannedCount || sessionQueue.length;
    closeEndSessionDialog();

    if (!attempted.queue.length) {
      if (studyContextApi && currentStudyContextId) studyContextApi.discardContext(currentStudyContextId);
      currentStudyContextId = '';
      $('study-experience').hidden = true;
      $('study-finished').hidden = true;
      $('study-start-panel').hidden = false;
      renderRecentSessions();
      document.querySelector('.study-hub-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }

    sessionQueue = attempted.queue;
    sessionAttempts = attempted.attempts;
    sessionIndex = Math.max(0, sessionQueue.length - 1);
    currentAttempt = sessionAttempts[sessionIndex] || null;
    const record = persistCurrentSession({ status: 'ended-early', queue: sessionQueue, attempts: sessionAttempts, plannedCount: planned });
    $('study-experience').hidden = true;
    $('study-start-panel').hidden = true;
    $('study-finished').hidden = false;
    $('study-finished').querySelector('h2').textContent = 'Session ended.';
    $('study-finished-copy').textContent = `You worked through ${sessionQueue.length} of ${planned} experiences from ${sourceLabel(lastSessionSpec?.mode || sourceMode)}.`;
    const summary = sessionRatingSummary(ratingCounts(sessionAttempts));
    $('study-finished-summary').hidden = false;
    setNumericEmphasis($('study-finished-summary'), `${summary || 'No self-check ratings'}${record ? ` · ${record.hintCount} hints used` : ''}. Partial session saved on this browser.`);
    renderFinishedDeckLinks();
    renderSessionReview();
    renderRecentSessions();
    $('study-finished').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function autosavePartialSessionOnLeave() {
    // pagehide cannot safely await an atomic Journal transaction. No legacy fallback.
    if (g4JournalSessionBound || g4RemoteSessionBound) return;
    if (viewingSavedSession || !currentSessionId || !$('study-experience') || $('study-experience').hidden) return;
    const item = sessionQueue[sessionIndex];
    if (item && currentAttempt) {
      snapshotResponse(item);
      if (attemptHasActivity(currentAttempt)) persistAttempt(currentAttempt, false);
    }
    const attempted = attemptedSessionSlices();
    if (!attempted.queue.length) {
      if (studyContextApi && currentStudyContextId) studyContextApi.discardContext(currentStudyContextId);
      currentStudyContextId = '';
      return;
    }
    persistCurrentSession({
      status: 'incomplete',
      queue: attempted.queue,
      attempts: attempted.attempts,
      plannedCount: currentSessionPlannedCount || sessionQueue.length
    });
  }

  // SOURCE OFF: an existing E7a Mirror can propose exactly one NEW Session
  // for the existing G4 Journal. This does not authorize Cloud transport.
  async function verifyE7aG4Start(intendedQueue,sessionId) {
    if(!g4E7aNewSessionPilot) return null;
    if(!window.WLPStage7G4ReleasePolicy?.isExistingE7aPilotAccount?.(g4E7aLease?.identityNow?.()?.accountId))
      throw Error('existing-E7a pilot account changed or was never approved');
    const owner=window.WLPG4StandardOwnerReadOnly,gate=window.WLPStage7E7aSessionOwnerGate;
    if(!owner?.inspectNewSession||!owner?.inspectEnrolledStart||
       !gate?.inspectReadOnly||!gate?.decideNewSession||!g4E7aLease)
      throw Error('existing-E7a Session owner modules missing');
    if(readStudySessions().some(s=>clean(s?.sessionId)===sessionId))
      throw Error('Session ID already exists in legacy history');
    for(const key of ['WLP Canonical Standard Practice Pending V1',
                       'WLP Canonical Standard Session Pending V1']){
      const raw=localStorage.getItem(key);
      if(raw!==null){let records;try{records=JSON.parse(raw);}catch(_){throw Error('legacy pending queue malformed');}
        if(!Array.isArray(records)||records.length)throw Error('legacy pending queue not empty');}
    }
    const studyRows=intendedQueue.map(item=>rowByWordId.get(clean(item.wordId)));
    if(studyRows.some(row=>!row)) throw Error('selected TSV row missing');
    const proof=await gate.inspectReadOnly({indexedDB:window.indexedDB,
      storage:localStorage,boundary:window.WLPG4LibraryBoundary,studyRows,cryptoImpl:crypto});
    const read=await owner.inspectNewSession({indexedDB:window.indexedDB,sessionId});
    const live=await g4E7aLease.verifyIdentity();
    const decision=gate.decideNewSession({buildApproved:true,route:g4E7aRoute,
      identity:live,proof,sessionId,existingSession:false,
      legacyPendingCount:await window.WLPG4AccountLocalWriterBridgeSOURCEOFF.readExistingOutbox(indexedDB),
      ownerRead:read,sessionOwner:null});
    if(decision?.writer!=='g4-journal-candidate'||decision?.cloudWriteAuthorized!==false)
      throw Error('unverified existing-E7a Session writer decision');
    return {decision,proof};
  }

  async function startSession() {
    if (g4StartBusy) return;
    // A second Start must never silently abandon a still-active/held G4
    // Session or its typed draft, regardless of which button invokes it.
    if (!g4MayReplaceSession()) {
      g4Hold('previous G4 Session is not durably ended; End & save first');
      return;
    }
    if (G4_LOCAL_STANDARD_RELEASE_APPROVED && document.body.classList.contains('wlp-ai-study-mode')) {
      g4Hold('Limited pilot supports Standard only; AI Writer not approved'); return;
    }
    if (G4_STANDARD_JOURNAL_SOURCE_ENABLED && !g4WriterConfigured()) {
      g4Hold('authenticated Journal writer missing; legacy fallback forbidden');
      return;
    }
    // For an approved writer, require a fresh JWT/Authority start proof before
    // allocating a new Session or local Study Context. Never activate by URL.
    if (g4WriterConfigured()) {
      g4StartBusy=true;
      const button=$('study-start');if(button)button.disabled=true;
      try {
        if(!g4DriverValid())throw Error('verified local-only Journal driver invalid');
        const proof=await g4NativeDriver.refreshStartProof();
        if(proof?.ready!==true||g4NativeDriver.ready!==true)
          throw Error('authenticated start proof unavailable');
      }catch(error){g4Hold('start blocked: '+String(error?.message||error));return;}
      finally{g4StartBusy=false;if(button)button.disabled=false;}
    }
    updateEligibility();
    if (!currentPool.length) return;
    const size = Number($('study-session-size').value) || 10;
    lastSessionSpec = {
      mode: sourceMode,
      coverage: coverageMode,
      deck: clampDeck($('study-deck').value),
      rangeStart: clampDeck($('study-range-start').value),
      rangeEnd: clampDeck($('study-range-end').value),
      size
    };
    const intendedQueue = buildQueue(currentPool, size, sourceMode);
    if (g4WriterConfigured()) {
      // built-set cannot currently pass the original G3 wire and Journal.
      // Do not call ensureTemporaryStudySetBuild() or allocate any Session.
      const source = sourceMode === 'study-set' ? {sourceType:'built-set',source:{wordIds:intendedQueue.map(item=>clean(item.wordId))}}
        : standardStudyContextSource(sourceMode, intendedQueue);
      if(!g4NativeDriver.supportsSource(source)) {
        g4Hold('this source is not supported by the verified E7b paired wire');
        return;
      }
    }
    // Allocate the ID before a Context exists; the durable Journal must
    // prove it is unowned. A HOLD does not start or save a legacy Session.
    const proposedSessionId=g4E7aNewSessionPilot ? makeEventId().replace(/^studyq-/, 'studyq-session-') : '';
    if(g4E7aNewSessionPilot){
      g4StartBusy=true;const b=$('study-start');if(b)b.disabled=true;
      try { g4E7aStartReceipt=await verifyE7aG4Start(intendedQueue,proposedSessionId); }
      catch(error){g4E7aStartReceipt=null;g4StartBusy=false;if(b)b.disabled=false;
        g4Hold('existing-E7a pre-start: '+String(error?.message||error));return;}
      // Keep the Start button locked until durable enrollment is read back.
      // Never allow another Start to reassign this Session in between.
    }
    sessionQueue = intendedQueue;
    currentSessionPlannedCount = sessionQueue.length;
    sessionIndex = 0;
    sessionAttempts = [];
    currentAttempt = null;
    viewingSavedSession = false;
    currentSessionId = g4E7aNewSessionPilot ? proposedSessionId : makeEventId().replace(/^studyq-/, 'studyq-session-');
    currentSessionStartedAt = new Date().toISOString();
    g4JournalSessionBound = g4WriterConfigured();
    g4RemoteSessionBound = false;
    g4Held = false;g4Saving = false;g4SessionTerminalSaved=false;
    const created = await startStandardStudyContext();
    if(g4E7aNewSessionPilot){g4StartBusy=false;const b=$('study-start');if(b)b.disabled=false;}
    if(g4JournalSessionBound && (!created || g4Held)) {
      g4Hold('Context start could not be verified');
      return; // No answer UI on HOLD.
    }
    renderExperience();
  }

  function restoreSessionSpecAndRestart() {
    if (!lastSessionSpec) return startSession();
    sourceMode = lastSessionSpec.mode;
    coverageMode = lastSessionSpec.coverage || 'all';
    $('study-deck').value = lastSessionSpec.deck;
    $('study-range-start').value = lastSessionSpec.rangeStart;
    $('study-range-end').value = lastSessionSpec.rangeEnd;
    $('study-session-size').value = String(lastSessionSpec.size);
    setCoverageMode(coverageMode);
    setSourceMode(sourceMode);
    startSession();
  }

  function changeSet() {
    if(!g4MayReplaceSession()){ 
      g4Hold('previous Journal/Remote Session is not durably ended; End & save first');
      return;
    }
    if(g4RemoteSessionBound && (g4Held || !$('study-experience').hidden)) {
      g4Hold('Received Standard Session is still active; End & save before changing sets');
      return;
    }
    if (g4JournalSessionBound && (g4Held || !$('study-experience').hidden)) {
      g4Hold('cannot change sets during unverified Journal-owned Session');
      return;
    }
    g4JournalSessionBound = false;
    g4RemoteSessionBound = false;
    historyRatingEditGrace.clear();
    historyRatingNotice.clear();
    viewingSavedSession = false;
    $('study-finished').hidden = true;
    $('study-finished-decks').hidden = true;
    $('study-experience').hidden = true;
    $('study-start-panel').hidden = false;
    renderRecentSessions();
    document.querySelector('.study-hub-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function hideStudyVoiceHelp() {
    const help = $('study-response-voice-help');
    if (!help) return;
    help.hidden = true;
    help.innerHTML = '';
  }

  function studyVoiceBrowserName() {
    if (STUDYQ_IS_IOS_SAFARI) return 'Safari';
    if (STUDYQ_IS_IOS_CHROME) return 'Chrome';
    if (/Brave/i.test(STUDYQ_UA)) return 'Brave';
    if (/FxiOS|Firefox/i.test(STUDYQ_UA)) return 'Firefox';
    return 'this browser';
  }

  function showStudyVoiceHelp(message, permission = false, errorCode = '') {
    const help = $('study-response-voice-help');
    if (!help) return;
    if (permission) {
      const browser = studyVoiceBrowserName();
      const code = clean(errorCode);
      if (STUDYQ_IS_IOS_SAFARI) {
        const micLine = studyVoiceMicPrimed
          ? 'Safari was able to access the microphone, but its speech-recognition service still did not start.'
          : 'Safari could not start voice input. This does not always mean the site microphone setting is wrong.';
        help.innerHTML = `<strong>Voice input could not start in Safari.</strong><br>${micLine}${code ? ` <span class="study-voice-error-code">(${code})</span>` : ''}<br><br>Check Safari’s Page Menu → … → Website Settings → Microphone → Ask or Allow. Also check iPhone Settings → General → Keyboard → Enable Dictation.<br><br>If those are already enabled and it still fails, this can be Safari/WebKit speech-recognition behavior rather than your WLP setting. Chrome can be used for Practice voice input for now.<br><button type="button">Dismiss</button>`;
      } else if (STUDYQ_IS_IOS_CHROME) {
        help.innerHTML = `<strong>Voice input could not start in Chrome.</strong>${code ? ` <span class="study-voice-error-code">(${code})</span>` : ''}<br>Check the site microphone prompt/permission and iPhone Settings → Apps → Chrome → Microphone. Then try Speak answer again.<br><button type="button">Dismiss</button>`;
      } else {
        help.innerHTML = `<strong>Voice input could not start in ${browser}.</strong>${code ? ` <span class="study-voice-error-code">(${code})</span>` : ''}<br>Check this browser’s microphone and speech-recognition permissions, then try again.<br><button type="button">Dismiss</button>`;
      }
      help.querySelector('button')?.addEventListener('click', hideStudyVoiceHelp);
    } else {
      help.textContent = message || 'Voice input could not hear that. Try again.';
    }
    help.hidden = false;
  }

  async function primeSafariMicrophone() {
    studyVoiceMicPrimed = false;
    if (!STUDYQ_IS_IOS_SAFARI || !navigator.mediaDevices?.getUserMedia) return { ok: true };
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      studyVoiceMicPrimed = true;
      stream.getTracks().forEach(track => track.stop());
      await new Promise(resolve => setTimeout(resolve, 220));
      return { ok: true };
    } catch (error) {
      return { ok: false, error };
    }
  }

  function setStudyVoiceListening(listening) {
    studyVoiceListening = Boolean(listening);
    if (!studyVoiceListening && studyVoiceTimeout) {
      clearTimeout(studyVoiceTimeout);
      studyVoiceTimeout = 0;
    }
    const button = $('study-response-voice');
    if (!button) return;
    button.classList.toggle('is-listening', studyVoiceListening);
    button.setAttribute('aria-pressed', String(studyVoiceListening));
    button.setAttribute('aria-label', studyVoiceListening ? 'Stop voice input' : 'Speak your answer');
    button.setAttribute('title', studyVoiceListening ? 'Stop voice input' : 'Speak your answer');
    $('study-response-voice-label').textContent = studyVoiceListening ? 'Stop' : 'Speak answer';
  }

  function stopStudyVoice() {
    if (studyVoiceRecognition) {
      try { studyVoiceRecognition.abort(); } catch (_) {}
    }
    studyVoiceRecognition = null;
    setStudyVoiceListening(false);
  }

  function insertVoiceTranscript(transcript) {
    const input = $('study-response');
    const spoken = clean(transcript);
    if (!input || !spoken) return;
    const start = Number.isFinite(input.selectionStart) ? input.selectionStart : input.value.length;
    const end = Number.isFinite(input.selectionEnd) ? input.selectionEnd : input.value.length;
    const before = input.value.slice(0, start);
    const after = input.value.slice(end);
    const lead = before && !/\s$/.test(before) ? ' ' : '';
    const trail = after && !/^\s/.test(after) ? ' ' : '';
    input.value = `${before}${lead}${spoken}${trail}${after}`;
    const caret = before.length + lead.length + spoken.length;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    requestAnimationFrame(() => {
      input.focus({ preventScroll: true });
      try { input.setSelectionRange(caret, caret); } catch (_) {}
    });
  }

  function installStudyVoice() {
    const button = $('study-response-voice');
    if (!button || !StudySpeechRecognition) return;
    button.hidden = false;
    button.setAttribute('aria-pressed', 'false');

    const beginRecognition = async () => {
      hideStudyVoiceHelp();
      if (STUDYQ_IS_IOS_SAFARI) {
        const primed = await primeSafariMicrophone();
        if (!primed.ok) {
          const code = clean(primed.error?.name || primed.error?.message || 'microphone-not-available');
          showStudyVoiceHelp('', true, code);
          return;
        }
      } else {
        studyVoiceMicPrimed = false;
      }

      try {
        const recognition = new StudySpeechRecognition();
        studyVoiceRecognition = recognition;
        recognition.lang = 'en-US';
        recognition.interimResults = false;
        recognition.continuous = false;
        recognition.maxAlternatives = 1;
        recognition.onstart = () => {
          hideStudyVoiceHelp();
          setStudyVoiceListening(true);
          studyVoiceTimeout = window.setTimeout(() => {
            try { recognition.stop(); } catch (_) {}
          }, 12000);
        };
        recognition.onend = () => {
          setStudyVoiceListening(false);
          studyVoiceRecognition = null;
        };
        recognition.onerror = event => {
          setStudyVoiceListening(false);
          studyVoiceRecognition = null;
          if (event?.error === 'aborted' || event?.error === 'no-speech') return;
          if (event?.error === 'not-allowed' || event?.error === 'service-not-allowed') {
            showStudyVoiceHelp('', true, event?.error || 'not-allowed');
            return;
          }
          showStudyVoiceHelp(`Voice input could not start (${clean(event?.error) || 'unknown error'}). Try again.`);
        };
        recognition.onresult = event => {
          const transcript = clean(event?.results?.[0]?.[0]?.transcript);
          if (!transcript) return;
          insertVoiceTranscript(transcript);
          try { recognition.stop(); } catch (_) {}
        };
        recognition.start();
      } catch (error) {
        console.error('Study Q voice input could not start:', error);
        setStudyVoiceListening(false);
        studyVoiceRecognition = null;
        showStudyVoiceHelp('', true, clean(error?.name || error?.message || 'unavailable'));
      }
    };

    button.addEventListener('click', async event => {
      event.preventDefault();
      event.stopPropagation();
      if (studyVoiceListening && studyVoiceRecognition) {
        try { studyVoiceRecognition.stop(); } catch (_) {}
        return;
      }
      await beginRecognition();
    });
    window.addEventListener('pagehide', stopStudyVoice);
    document.addEventListener('visibilitychange', () => { if (document.hidden) stopStudyVoice(); });
  }

  function installEvents() {
    window.addEventListener('wlp-canonical-standard-history-updated', () => {
      renderRecentSessions();
    });
    window.addEventListener('wlp-canonical-auto-sync-complete', event => {
      if (event?.detail?.pass !== true || event?.detail?.deferred === true) return;
      void refreshReviewMapFromAuthority();
    });
    document.querySelectorAll('[data-source-mode]').forEach(button => button.addEventListener('click', () => setSourceMode(button.dataset.sourceMode)));
    document.querySelectorAll('[data-deck-picker-target]').forEach(button => button.addEventListener('click', () => openDeckPicker(button.dataset.deckPickerTarget)));
    document.querySelectorAll('[data-deck-picker-mode]').forEach(button => button.addEventListener('click', () => setDeckPickerMode(button.dataset.deckPickerMode)));
    $('study-deck-picker-select').addEventListener('change', updateDeckPickerPreview);
    $('study-deck-picker-browse-back').addEventListener('click', () => {
      if (deckPickerMinorRange) deckPickerMinorRange = null;
      else deckPickerMajorRange = null;
      renderDeckPickerBrowse();
    });
    $('study-deck-picker-close').addEventListener('click', closeDeckPicker);
    $('study-deck-picker-cancel').addEventListener('click', closeDeckPicker);
    $('study-deck-picker-use').addEventListener('click', useDeckPicker);
    $('study-deck-picker-modal').addEventListener('click', event => { if (event.target === $('study-deck-picker-modal')) closeDeckPicker(); });
    document.querySelectorAll('[data-coverage-mode]').forEach(button => button.addEventListener('click', () => setCoverageMode(button.dataset.coverageMode)));
    ['study-deck', 'study-range-start', 'study-range-end', 'study-session-size'].forEach(id => $(id).addEventListener('change', updateEligibility));
    ['study-deck', 'study-range-start', 'study-range-end'].forEach(id => $(id).addEventListener('input', updateEligibility));
    $('study-standard-remember-session-size')?.addEventListener('change', persistStandardSessionSizePreference);
    document.querySelectorAll('[data-study-history-limit]').forEach(button => button.addEventListener('click', () => {
      recentSessionVisibleLimit = button.dataset.studyHistoryLimit === 'all' ? Infinity : Number(button.dataset.studyHistoryLimit) || RECENT_SESSION_INITIAL_LIMIT;
      renderRecentSessions();
    }));
    $('study-history-show-targets')?.addEventListener('change', event => {
      recentSessionShowTargets = Boolean(event.currentTarget.checked);
      renderRecentSessions();
    });
    // Only a trusted receiver/bootstrap may dispatch after authenticating the
    // account and reading committed IndexedDB frames. No write on refresh.
    window.addEventListener('wlp-g4-verified-history-ready', () => {
      if (window.WLPG4VerifiedStandardHistory?.isReady?.() !== true) return;
      renderRecentSessions();
    });
    $('study-start').addEventListener('click', startSession);
    $('study-show-need').addEventListener('click', () => {
      $('study-need-block').hidden = false;
      if (currentAttempt) { currentAttempt.communicativeNeedShown = true; currentAttempt.communicativeNeedShownAt = new Date().toISOString(); }
    });
    $('study-show-hint').addEventListener('click', showNextHint);
    $('study-show-target').addEventListener('click', showTarget);
    $('study-response').addEventListener('blur', () => {
      if(g4JournalSessionBound && g4DraftDirty) void g4FlushDraftCheckpoint().catch(() => {});
    });
    $('study-response').addEventListener('input', () => {
      if (g4JournalSessionBound) g4QueueDraftCheckpoint();
      const item = sessionQueue[sessionIndex];
      if (!item || !currentAttempt?.targetShown) return;
      snapshotResponse(item);
      const note = responseNote(item);
      $('study-response-note').hidden = !note;
      $('study-response-note').textContent = note;
      renderCurrentAnswerReview(item);
      updateSelfCheckGuidance(item);
    });
    $('study-open-card').addEventListener('click', () => openQuickCard($('study-open-card').dataset.wordId));
    document.querySelectorAll('[data-study-rating]').forEach(button => button.addEventListener('click', () => setSelfRating(button.dataset.studyRating)));
    $('study-end-session').addEventListener('click', openEndSessionDialog);
    $('study-end-session-keep').addEventListener('click', closeEndSessionDialog);
    $('study-end-session-save').addEventListener('click', endSessionEarly);
    $('study-end-session-modal').addEventListener('click', event => { if (event.target === $('study-end-session-modal')) closeEndSessionDialog(); });
    $('study-previous').addEventListener('click', previousExperience);
    $('study-next').addEventListener('click', nextExperience);
    $('study-again').addEventListener('click', restoreSessionSpecAndRestart);
    $('study-change-set').addEventListener('click', changeSet);
    $('study-quick-card-close').addEventListener('click', closeQuickCard);
    $('study-quick-card-done').addEventListener('click', closeQuickCard);
    $('study-quick-card-modal').addEventListener('click', event => { if (event.target === $('study-quick-card-modal')) closeQuickCard(); });
    document.addEventListener('click', event => {
      const standardModeButton = event.target.closest('[data-wlp-practice-mode="standard"]');
      if (standardModeButton) setTimeout(() => { applySavedStandardSessionSize(); updateEligibility(); }, 0);

      const ratingButton = event.target.closest('[data-study-history-rating]');
      if (ratingButton) {
        const result = updateSavedSessionRating(
          ratingButton.dataset.studyqSessionId,
          ratingButton.dataset.studyqEventId,
          ratingButton.dataset.studyHistoryRating
        );
        if (result.ok) {
          renderSessionReview();
          refreshOpenSessionSummary();
          renderRecentSessions();
        }
        return;
      }

      const button = event.target.closest('[data-quick-card-word-id]');
      if (button) openQuickCard(button.dataset.quickCardWordId);
      const historyButton = event.target.closest('[data-studyq-session-id]');
      if (historyButton) showSavedSession(historyButton.dataset.studyqSessionId);
    });
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      if (!$('study-end-session-modal').hidden) closeEndSessionDialog();
      else if (!$('study-deck-picker-modal').hidden) closeDeckPicker();
      else if (!$('study-quick-card-modal').hidden) closeQuickCard();
    });
    window.addEventListener('pagehide', autosavePartialSessionOnLeave);
    installStudyVoice();
  }

  function setDefaults() {
    maxDeck = Math.max(1, ...rows.map(row => Number(row['Batch #']) || 0));
    ['study-deck', 'study-range-start', 'study-range-end'].forEach(id => { $(id).max = String(maxDeck); });
    populateDeckPickerOptions();

    let recentDeck = 0;
    try {
      const recent = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
      if (Array.isArray(recent) && Number.isFinite(recent[0])) recentDeck = Number(recent[0]);
    } catch {}
    const initialDeck = clampDeck(recentDeck || Number(rows[0]?.['Batch #']) || 1);
    $('study-deck').value = String(initialDeck);
    $('study-range-start').value = String(initialDeck);
    $('study-range-end').value = String(Math.min(maxDeck, initialDeck + 4));

    if (!document.body.classList.contains('wlp-ai-study-mode')) applySavedStandardSessionSize();
    else syncStandardSessionSizePreferenceUI();
    setCoverageMode('all');
    renderRecentSessions();
    refreshTemporaryStudySet();
    const requestedSource = clean(new URLSearchParams(location.search).get('source'));
    const reviewExperiences = experiencePoolFor('review');
    if (requestedSource === 'study-set' && temporaryStudySet?.items?.length) setSourceMode('study-set');
    else setSourceMode(reviewExperiences.length ? 'review' : 'deck');
  }

  function runPreProgressPolishSelfTest() {
    const checks = [];
    const check = (name, passed) => checks.push({ name, passed: Boolean(passed) });
    const oldSession = {
      sessionId: 'self-old', startedAt: '2026-01-01T00:00:00.000Z',
      experiences: [{ wordId: '419', attempt: { eventId: 'self-old-event', selfRating: '' } }]
    };
    const newSession = {
      sessionId: 'self-new', startedAt: '2026-01-02T00:00:00.000Z',
      experiences: [{ wordId: '419', attempt: { eventId: 'self-new-event', selfRating: 'got-it' } }]
    };
    const fixtures = [oldSession, newSession];
    check('session-size singular label', standardSessionSizeText(1) === '1 experience');
    check('session-size plural label', standardSessionSizeText(5) === '5 experiences');
    check('valid rating accepted', validStudyRating('almost') === true);
    check('invalid rating rejected', validStudyRating('maybe') === false);
    check('older unrated attempt is editable', historyRatingEditPolicy('self-old', '419', oldSession.experiences[0].attempt, fixtures).editable === true);
    const oldRated = { eventId: 'self-old-event', selfRating: 'not-yet' };
    check('older rated attempt is locked', historyRatingEditPolicy('self-old', '419', oldRated, fixtures).editable === false);
    check('latest rated attempt is editable', historyRatingEditPolicy('self-new', '419', newSession.experiences[0].attempt, fixtures).editable === true);
    historyRatingEditGrace.add('self-old-event');
    check('just-filled older attempt stays editable in current review', historyRatingEditPolicy('self-old', '419', oldRated, fixtures).editable === true);
    historyRatingEditGrace.delete('self-old-event');
    return { passed: checks.every(item => item.passed), checks };
  }

  window.WLPStudyQStandard = Object.freeze({
    version: STUDYQ_STANDARD_VERSION,
    runPreProgressPolishSelfTest,
    getReviewSourceState: () => JSON.parse(JSON.stringify(reviewSourceState))
  });

  applyStudyHubReturnNavigation();
  installEvents();
  (async () => {
    try {
      // Never silently run the Static TSV / Legacy Writer on a brand-new G4
      // Canonical Mirror. The source selection and Writer ownership are atomic
      // at the Study Hub startup boundary, before any new Session can begin.
      const routeApi = window.WLPG4StudySourceRouting;
      if (!routeApi?.inspect) throw Error('Study source ownership module missing');
      const sourceRoute = await routeApi.inspect({indexedDB:window.indexedDB});
      if (sourceRoute.mode === 'hold') throw Error(sourceRoute.reason);
      if (sourceRoute.mode === 'new-g4-mirror') {
        if (!G4_LOCAL_STANDARD_RELEASE_APPROVED)
          throw Error('This first-browser G4 Mirror is protected. Normal Standard learning remains OFF until its Writer and Cloud transport are approved.');
        const reader = window.WLPG4NewMirrorReader;
        const composer = window.WLPG4AccountLocalWriterBridgeSOURCEOFF;
        if (!reader?.preview || !composer?.make)
          throw Error('G4 verified Mirror Reader or proven Journal composer missing');
        const selected = await reader.preview();
        if (!Array.isArray(selected?.rows) || !selected.rows.length ||
            selected.info?.normalStudyEnabled !== false)
          throw Error('G4 Mirror source verification incomplete');
        const bound = composer.make({root:window,storage:localStorage,
          indexedDB:window.indexedDB,cryptoImpl:window.crypto,fetchImpl:window.fetch.bind(window),
          studyContext:studyContextApi});
        const prepared = await bound.prepareLocalOnly({approved:true});
        window.WLPStage7G4ReleasePolicy.verifyAccount(prepared.accountId,'study');
        if (!prepared?.driver?.approved || prepared.driver.cloudWrite !== false ||
            prepared.studyHubEnabled!==false || prepared.cloudSyncEnabled!==false)
          throw Error('Local-only native Writer contract invalid');
        // Bind the E7b atomic receiver to the exact same Journal ownership
        // lease; never construct an independent account identity for Continue.
        // This path is unreachable in the ordinary SOURCE-OFF build.
        const pairedFactory = window.WLPG4PairedTransportComposerSOURCEOFF;
        const receivedFactory = window.WLPG4ReceivedContinueBridge;
        if (!pairedFactory?.make || !receivedFactory?.make)
          throw Error('Previously proven paired transport/Continue modules absent');
        const paired = pairedFactory.make({root:window,indexedDB:window.indexedDB,
          fetchImpl:window.fetch.bind(window),localLease:prepared});
        const received = receivedFactory.make({root:window,indexedDB:window.indexedDB,
          storage:localStorage,localLease:prepared,transport:paired});
        // Remote materialization is only permitted after explicit build approval
        // AND a matching, durably installed local G4 Mirror.
        const receivedReady = await received.initialize({approved:true});
        if(receivedReady.ready!==true && receivedReady.deferred!==true)
          throw Error('Received Continue cannot be verified');
        // Bind only the exact existing, trusted E7b runtime; no legacy adoption.
        if(receivedReady.ready===true){
          const remoteFactory=window.WLPG4RemoteStandardResumeSOURCEOFF;
          if(!remoteFactory?.make)throw Error('Proven remote Resume route missing');
          g4ReceivedResume=remoteFactory.make({
            runtime:window.WLPE7bContinueRuntime,
            stageDurably:args=>received.stageRemoteRevision(args)
          });
        }
        rows = selected.rows;
        g4NativeDriver = prepared.driver;
        g4PairedTransport = paired;
        if (window.WLPStage7G4ReleasePolicy?.gate('paired')) {
          const coordinator=window.WLPStage7G4ForegroundSync;
          if(!coordinator?.make)throw Error('Reviewed Stage7 foreground coordinator missing');
          g4ForegroundSync=coordinator.make({root:window,transport:paired,lease:prepared,
            policy:window.WLPStage7G4ReleasePolicy,
            sourceGuard:()=>routeApi.inspect({indexedDB:window.indexedDB}),
            legacyOutboxCount:()=>composer.readExistingOutbox(window.indexedDB)});
          g4ForegroundSync.start();
          g4ShowForegroundStatus(g4ForegroundSync.status());
        }
        G4_STANDARD_JOURNAL_SOURCE_ENABLED = true;
        g4CloudMirrorSelected = true;
        const note = $('study-start-note');
        if (note) note.textContent='Account-bound local Journal · Cloud transport is not active yet.';
      } else if (sourceRoute.mode === 'legacy') {
        if (G4_LOCAL_STANDARD_RELEASE_APPROVED) throw Error('Limited G4 pilot requires verified new-browser Mirror; no Static TSV fallback');
        const response = await fetch(MASTER_URL, { cache: 'no-cache' });
        if (!response.ok) throw new Error(`Master TSV ${response.status}`);
        rows = applyOverrides(parseTSV(await response.text()));
        // Independent existing-E7a pilot. Build flag is OFF here. Unlike the
        // first-browser path, no Mirror install or G4 source substitution.
        // The reviewed pilot must NEVER change Standard Writer ownership for
        // any other account on the shared Stage7 origin. Prove the account
        // through the existing read-only Cloud Library boundary FIRST.
        const e7aPilotPolicy=window.WLPStage7G4ReleasePolicy;
        let e7aPilotAccountApproved=false;
        if(e7aPilotPolicy?.gate('existing-e7a-study')===true){
          let b=null;
          try{b=await window.WLPG4LibraryBoundary?.inspect?.();}
          catch(_){/* Cannot prove this is the allowlisted account; remain Legacy. */}
          e7aPilotAccountApproved=b?.verdict?.code==='EXISTING_ACCOUNT_LIBRARY'&&
            b?.remote?.identityVerified===true&&b?.remote?.authorityVerified===true&&
            e7aPilotPolicy.isExistingE7aPilotAccount?.(b.remote.userId)===true;
        }
        if(e7aPilotAccountApproved){
          const composer=window.WLPG4AccountLocalWriterBridgeSOURCEOFF;
          if(!composer?.make||!window.WLPStage7E7aSessionOwnerGate?.inspectReadOnly)
            throw Error('E7a Journal binding/witness unavailable');
          const built=composer.make({root:window,storage:localStorage,
            indexedDB:window.indexedDB,cryptoImpl:window.crypto,
            fetchImpl:window.fetch.bind(window),studyContext:studyContextApi});
          const lease=await built.prepareLocalOnly({approved:true});
          window.WLPStage7G4ReleasePolicy.verifyAccount(lease.accountId,'existing-e7a-study');
          if(!lease?.driver?.approved||lease.driver.cloudWrite!==false||
            lease.studyHubEnabled!==false||lease.cloudSyncEnabled!==false)
            throw Error('E7a local-only Journal contract not proven');
          g4NativeDriver=lease.driver;g4E7aLease=lease;g4E7aRoute=sourceRoute;
          G4_STANDARD_JOURNAL_SOURCE_ENABLED=true;g4E7aNewSessionPilot=true;
          // Separate, reviewed transport approval. Without it this remains a
          // local-only Journal pilot. Never impersonate a new-G4 Mirror.
          if(window.WLPStage7G4ReleasePolicy?.gate('existing-e7a-paired')===true){
            const pairedFactory=window.WLPG4PairedTransportComposerSOURCEOFF;
            const verifier=window.WLPStage7E7aPairedWitness;
            const coordinator=window.WLPStage7G4ForegroundSync;
            if(!pairedFactory?.make||!verifier?.verifyPending||!coordinator?.make)
              throw Error('E7a paired source/transport modules absent');
            const legacyOutboxCount=()=>composer.readExistingOutbox(indexedDB);
            const verifySource=async()=>{
              const nowRoute=await routeApi.inspect({indexedDB:window.indexedDB});
              if(nowRoute?.mode!=='legacy'||nowRoute.reason!=='existing-e7a-authority')
                throw Error('E7a Library source changed');
              return verifier.verifyPending({indexedDB:window.indexedDB,
                identity:g4E7aLease.identityNow(),legacyOutboxCount,
                studyRowsForWordIds:ids=>ids.map(w=>rowByWordId.get(String(w))),
                inspectFresh:async(ids,studyRows)=>
                  window.WLPStage7E7aSessionOwnerGate.inspectReadOnly({
                    indexedDB:window.indexedDB,storage:localStorage,
                    boundary:window.WLPG4LibraryBoundary,studyRows,cryptoImpl:crypto})});
            };
            const paired=pairedFactory.make({root:window,indexedDB:window.indexedDB,
              fetchImpl:window.fetch.bind(window),localLease:lease,
              pairedMode:'existing-e7a-authority',verifyExistingE7aSource:verifySource});
            // Reuse the existing E7b atomic receiver and durable Continue
            // overlay for this same authenticated account/Journal lease.
            // An empty/deferred Inbox is not treated as a successful receive.
            const receiverFactory=window.WLPG4ReceivedContinueBridge;
            if(!receiverFactory?.make)throw Error('Proven E7b Continue receiver missing');
            // Brave may have an existing E7a Mirror but no G4 Journal yet.
            // The approved pilot route prepares ONLY the empty, independent
            // E7b schema, not a Library import/replace or E7a mutation.
            const preparedReceiver=await paired.preparePilotReceiverJournal({approved:true});
            if(preparedReceiver?.ready!==true||preparedReceiver.version!==1)
              throw Error('Existing E7a receiver Journal not prepared');
            const received=receiverFactory.make({root:window,indexedDB:window.indexedDB,
              storage:localStorage,localLease:lease,transport:paired});
            const receivedReady=await received.initialize({approved:true});
            if(receivedReady.ready!==true&&receivedReady.deferred!==true)
              throw Error('Verified E7b Continue receiver cannot initialize');
            if(receivedReady.ready===true){
              const remoteFactory=window.WLPG4RemoteStandardResumeSOURCEOFF;
              if(!remoteFactory?.make)throw Error('Proven remote Resume route missing');
              g4ReceivedResume=remoteFactory.make({
                runtime:window.WLPE7bContinueRuntime,
                stageDurably:args=>received.stageRemoteRevision(args)});
            }
            g4PairedTransport=paired;
            g4ForegroundSync=coordinator.make({root:window,transport:paired,
              lease,policy:window.WLPStage7G4ReleasePolicy,
              sourceGuard:verifySource,legacyOutboxCount,
              pairedMode:'existing-e7a-authority'});
            g4ForegroundSync.start();
          }
          const note=$('study-start-note');if(note)note.textContent=
            g4ForegroundSync ?
              'Existing E7a Library · scoped G4 Session pilot: local Journal + Cloud transport active; older Sessions remain Legacy.' :
              'Existing E7a Library · new Standard Sessions use guarded local Journal; Cloud G4 transport remains OFF.';
        }
      } else throw Error('Unrecognized Study source mode');
      rowByWordId = new Map(rows.map(row => [clean(row.WordID), row]).filter(([wordId]) => wordId));
      reviewByWordId = await readReviewMap();
      setDefaults();
      // External practice consumes the already selected Study library, never starts a Study session.
      try {
        window.WLPExternalPractice?.mount(({custom,deckText}) => {
          if (custom) {
            const selected = new Set(window.WLPExternalPractice.parseDecks(deckText, availableDeckNumbers()));
            return {rows:rows.filter(row => selected.has(Number(row['Batch #']))), label:'Selected decks ('+selected.size+')'};
          }
          let selectedRows = [];
          if (sourceMode === 'review') selectedRows = rows.filter(row => reviewByWordId.has(clean(row.WordID)));
          else if (sourceMode === 'deck') selectedRows = rows.filter(row => Number(row['Batch #']) === clampDeck($('study-deck').value));
          else if (sourceMode === 'range') {
            let a=clampDeck($('study-range-start').value), b=clampDeck($('study-range-end').value);
            if(a>b)[a,b]=[b,a];
            selectedRows=rows.filter(row=>Number(row['Batch #'])>=a&&Number(row['Batch #'])<=b);
          } else if (sourceMode === 'study-set') selectedRows=(temporaryStudySet?.items||[]).map(item=>rowByWordId.get(item.wordId)).filter(Boolean);
          return {rows:selectedRows,label:sourceLabel()};
        });
      } catch (error) { console.warn('External practice unavailable',error); }
      const openedContinueContext = await openRequestedContinueContext();
      const requestedSession = new URLSearchParams(location.search).get('session');
      if (!openedContinueContext && requestedSession) showSavedSession(requestedSession);
      else if (!openedContinueContext && location.hash === '#recent-sessions') $('study-history')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (error) {
      console.error('Study Q could not load', error);
      $('study-eligibility').textContent = 'Standard Study HOLD: ' + String(error?.message||error) + '. Existing data was not replaced. Do not switch to Static TSV or retry a save.';
      $('study-start').disabled = true;
      const note=$('study-start-note');if(note)note.textContent='Account/Library/Writer verification is required before Study can begin.';
    }
  })();
})();
