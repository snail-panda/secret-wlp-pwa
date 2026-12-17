
(() => {
  const PREF_KEY = 'wlp:stage7:study-options:v1';
  const CARD_MODE_KEY = 'fc:cardMode';
  const VOICE_KEY = 'fc:voiceName';

  const DEFAULTS = {
    contentPreset: 'standard',
    custom: {
      example: 'shown',
      synonyms: 'shown',
      notes: 'collapsed',
      ipa: true,
      pos: true
    },
    youglish: {
      visible: true,
      accent: 'us'
    },
    referenceTools: {
      external: true,
      google: true,
      images: true,
      jp: true
    },
    readAloud: {
      defaultTarget: 'example',
      targets: {
        definition: true,
        example: true,
        synonyms: true,
        notes: true,
        all: true
      }
    },
    display: {
      helperLabels: true,
      shuffle: true,
      recording: true
    },
    swipe: true
  };

  const PRESET_DESCRIPTIONS = {
    focus: 'Definition + Examples. Synonyms and Notes stay out of the way.',
    standard: 'Definition + Examples + Synonyms, with Notes collapsed until you need them.',
    full: 'Definition, Examples, Synonyms, and Notes all stay expanded.',
    custom: 'Choose exactly what appears, collapses, or stays hidden.'
  };

  const safeParse = raw => {
    try { return JSON.parse(raw || '{}'); } catch { return {}; }
  };

  const loadPrefs = () => {
    const stored = safeParse(localStorage.getItem(PREF_KEY));
    const custom = stored.custom && typeof stored.custom === 'object' ? stored.custom : {};
    return {
      contentPreset: ['focus','standard','full','custom'].includes(stored.contentPreset)
        ? stored.contentPreset : DEFAULTS.contentPreset,
      custom: {
        example: ['shown','collapsed','hidden'].includes(custom.example) ? custom.example : DEFAULTS.custom.example,
        synonyms: ['shown','collapsed','hidden'].includes(custom.synonyms) ? custom.synonyms : DEFAULTS.custom.synonyms,
        notes: ['shown','collapsed','hidden'].includes(custom.notes) ? custom.notes : DEFAULTS.custom.notes,
        ipa: typeof custom.ipa === 'boolean' ? custom.ipa : DEFAULTS.custom.ipa,
        pos: typeof custom.pos === 'boolean' ? custom.pos : DEFAULTS.custom.pos
      },
      youglish: {
        visible: typeof stored.youglish?.visible === 'boolean' ? stored.youglish.visible : DEFAULTS.youglish.visible,
        accent: ['us','uk','aus'].includes(stored.youglish?.accent) ? stored.youglish.accent : DEFAULTS.youglish.accent
      },
      referenceTools: {
        external: typeof stored.referenceTools?.external === 'boolean' ? stored.referenceTools.external : DEFAULTS.referenceTools.external,
        google: typeof stored.referenceTools?.google === 'boolean' ? stored.referenceTools.google : DEFAULTS.referenceTools.google,
        images: typeof stored.referenceTools?.images === 'boolean' ? stored.referenceTools.images : DEFAULTS.referenceTools.images,
        jp: typeof stored.referenceTools?.jp === 'boolean' ? stored.referenceTools.jp : DEFAULTS.referenceTools.jp
      },
      readAloud: {
        defaultTarget: ['definition','example','synonyms','notes'].includes(stored.readAloud?.defaultTarget)
          ? stored.readAloud.defaultTarget : DEFAULTS.readAloud.defaultTarget,
        targets: {
          definition: typeof stored.readAloud?.targets?.definition === 'boolean' ? stored.readAloud.targets.definition : DEFAULTS.readAloud.targets.definition,
          example: typeof stored.readAloud?.targets?.example === 'boolean' ? stored.readAloud.targets.example : DEFAULTS.readAloud.targets.example,
          synonyms: typeof stored.readAloud?.targets?.synonyms === 'boolean' ? stored.readAloud.targets.synonyms : DEFAULTS.readAloud.targets.synonyms,
          notes: typeof stored.readAloud?.targets?.notes === 'boolean' ? stored.readAloud.targets.notes : DEFAULTS.readAloud.targets.notes,
          all: typeof stored.readAloud?.targets?.all === 'boolean' ? stored.readAloud.targets.all : DEFAULTS.readAloud.targets.all
        }
      },
      display: {
        helperLabels: typeof stored.display?.helperLabels === 'boolean' ? stored.display.helperLabels : DEFAULTS.display.helperLabels,
        shuffle: typeof stored.display?.shuffle === 'boolean' ? stored.display.shuffle : DEFAULTS.display.shuffle,
        recording: typeof stored.display?.recording === 'boolean' ? stored.display.recording : DEFAULTS.display.recording
      },
      swipe: typeof stored.swipe === 'boolean' ? stored.swipe : DEFAULTS.swipe
    };
  };

  let prefs = loadPrefs();

  const savePrefs = () => {
    localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
    window.dispatchEvent(new CustomEvent('wlp:study-options-changed'));
  };

  const currentMode = () => localStorage.getItem(CARD_MODE_KEY) === 'definition' ? 'definition' : 'word';
  const currentVoice = () => localStorage.getItem(VOICE_KEY) || '';

  const iconClose = `
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 6l12 12M18 6 6 18"></path>
    </svg>`;

  const buildPanel = () => {
    const backdrop = document.createElement('div');
    backdrop.className = 's7-study-options-backdrop';
    backdrop.id = 's7-study-options';
    backdrop.hidden = true;
    backdrop.innerHTML = `
      <aside class="s7-study-options-sheet" role="dialog" aria-modal="true" aria-labelledby="s7-study-options-title">
        <header class="s7-study-options-head">
          <div>
            <span class="s7-study-options-kicker">Study</span>
            <h2 id="s7-study-options-title">Study Options</h2>
          </div>
          <button class="s7-study-options-close" type="button" aria-label="Close Study Options">${iconClose}</button>
        </header>

        <p class="s7-study-options-intro">Tune how much of each card you see and how Study behaves. Changes save automatically.</p>

        <section class="s7-options-section">
          <div class="s7-options-section-head">
            <h3>Card Content</h3>
            <small>Back side</small>
          </div>
          <div class="s7-preset-grid" role="group" aria-label="Card content preset">
            <button class="s7-preset-button" type="button" data-s7-preset="focus">Focus</button>
            <button class="s7-preset-button" type="button" data-s7-preset="standard">Standard</button>
            <button class="s7-preset-button" type="button" data-s7-preset="full">Full</button>
            <button class="s7-preset-button" type="button" data-s7-preset="custom">Custom</button>
          </div>
          <p class="s7-preset-description" id="s7-preset-description"></p>

          <div class="s7-custom-content" id="s7-custom-content" hidden>
            <div class="s7-custom-row"><span>Definition</span><span class="s7-fixed-value">Always shown</span></div>
            <label class="s7-custom-row"><span>Examples</span>
              <select data-s7-custom="example" aria-label="Examples display">
                <option value="shown">Shown</option><option value="collapsed">Collapsed</option><option value="hidden">Hidden</option>
              </select>
            </label>
            <label class="s7-custom-row"><span>Synonyms</span>
              <select data-s7-custom="synonyms" aria-label="Synonyms display">
                <option value="shown">Shown</option><option value="collapsed">Collapsed</option><option value="hidden">Hidden</option>
              </select>
            </label>
            <label class="s7-custom-row"><span>Notes</span>
              <select data-s7-custom="notes" aria-label="Notes display">
                <option value="shown">Shown</option><option value="collapsed">Collapsed</option><option value="hidden">Hidden</option>
              </select>
            </label>
            <div class="s7-custom-row">
              <span>IPA</span>
              <label class="s7-switch"><input type="checkbox" data-s7-detail="ipa"><span class="s7-switch-track"></span></label>
            </div>
            <div class="s7-custom-row">
              <span>Part of Speech</span>
              <label class="s7-switch"><input type="checkbox" data-s7-detail="pos"><span class="s7-switch-track"></span></label>
            </div>
          </div>
        </section>

        <section class="s7-options-section">
          <div class="s7-options-section-head">
            <h3>Default Study Side</h3>
            <small>Also updates the current Study</small>
          </div>
          <div class="s7-side-grid" role="group" aria-label="Default study side">
            <button class="s7-side-button" type="button" data-s7-side="word">Word First</button>
            <button class="s7-side-button" type="button" data-s7-side="definition">Definition First</button>
          </div>
        </section>

        <section class="s7-options-section s7-card-controls-options">
          <div class="s7-options-section-head">
            <h3>Study Card Controls</h3>
            <small>Display only</small>
          </div>
          <div class="s7-switch-row">
            <div class="s7-switch-copy">
              <strong>Helper labels</strong>
              <small>Show captions such as Listen, Voice, and Record your pronunciation.</small>
            </div>
            <label class="s7-switch"><input type="checkbox" data-s7-display="helperLabels"><span class="s7-switch-track"></span></label>
          </div>
          <div class="s7-switch-row">
            <div class="s7-switch-copy">
              <strong>Shuffle</strong>
              <small>Show the Shuffle control above the card.</small>
            </div>
            <label class="s7-switch"><input type="checkbox" data-s7-display="shuffle"><span class="s7-switch-track"></span></label>
          </div>
          <div class="s7-switch-row">
            <div class="s7-switch-copy">
              <strong>Recording</strong>
              <small>Show pronunciation recording controls on the front and back.</small>
            </div>
            <label class="s7-switch"><input type="checkbox" data-s7-display="recording"><span class="s7-switch-track"></span></label>
          </div>
          <p class="s7-option-help">These switches only change what Study shows. Your cards, progress, and saved recordings are untouched. YouGlish has its own switch below.</p>
        </section>

        <section class="s7-options-section">
          <div class="s7-options-section-head">
            <h3>Audio</h3>
            <small>Default voice</small>
          </div>
          <div class="s7-voice-cycle" id="s7-voice-cycle" role="group" aria-label="Default Study voice">
            <button type="button" id="s7-voice-prev" aria-label="Previous voice">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 6-6 6 6 6"/></svg>
            </button>
            <div class="s7-voice-current" id="s7-voice-current">System Default</div>
            <button type="button" id="s7-voice-next" aria-label="Next voice">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m10 6 6 6-6 6"/></svg>
            </button>
          </div>
          <p class="s7-option-help">Shows WLP’s preferred English study voices available on this device. You can still cycle voices from the card.</p>
        </section>

        <section class="s7-options-section s7-read-aloud-options">
          <div class="s7-options-section-head">
            <h3>Read Aloud</h3>
            <small>Back-side quick read</small>
          </div>
          <div class="s7-side-grid s7-read-default-grid" role="group" aria-label="Default read-aloud target">
            <button class="s7-side-button" type="button" data-s7-read-default="definition">Definition</button>
            <button class="s7-side-button" type="button" data-s7-read-default="example">Example</button>
            <button class="s7-side-button" type="button" data-s7-read-default="synonyms">Synonyms</button>
            <button class="s7-side-button" type="button" data-s7-read-default="notes">Notes</button>
          </div>
          <p class="s7-option-help">The main Read button uses this target. The small chevron on the card opens the other enabled choices.</p>
          <div class="s7-switch-row">
            <div class="s7-switch-copy"><strong>Definition</strong><small>Show in the Read menu.</small></div>
            <label class="s7-switch"><input type="checkbox" data-s7-read-target="definition"><span class="s7-switch-track"></span></label>
          </div>
          <div class="s7-switch-row">
            <div class="s7-switch-copy"><strong>Example</strong><small>Show in the Read menu.</small></div>
            <label class="s7-switch"><input type="checkbox" data-s7-read-target="example"><span class="s7-switch-track"></span></label>
          </div>
          <div class="s7-switch-row">
            <div class="s7-switch-copy"><strong>Synonyms</strong><small>Read useful synonym connections directly.</small></div>
            <label class="s7-switch"><input type="checkbox" data-s7-read-target="synonyms"><span class="s7-switch-track"></span></label>
          </div>
          <div class="s7-switch-row">
            <div class="s7-switch-copy"><strong>Notes</strong><small>Read the card Notes without waiting through other fields.</small></div>
            <label class="s7-switch"><input type="checkbox" data-s7-read-target="notes"><span class="s7-switch-track"></span></label>
          </div>
          <div class="s7-switch-row">
            <div class="s7-switch-copy"><strong>Read All</strong><small>Show Read All in the Read menu.</small></div>
            <label class="s7-switch"><input type="checkbox" data-s7-read-target="all"><span class="s7-switch-track"></span></label>
          </div>
        </section>

        <section class="s7-options-section s7-reference-tools-options">
          <div class="s7-options-section-head">
            <h3>Reference Tools</h3>
            <small>Back side toolbar</small>
          </div>
          <div class="s7-switch-row">
            <div class="s7-switch-copy">
              <strong>External Reference</strong>
              <small>Dictionary-style Google reference search.</small>
            </div>
            <label class="s7-switch"><input type="checkbox" data-s7-reference-tool="external"><span class="s7-switch-track"></span></label>
          </div>
          <div class="s7-switch-row">
            <div class="s7-switch-copy">
              <strong>Google</strong>
              <small>Open-web search for the current headword.</small>
            </div>
            <label class="s7-switch"><input type="checkbox" data-s7-reference-tool="google"><span class="s7-switch-track"></span></label>
          </div>
          <div class="s7-switch-row">
            <div class="s7-switch-copy">
              <strong>Images</strong>
              <small>Visual reference through Google Images.</small>
            </div>
            <label class="s7-switch"><input type="checkbox" data-s7-reference-tool="images"><span class="s7-switch-track"></span></label>
          </div>
          <div class="s7-switch-row">
            <div class="s7-switch-copy">
              <strong>JP</strong>
              <small>Japanese quick search; hold the JP tool for Full or Etymology.</small>
            </div>
            <label class="s7-switch"><input type="checkbox" data-s7-reference-tool="jp"><span class="s7-switch-track"></span></label>
          </div>
          <p class="s7-option-help">Turn off tools you do not want in the Study reference bar. Your choices stay on this device.</p>
        </section>

        <section class="s7-options-section">
          <div class="s7-options-section-head">
            <h3>Pronunciation Reference</h3>
            <small>Real speech</small>
          </div>
          <div class="s7-switch-row">
            <div class="s7-switch-copy">
              <strong>Show YouGlish</strong>
              <small>Open the current headword in real-world video clips.</small>
            </div>
            <label class="s7-switch">
              <input type="checkbox" id="s7-youglish-visible">
              <span class="s7-switch-track"></span>
            </label>
          </div>
          <div class="s7-reference-accent-row" id="s7-youglish-accent-row">
            <span>Default accent</span>
            <div class="s7-reference-accent-grid" role="group" aria-label="YouGlish default accent">
              <button type="button" data-s7-youglish-accent="us">US</button>
              <button type="button" data-s7-youglish-accent="uk">UK</button>
              <button type="button" data-s7-youglish-accent="aus">AU</button>
            </div>
          </div>
        </section>

        <section class="s7-options-section">
          <div class="s7-switch-row">
            <div class="s7-switch-copy">
              <strong>Swipe to change cards</strong>
              <small>Horizontal swipe on the card. Edge swipes are ignored.</small>
            </div>
            <label class="s7-switch">
              <input type="checkbox" id="s7-swipe-cards">
              <span class="s7-switch-track"></span>
            </label>
          </div>
        </section>

        <p class="s7-options-autosave">Study Options v1.7 · saved on this device</p>
      </aside>`;
    document.body.appendChild(backdrop);
    return backdrop;
  };

  const panel = buildPanel();
  const sheet = panel.querySelector('.s7-study-options-sheet');
  const presetDescription = panel.querySelector('#s7-preset-description');
  const customPanel = panel.querySelector('#s7-custom-content');
  const voiceCurrent = panel.querySelector('#s7-voice-current');
  const voicePrev = panel.querySelector('#s7-voice-prev');
  const voiceNext = panel.querySelector('#s7-voice-next');
  const swipeInput = panel.querySelector('#s7-swipe-cards');
  const youglishVisibleInput = panel.querySelector('#s7-youglish-visible');
  const youglishAccentRow = panel.querySelector('#s7-youglish-accent-row');

  const closePanel = () => {
    panel.hidden = true;
    document.body.classList.remove('s7-study-options-open');
  };

  const openPanel = () => {
    prefs = loadPrefs();
    syncPanel();
    normalizeStoredVoice();
    panel.hidden = false;
    document.body.classList.add('s7-study-options-open');
    setTimeout(() => panel.querySelector('.s7-study-options-close')?.focus(), 0);
  };

  document.querySelectorAll('[data-study-options-launch]').forEach(button => {
    button.addEventListener('click', () => {
      const drawer = document.getElementById('app-drawer');
      const drawerBackdrop = document.querySelector('.drawer-backdrop, .app-drawer-backdrop, [data-drawer-backdrop]');
      const menuButton = document.getElementById('menu-button');

      if (drawer) {
        drawer.classList.remove('open', 'is-open', 'active');
        drawer.removeAttribute('data-open');
        drawer.setAttribute('aria-hidden', 'true');
      }
      if (drawerBackdrop) {
        drawerBackdrop.classList.remove('open', 'is-open', 'active');
        drawerBackdrop.hidden = true;
      }
      if (menuButton) menuButton.setAttribute('aria-expanded', 'false');
      document.body.classList.remove('drawer-open', 'menu-open');

      requestAnimationFrame(openPanel);
    });
  });
  panel.querySelector('.s7-study-options-close')?.addEventListener('click', closePanel);
  panel.addEventListener('click', event => {
    if (event.target === panel) closePanel();
  });
  sheet?.addEventListener('click', event => event.stopPropagation());
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !panel.hidden) closePanel();
  });

  const syncPanel = () => {
    panel.querySelectorAll('[data-s7-preset]').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.s7Preset === prefs.contentPreset));
    });
    presetDescription.textContent = PRESET_DESCRIPTIONS[prefs.contentPreset] || '';
    customPanel.hidden = prefs.contentPreset !== 'custom';

    panel.querySelectorAll('[data-s7-custom]').forEach(select => {
      select.value = prefs.custom[select.dataset.s7Custom] || 'shown';
    });
    panel.querySelector('[data-s7-detail="ipa"]').checked = prefs.custom.ipa;
    panel.querySelector('[data-s7-detail="pos"]').checked = prefs.custom.pos;

    const mode = currentMode();
    panel.querySelectorAll('[data-s7-side]').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.s7Side === mode));
    });

    swipeInput.checked = prefs.swipe;
    if (youglishVisibleInput) youglishVisibleInput.checked = prefs.youglish.visible;
    if (youglishAccentRow) youglishAccentRow.classList.toggle('is-disabled', !prefs.youglish.visible);
    panel.querySelectorAll('[data-s7-youglish-accent]').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.s7YouglishAccent === prefs.youglish.accent));
      button.disabled = !prefs.youglish.visible;
    });
    panel.querySelectorAll('[data-s7-reference-tool]').forEach(input => {
      const key = input.dataset.s7ReferenceTool;
      input.checked = prefs.referenceTools?.[key] !== false;
    });
    panel.querySelectorAll('[data-s7-display]').forEach(input => {
      const key = input.dataset.s7Display;
      input.checked = prefs.display?.[key] !== false;
    });

    const readKeys = ['definition','example','synonyms','notes'];
    if (!readKeys.some(key => prefs.readAloud.targets[key])) prefs.readAloud.targets.example = true;
    if (!prefs.readAloud.targets[prefs.readAloud.defaultTarget]) {
      prefs.readAloud.defaultTarget = readKeys.find(key => prefs.readAloud.targets[key]) || 'example';
    }
    panel.querySelectorAll('[data-s7-read-default]').forEach(button => {
      const key = button.dataset.s7ReadDefault;
      button.setAttribute('aria-pressed', String(key === prefs.readAloud.defaultTarget));
      button.disabled = prefs.readAloud.targets[key] === false;
    });
    panel.querySelectorAll('[data-s7-read-target]').forEach(input => {
      input.checked = prefs.readAloud.targets[input.dataset.s7ReadTarget] !== false;
    });
    updateOptionsVoiceLabel();
  };

  const resetCollapsedState = () => {
    document.querySelectorAll('#cards .ex, #cards .syn, #cards .note').forEach(el => {
      delete el.dataset.s7Expanded;
    });
  };

  const contentState = () => {
    if (prefs.contentPreset === 'focus') {
      return { example:'shown', synonyms:'hidden', notes:'hidden', ipa:true, pos:true };
    }
    if (prefs.contentPreset === 'full') {
      return { example:'shown', synonyms:'shown', notes:'shown', ipa:true, pos:true };
    }
    if (prefs.contentPreset === 'custom') {
      return { ...prefs.custom };
    }
    return { example:'shown', synonyms:'shown', notes:'collapsed', ipa:true, pos:true };
  };

  const toggleText = (button, expanded) => {
    const verb = button.querySelector('.s7-toggle-verb');
    if (verb) verb.textContent = expanded ? 'Hide' : 'Show';
    button.setAttribute('aria-expanded', String(expanded));
  };

  const ensureContentToggle = (card, el, key, label) => {
    let button = card.querySelector(`.s7-card-content-toggle[data-s7-field="${key}"]`);
    if (button) return button;
    button = document.createElement('button');
    button.type = 'button';
    button.className = 's7-card-content-toggle';
    button.dataset.s7Field = key;
    button.innerHTML = `<span class="s7-collapse-label"><span class="s7-toggle-verb">Show</span> ${label}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 9 5 5 5-5"/></svg></span>`;
    button.addEventListener('click', () => {
      const expanded = el.dataset.s7Expanded !== 'true';
      el.dataset.s7Expanded = String(expanded);
      el.classList.toggle('s7-card-content-hidden', !expanded);
      toggleText(button, expanded);
    });
    el.before(button);
    return button;
  };

  const applyFieldMode = (card, selector, key, label, mode) => {
    const el = card.querySelector(selector);
    if (!el) return;
    const hasContent = Boolean(String(el.textContent || '').trim());
    const existing = card.querySelector(`.s7-card-content-toggle[data-s7-field="${key}"]`);

    if (!hasContent) {
      el.classList.remove('s7-card-content-hidden');
      if (existing) {
        existing.hidden = true;
        existing.setAttribute('aria-hidden', 'true');
      }
      return;
    }

    if (mode === 'hidden') {
      el.classList.add('s7-card-content-hidden');
      if (existing) {
        existing.hidden = true;
        existing.setAttribute('aria-hidden', 'true');
      }
      return;
    }

    if (mode === 'shown') {
      el.classList.remove('s7-card-content-hidden');
      if (existing) {
        existing.hidden = true;
        existing.setAttribute('aria-hidden', 'true');
      }
      return;
    }

    const button = ensureContentToggle(card, el, key, label);
    button.hidden = false;
    button.removeAttribute('aria-hidden');
    const expanded = el.dataset.s7Expanded === 'true';
    el.classList.toggle('s7-card-content-hidden', !expanded);
    toggleText(button, expanded);
  };

  const applyCardContent = () => {
    const state = contentState();
    document.body.dataset.s7ContentPreset = prefs.contentPreset;
    document.querySelectorAll('#cards .flashcard').forEach(card => {
      applyFieldMode(card, '.ex', 'example', 'Examples', state.example);
      applyFieldMode(card, '.syn', 'synonyms', 'Synonyms', state.synonyms);
      applyFieldMode(card, '.note', 'notes', 'Notes', state.notes);

      card.querySelectorAll('.ipa, .back-ipa').forEach(el => {
        el.classList.toggle('s7-card-content-hidden', state.ipa === false);
      });
      card.querySelectorAll('.pos, .back-pos').forEach(el => {
        el.classList.toggle('s7-card-content-hidden', state.pos === false);
      });
    });
  };

  const applySwipeState = () => {
    document.body.classList.toggle('s7-swipe-enabled', Boolean(prefs.swipe));
  };

  const applyDisplayState = () => {
    const display = prefs.display || DEFAULTS.display;
    document.body.classList.toggle('s7-hide-helper-labels', display.helperLabels === false);
    document.body.classList.toggle('s7-hide-shuffle', display.shuffle === false);
    document.body.classList.toggle('s7-hide-recording', display.recording === false);
  };

  const YOUGLISH_ACCENT_LABELS = { us:'US', uk:'UK', aus:'AU' };

  const youglishUrl = (word, accent) => {
    const clean = String(word || '').trim();
    if (!clean) return 'https://youglish.com/';
    return `https://youglish.com/pronounce/${encodeURIComponent(clean)}/english/${accent}`;
  };

  const applyYouGlishState = () => {
    const visible = Boolean(prefs.youglish?.visible);
    const accent = ['us','uk','aus'].includes(prefs.youglish?.accent) ? prefs.youglish.accent : 'us';
    const accentLabel = YOUGLISH_ACCENT_LABELS[accent] || 'US';
    document.body.classList.toggle('s7-youglish-enabled', visible);

    document.querySelectorAll('#cards .flashcard').forEach(card => {
      const word = String(card.querySelector('.word')?.textContent || card.querySelector('.back-word')?.textContent || '').trim();
      card.querySelectorAll('[data-youglish]').forEach(link => {
        if (link.hidden === visible) link.hidden = !visible;
        link.href = youglishUrl(word, accent);
        const badge = link.querySelector('.s7-youglish-accent');
        if (badge && badge.textContent !== accentLabel) badge.textContent = accentLabel;
        link.setAttribute('aria-label', `Hear ${word || 'this word'} in real speech on YouGlish (${accentLabel})`);
        link.title = `Hear it in real speech on YouGlish · ${accentLabel}`;
      });
    });
  };

  const applyReferenceToolsState = () => {
    const tools = prefs.referenceTools || DEFAULTS.referenceTools;

    document.querySelectorAll('#cards .flashcard').forEach(card => {
      const entries = [
        ['external', card.querySelector('.external-link')],
        ['google', card.querySelector('.google-reference-wrap') || card.querySelector('.google-search-link')],
        ['images', card.querySelector('.image-search-link')],
        ['jp', card.querySelector('.jp-reference-wrap')]
      ];

      entries.forEach(([key, el]) => {
        if (!el) return;
        const hidden = tools[key] === false;
        el.classList.toggle('s7-ref-hidden', hidden);
        el.setAttribute('aria-hidden', String(hidden));
      });

      const toolbar = card.querySelector('.back-reference-tools');
      if (!toolbar) return;
      const visible = entries.filter(([key, el]) => el && tools[key] !== false).map(([, el]) => el);
      const visibleSet = new Set(visible);
      toolbar.classList.toggle('s7-ref-toolbar-hidden', visible.length === 0);
      toolbar.setAttribute('aria-hidden', String(visible.length === 0));

      Array.from(toolbar.querySelectorAll('[data-reference-divider]')).forEach(divider => {
        let prev = divider.previousElementSibling;
        let next = divider.nextElementSibling;
        while (prev && prev.matches('[data-reference-divider]')) prev = prev.previousElementSibling;
        while (next && next.matches('[data-reference-divider]')) next = next.nextElementSibling;
        const show = Boolean(prev && next && visibleSet.has(prev) && visibleSet.has(next));
        divider.classList.toggle('s7-ref-hidden', !show);
      });
    });
  };

  const PREFERRED_VOICE_NAMES = [
    'Samantha',
    'Karen',
    'Victoria',
    'Daniel',
    'Alex',
    'Oliver',
    'Microsoft Zira Desktop',
    'Microsoft Aria',
    'Microsoft David Desktop',
    'Microsoft Guy'
  ];

  const NOVELTY_VOICE_RE = /\b(?:Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos?|Good News|Jester|Organ|Superstar|Trinoids|Whisper|Wobble|Zarvox)\b/i;

  const voiceLabel = voice => {
    if (!voice) return 'System Default';
    const locale = String(voice.lang || '').replace('_','-');
    let region = locale;
    const match = locale.match(/^en-([A-Za-z]{2})$/i);
    if (match) {
      const code = match[1].toUpperCase();
      region = ({US:'US',GB:'UK',AU:'AU',CA:'CA',IE:'IE',NZ:'NZ',IN:'IN',ZA:'ZA'})[code] || code;
    }
    return region ? `${voice.name} · ${region}` : voice.name;
  };

  const getVoices = () => {
    if (!('speechSynthesis' in window)) return [];
    return window.speechSynthesis.getVoices() || [];
  };

  const availableStudyVoices = () => {
    const voices = getVoices();
    if (!voices.length) return [];

    const preferred = [];
    PREFERRED_VOICE_NAMES.forEach(name => {
      const exact = voices.find(v =>
        v &&
        v.name === name &&
        /^en(?:-|_)/i.test(v.lang || '')
      );
      if (exact) preferred.push(exact);
    });
    if (preferred.length) return preferred;

    /* Fallback for an unfamiliar platform: English speech voices only,
       excluding Apple's novelty/effect voices and duplicate names. */
    const nameCounts = new Map();
    voices.forEach(v => {
      if (!v?.name) return;
      nameCounts.set(v.name, (nameCounts.get(v.name) || 0) + 1);
    });
    const seen = new Set();
    return voices.filter(v => {
      if (!v?.name || !/^en(?:-|_)/i.test(v.lang || '')) return false;
      if (NOVELTY_VOICE_RE.test(v.name)) return false;
      /* app.js stores voices by name, so avoid ambiguous duplicate names
         that can resolve to the wrong locale (e.g. Eddy variants). */
      if ((nameCounts.get(v.name) || 0) > 1) return false;
      if (seen.has(v.name)) return false;
      seen.add(v.name);
      return true;
    }).slice(0, 8);
  };

  const voiceByStoredName = () => {
    const selected = currentVoice();
    if (!selected) return null;
    return availableStudyVoices().find(v => v.name === selected) || null;
  };

  const updateOptionsVoiceLabel = () => {
    if (!voiceCurrent) return;
    const selected = currentVoice();
    const match = voiceByStoredName();
    voiceCurrent.textContent = selected && match ? voiceLabel(match) : 'System Default';
  };

  const normalizeStoredVoice = () => {
    const selected = currentVoice();
    if (!selected) {
      updateOptionsVoiceLabel();
      return;
    }
    const allowed = availableStudyVoices();
    if (!allowed.length) {
      updateOptionsVoiceLabel();
      return;
    }
    if (!allowed.some(v => v.name === selected)) {
      localStorage.setItem(VOICE_KEY, allowed[0].name);
    }
    updateOptionsVoiceLabel();
    updateVisibleVoiceLabels();
  };

  const cycleOptionsVoice = direction => {
    const voices = availableStudyVoices();
    if (!voices.length) {
      localStorage.setItem(VOICE_KEY, '');
      updateOptionsVoiceLabel();
      updateVisibleVoiceLabels();
      return;
    }

    const names = ['', ...voices.map(v => v.name)];
    const cur = currentVoice();
    let index = names.indexOf(cur);

    if (index < 0) index = 0;
    const nextIndex = (index + direction + names.length) % names.length;
    localStorage.setItem(VOICE_KEY, names[nextIndex]);
    updateOptionsVoiceLabel();
    updateVisibleVoiceLabels();
  };

  const updateVisibleVoiceLabels = () => {
    const selected = currentVoice();
    const match = getVoices().find(v =>
      v &&
      v.name === selected &&
      /^en(?:-|_)/i.test(v.lang || '')
    );
    const label = voiceLabel(match || (selected ? {name:selected, lang:''} : null));
    document.querySelectorAll('.voice-control').forEach(control => {
      const detail = control.querySelector('.voice-detail');
      const button = control.querySelector('.btn-voice');
      if (detail) detail.textContent = label;
      if (button) {
        const compact = label
          .replace(/ · en-US$/i, ' · US')
          .replace(/ · en-GB$/i, ' · UK')
          .replace(/ · en-AU$/i, ' · AU');
        button.textContent = `‹ ${compact} ›`;
        button.setAttribute('aria-label', `Voice: ${compact}. Tap to switch voice.`);
      }
    });
  };

  const applyCurrentMode = mode => {
    const safeMode = mode === 'definition' ? 'definition' : 'word';
    localStorage.setItem(CARD_MODE_KEY, safeMode);
    const live = document.querySelector(`.mode-btn[data-mode="${safeMode}"]`);
    if (live && !live.classList.contains('active')) live.click();
    syncPanel();
  };

  const applyAll = () => {
    applyCardContent();
    applySwipeState();
    applyDisplayState();
    applyYouGlishState();
    applyReferenceToolsState();
    updateVisibleVoiceLabels();
  };

  panel.querySelectorAll('[data-s7-preset]').forEach(button => {
    button.addEventListener('click', () => {
      prefs.contentPreset = button.dataset.s7Preset;
      savePrefs();
      resetCollapsedState();
      syncPanel();
      applyCardContent();
    });
  });

  panel.querySelectorAll('[data-s7-custom]').forEach(select => {
    select.addEventListener('change', () => {
      prefs.custom[select.dataset.s7Custom] = select.value;
      savePrefs();
      resetCollapsedState();
      applyCardContent();
    });
  });

  panel.querySelectorAll('[data-s7-detail]').forEach(input => {
    input.addEventListener('change', () => {
      prefs.custom[input.dataset.s7Detail] = input.checked;
      savePrefs();
      applyCardContent();
    });
  });

  panel.querySelectorAll('[data-s7-side]').forEach(button => {
    button.addEventListener('click', () => applyCurrentMode(button.dataset.s7Side));
  });

  voicePrev?.addEventListener('click', () => cycleOptionsVoice(-1));
  voiceNext?.addEventListener('click', () => cycleOptionsVoice(1));

  youglishVisibleInput?.addEventListener('change', () => {
    prefs.youglish.visible = youglishVisibleInput.checked;
    savePrefs();
    syncPanel();
    applyYouGlishState();
  });

  panel.querySelectorAll('[data-s7-youglish-accent]').forEach(button => {
    button.addEventListener('click', () => {
      prefs.youglish.accent = button.dataset.s7YouglishAccent;
      savePrefs();
      syncPanel();
      applyYouGlishState();
    });
  });

  panel.querySelectorAll('[data-s7-read-default]').forEach(button => {
    button.addEventListener('click', () => {
      const key = button.dataset.s7ReadDefault;
      if (prefs.readAloud.targets[key] === false) return;
      prefs.readAloud.defaultTarget = key;
      savePrefs();
      syncPanel();
    });
  });

  panel.querySelectorAll('[data-s7-read-target]').forEach(input => {
    input.addEventListener('change', () => {
      const key = input.dataset.s7ReadTarget;
      if (key === 'all') {
        prefs.readAloud.targets.all = input.checked;
        savePrefs();
        syncPanel();
        return;
      }
      const readKeys = ['definition','example','synonyms','notes'];
      const next = { ...prefs.readAloud.targets, [key]: input.checked };
      if (!readKeys.some(candidate => next[candidate])) {
        input.checked = true;
        return;
      }
      prefs.readAloud.targets[key] = input.checked;
      if (!prefs.readAloud.targets[prefs.readAloud.defaultTarget]) {
        prefs.readAloud.defaultTarget = readKeys
          .find(candidate => prefs.readAloud.targets[candidate]) || 'example';
      }
      savePrefs();
      syncPanel();
    });
  });

  panel.querySelectorAll('[data-s7-reference-tool]').forEach(input => {
    input.addEventListener('change', () => {
      const key = input.dataset.s7ReferenceTool;
      prefs.referenceTools[key] = input.checked;
      savePrefs();
      applyReferenceToolsState();
    });
  });

  panel.querySelectorAll('[data-s7-display]').forEach(input => {
    input.addEventListener('change', () => {
      const key = input.dataset.s7Display;
      prefs.display[key] = input.checked;
      savePrefs();
      applyDisplayState();
    });
  });

  swipeInput?.addEventListener('change', () => {
    prefs.swipe = swipeInput.checked;
    savePrefs();
    applySwipeState();
  });

  if ('speechSynthesis' in window) {
    normalizeStoredVoice();
    if (typeof window.speechSynthesis.addEventListener === 'function') {
      window.speechSynthesis.addEventListener('voiceschanged', normalizeStoredVoice);
    }
  }

  /* Apply content rules to cards rendered later by the proven app.js. */
  const cards = document.getElementById('cards');
  let applyQueued = false;
  const queueApply = () => {
    if (applyQueued) return;
    applyQueued = true;
    requestAnimationFrame(() => {
      applyQueued = false;
      applyCardContent();
      applyYouGlishState();
      applyReferenceToolsState();
      updateVisibleVoiceLabels();
    });
  };
  if (cards) {
    const observer = new MutationObserver(queueApply);
    observer.observe(cards, {
      childList:true,
      subtree:true,
      characterData:true,
      attributes:true,
      attributeFilter:['class','hidden']
    });
  }

  /* Swipe navigation: horizontal card gesture only; Safari edge swipes remain untouched. */
  let touchStart = null;
  if (cards) {
    cards.addEventListener('touchstart', event => {
      if (!prefs.swipe || event.touches.length !== 1) { touchStart = null; return; }
      const touch = event.touches[0];
      if (touch.clientX < 26 || touch.clientX > window.innerWidth - 26) { touchStart = null; return; }
      if (event.target.closest('button,a,input,select,textarea,label')) { touchStart = null; return; }
      touchStart = { x:touch.clientX, y:touch.clientY, at:Date.now() };
    }, {passive:true});

    cards.addEventListener('touchend', event => {
      if (!prefs.swipe || !touchStart || !event.changedTouches.length) { touchStart = null; return; }
      const touch = event.changedTouches[0];
      const dx = touch.clientX - touchStart.x;
      const dy = touch.clientY - touchStart.y;
      const elapsed = Date.now() - touchStart.at;
      touchStart = null;
      if (elapsed > 900 || Math.abs(dx) < 68 || Math.abs(dx) < Math.abs(dy) * 1.35) return;

      const active = document.querySelector('#cards .flashcard.active') || document.querySelector('#cards .flashcard');
      if (!active) return;
      const source = active.querySelector(dx < 0 ? '.btn-next' : '.btn-prev');
      source?.click();
    }, {passive:true});
  }

  syncPanel();
  applyAll();


  /* Stage 7 R11 — exact shared drawer synchronizer.
     Keep the drawer order consistent on Stage 7 pages that load this file,
     while preserving each page's current-state classes and admin visibility. */
  const installSharedDrawerEnhancements = () => {
    const scriptUrl = (() => {
      try {
        const current = document.currentScript?.src;
        return current ? new URL(current, location.href) : new URL('./study-options.js', location.href);
      } catch (_) {
        return new URL('./study-options.js', location.href);
      }
    })();

    let shellCss = document.querySelector('link[data-wlp-drawer-shell]');
    if (!shellCss) {
      shellCss = document.createElement('link');
      shellCss.rel = 'stylesheet';
      shellCss.dataset.wlpDrawerShell = '1';
      document.head.appendChild(shellCss);
    }
    shellCss.href = new URL('./drawer-shell.css?v=20260919-s7-drawer-order-r12', scriptUrl).href;

    const nav = document.querySelector('.drawer-nav');
    if (!nav) return;

    const pathEnds = (link, suffix) => {
      try { return new URL(link.href, location.href).pathname.endsWith('/' + suffix); }
      catch (_) { return false; }
    };
    const findLink = suffix => Array.from(nav.querySelectorAll('a.drawer-item')).find(link => pathEnds(link, suffix));
    const findByLabel = label => Array.from(nav.querySelectorAll('.drawer-item')).find(item => item.textContent.trim().startsWith(label));

    let practice = findLink('study-hub.html');
    if (!practice) {
      practice = document.createElement('a');
      practice.className = 'drawer-item';
      practice.href = new URL('./study-hub.html', scriptUrl).href;
      if (location.pathname.endsWith('/study-hub.html') || location.pathname === '/study-hub.html') practice.classList.add('is-current');
      practice.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6.5c2.8-.7 5.2-.2 7 1.4v10.6c-1.8-1.6-4.2-2.1-7-1.4V6.5Z"/><path d="M20 6.5c-2.8-.7-5.2-.2-7 1.4v10.6c1.8-1.6 4.2-2.1 7-1.4V6.5Z"/></svg><span>Practice</span>';
    }

    let studyOptions = nav.querySelector('[data-study-options-launch]');
    if (!studyOptions) {
      studyOptions = document.createElement('button');
      studyOptions.className = 'drawer-item drawer-study-options';
      studyOptions.type = 'button';
      studyOptions.dataset.studyOptionsLaunch = '';
      studyOptions.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h5M13 7h7M9 5v4M4 12h10M18 12h2M14 10v4M4 17h3M11 17h9M7 15v4"/></svg><span>Study Options</span>';
      studyOptions.addEventListener('click', openPanel);
    }

    let links = findLink('links.html');
    if (!links) {
      links = document.createElement('a');
      links.className = 'drawer-item wlp-links-menu-item';
      links.href = new URL('./links.html', scriptUrl).href;
      if (location.pathname.endsWith('/links.html') || location.pathname === '/links.html') links.classList.add('is-current');
      links.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.1 0l2-2A5 5 0 0 0 12 3.9L10.9 5"/><path d="M14 11a5 5 0 0 0-7.1 0l-2 2A5 5 0 0 0 12 20.1l1.1-1.1"/></svg><span>Links</span>';
    }
    links.classList.add('wlp-links-menu-item');

    const makeLink = (suffix, label, svg) => {
      const link = document.createElement('a');
      link.className = 'drawer-item';
      link.href = new URL('./' + suffix, scriptUrl).href;
      if (location.pathname.endsWith('/' + suffix) || location.pathname === '/' + suffix) link.classList.add('is-current');
      link.innerHTML = svg + '<span>' + label + '</span>';
      return link;
    };

    const home = findLink('index.html') || makeLink('index.html', 'Home', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 11 9-7 9 7v9H5v-9"/><path d="M9 20v-6h6v6"/></svg>');
    const search = Array.from(nav.querySelectorAll('a.drawer-item')).find(link => {
      try { return new URL(link.href, location.href).pathname.endsWith('/global-search.html'); }
      catch (_) { return false; }
    }) || makeLink('global-search.html', 'Search', '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 5 5"/></svg>');
    const wordIndex = findLink('word-index.html') || makeLink('word-index.html', 'Word Index', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16M4 10h16M4 15h10M4 20h16"/></svg>');
    const study = findLink('deck-browser.html') || makeLink('deck-browser.html', 'Study', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5c3.2-.8 5.9-.2 8 1.7v12c-2.1-1.9-4.8-2.5-8-1.7v-12ZM20 5.5c-3.2-.8-5.9-.2-8 1.7v12c2.1-1.9 4.8-2.5 8-1.7v-12Z"/></svg>');
    const setDrawerCopy = (link, title, detail) => {
      if (!link) return;
      let copy = link.querySelector(':scope > .drawer-item-copy');
      if (!copy) {
        const directSpan = link.querySelector(':scope > span');
        copy = document.createElement('span');
        copy.className = 'drawer-item-copy';
        if (directSpan) directSpan.replaceWith(copy);
        else link.appendChild(copy);
      }
      copy.innerHTML = '<span class="drawer-item-title"></span><small></small>';
      copy.querySelector('.drawer-item-title').textContent = title;
      copy.querySelector('small').textContent = detail;
    };
    setDrawerCopy(study, 'Study', 'Decks · Continue · Review');
    setDrawerCopy(practice, 'Practice', 'Standard / AI · Review / Decks · Study Sets');
    const review = findLink('review.html') || makeLink('review.html', 'Review', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 11a7.5 7.5 0 1 0 2.2-5.3L4 8.4"/><path d="M4 4v4.4h4.4"/></svg>');
    const progress = findLink('progress.html') || makeLink('progress.html', 'Progress', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 20V11M10 20V5M15 20v-8M20 20V8"/></svg>');
    const drafts = findLink('drafts.html') || makeLink('drafts.html', 'Drafts', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 18 1-4 9.7-9.7a1.8 1.8 0 0 1 2.6 0l1.4 1.4a1.8 1.8 0 0 1 0 2.6L10 18l-5 1Z"/><path d="m14.5 5.5 4 4"/></svg>');
    let editor = findLink('editor.html');
    if (!editor) {
      editor = document.createElement('a');
      editor.className = 'drawer-item drawer-admin-only';
      editor.href = new URL('./editor.html', scriptUrl).href;
      editor.hidden = true;
      editor.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h10M4 12h7M4 18h10"/><path d="m15 16 4.8-4.8a1.4 1.4 0 0 1 2 2L17 18l-3 1 1-3Z"/></svg><span class="drawer-item-copy"><span class="drawer-item-title">Editor</span><small><span>Create &amp; Edit: New Cards, Drafts &amp; Local Edits</span><span>Backup: Import &amp; Export</span></small></span>';
    }
    editor.classList.add('drawer-admin-only');

    let backup = findLink('editor-backup.html');
    if (!backup) {
      backup = document.createElement('a');
      backup.className = 'drawer-item drawer-admin-only stage7-backup-restore-item';
      backup.href = new URL('./editor-backup.html', scriptUrl).href;
      backup.hidden = true;
      backup.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v9M8.5 8.5 12 12l3.5-3.5"/><path d="M5 13.5V20h14v-6.5"/><path d="M7 16.5h10"/></svg><span class="drawer-item-copy"><span class="drawer-item-title">Backup &amp; Restore</span><small><span>Back up local WLP data</span><span>Restore from a saved backup</span></small></span>';
    }
    backup.classList.add('drawer-admin-only', 'stage7-backup-restore-item');
    const syncSharedAdminItems = () => {
      const admin = localStorage.getItem('wlp:ui-role:v2') === 'admin' || sessionStorage.getItem('wlp:session-admin:v1') === 'admin';
      [editor, backup].forEach(item => { if (item) item.hidden = !admin; });
    };
    syncSharedAdminItems();

    const settings = nav.querySelector('#drawer-settings') || findByLabel('Settings');
    const role = nav.querySelector('#drawer-role-action') || findByLabel('Switch to Guest') || findByLabel('Admin Login');
    const help = Array.from(nav.querySelectorAll('.drawer-placeholder')).find(item => item.textContent.trim().startsWith('Help')) || findByLabel('Help');
    const about = Array.from(nav.querySelectorAll('.drawer-placeholder')).find(item => item.textContent.trim().startsWith('About')) || findByLabel('About');
    const motto = nav.querySelector('.drawer-motto');

    // Normalize the current-page highlight too; older static menus may carry a stale class.
    [home, search, wordIndex, study, practice, review, progress, drafts, editor, backup, links].filter(Boolean).forEach(item => item.classList.remove('is-current'));
    const currentPath = location.pathname.replace(/\/+$/, '') || '/';
    const currentItem = [home, search, wordIndex, study, practice, review, progress, drafts, editor, backup, links].filter(Boolean).find(item => {
      try { return new URL(item.href, location.href).pathname.replace(/\/+$/, '') === currentPath; }
      catch (_) { return false; }
    });
    currentItem?.classList.add('is-current');

    nav.querySelectorAll(':scope > hr').forEach(hr => hr.remove());
    const divider = className => {
      const hr = document.createElement('hr');
      hr.className = 'drawer-group-divider ' + className;
      return hr;
    };

    // Exact requested order. Do not let legacy/extra nodes slip between these items.
    const ordered = [
      home,
      search,
      wordIndex,
      study,
      studyOptions,
      practice,
      review,
      progress,
      drafts,
      editor,
      backup,
      divider('drawer-management-divider'),
      settings,
      role,
      divider('drawer-support-divider'),
      links,
      help,
      about,
      motto
    ].filter(Boolean);

    const fragment = document.createDocumentFragment();
    ordered.forEach(node => fragment.appendChild(node));
    nav.replaceChildren(fragment);
    syncSharedAdminItems();

    // Keep dynamically-created admin links in sync when the existing role UI changes.
    const roleStateNodes = [document.getElementById('role-label'), role?.querySelector('.drawer-role-label')].filter(Boolean);
    if (roleStateNodes.length) {
      const roleObserver = new MutationObserver(syncSharedAdminItems);
      roleStateNodes.forEach(node => roleObserver.observe(node, { childList:true, characterData:true, subtree:true }));
    }
    document.getElementById('role-menu-action')?.addEventListener('click', () => setTimeout(syncSharedAdminItems, 0));
    role?.addEventListener('click', () => setTimeout(syncSharedAdminItems, 0));

    // Internal-scroll drawers should always reopen at the true top (Home/Search visible).
    const drawer = document.getElementById('app-drawer');
    const resetDrawerScroll = () => requestAnimationFrame(() => { nav.scrollTop = 0; });
    document.getElementById('menu-button')?.addEventListener('click', resetDrawerScroll, { capture:true });
    if (drawer) {
      const observer = new MutationObserver(() => {
        const open = drawer.getAttribute('aria-hidden') === 'false' || drawer.classList.contains('open') || drawer.classList.contains('is-open') || drawer.classList.contains('active');
        if (open) resetDrawerScroll();
      });
      observer.observe(drawer, { attributes:true, attributeFilter:['aria-hidden','class'] });
    }
  };

  installSharedDrawerEnhancements();

  window.WLPStudyOptions = { open:openPanel, close:closePanel };
})();

