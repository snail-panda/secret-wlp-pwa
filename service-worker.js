// WLP Stage 7 — offline application shell and cache.
const CACHE_NAME = 'wlp-stage7-reviewhub-nav-lock-v1-8-6-27';
const CORE = [
  './',
  './index.html',
  './style.css',
  './page-bottom-nav.css',
  './page-bottom-nav.js',
  './stage7-home.js',
  './global-search.html',
  './global-search.css',
  './global-search.js',
  './word-index.html',
  './word-index.css',
  './word-index.js',
  './deck-browser.html',
  './deck-browser.css',
  './deck-browser.js',
  './progress.html',
  './progress.css',
  './progress.js',
  './review.html',
  './review.css',
  './review.js',
  './drafts.html',
  './drafts.css',
  './drafts.js',
  './editor.html',
  './editor.css',
  './editor.js',
  './editor-new-card.html',
  './editor-new-card.css',
  './reference-assist.js',
  './editor-drafts.html',
  './editor-draft-edit.html',
  './editor-drafts.css',
  './editor-drafts.js',
  './editor-local-edits.html',
  './editor-local-edit.html',
  './editor-local-edits.css',
  './editor-local-edits.js',
  './editor-backup.html',
  './editor-backup.css',
  './editor-backup.js',
  './local-data-safety.css',
  './local-data-safety.js',
  './study-options.css',
  './study-options.js',
  './legacy-home.html',
  './legacy-style.css',
  './manifest.webmanifest',
  './pwa-register.js',
  './pwa-icons/icon-192.png',
  './pwa-icons/icon-512.png',
  './pwa-icons/apple-touch-icon.png',
  './assets/skull-crossbones.png',
  './assets/skull.png',
  './assets/stage7-secret-garden-hero-v16.webp',
  './flashcards/wlp/batch.html',
  './flashcards/wlp/flashcards.css',
  './flashcards/wlp/study-stage7.css',
  './flashcards/wlp/study-stage7.js',
  './flashcards/wlp/app.js',
  './flashcards/wlp/index-autogen.js',
  './flashcards/wlp/wlp-flashcard-master.tsv'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(CORE)));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(
      keys.filter(key => key.startsWith('wlp-') && key !== CACHE_NAME)
        .map(key => caches.delete(key))
    ))
  );
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // API lookups must never be served from the app cache. Each query needs
  // its own live response; ignoreSearch caching would otherwise reuse the
  // previous headword's Merriam-Webster result for a different word.
  if (url.pathname.startsWith('/.netlify/functions/')) {
    event.respondWith(fetch(request, { cache: 'no-store' }));
    return;
  }

  // Keep the registration script fresh so service-worker updates are detected
  // promptly. UI shell code is intentionally NOT injected from pwa-register.js.
  if (url.pathname.endsWith('/pwa-register.js')) {
    event.respondWith(
      fetch(request, { cache: 'no-store' })
        .then(response => {
          if (response && response.ok) {
            caches.open(CACHE_NAME).then(cache => cache.put(request, response.clone()));
          }
          return response;
        })
        .catch(() => caches.match(request, { ignoreSearch: true }))
    );
    return;
  }

  // Navigation: bypass browser HTTP cache, then fall back to the current SW cache offline.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request, { cache: 'no-store' })
        .then(response => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(request, { ignoreSearch: true });
          if (cached) return cached;
          return caches.match('./index.html');
        })
    );
    return;
  }

  // Mutable app code must prefer the deployed network version whenever online.
  // Cache is used only as an offline fallback. This prevents an older unversioned
  // JS/CSS entry from winning over a newer query-versioned request.
  const isMutableCode = /\.(?:js|css|webmanifest)$/i.test(url.pathname);
  if (isMutableCode) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async cache => {
        try {
          const response = await fetch(request, { cache: 'no-store' });
          if (response && response.ok) await cache.put(request, response.clone());
          return response;
        } catch (_) {
          const exact = await cache.match(request);
          if (exact) return exact;
          // Offline compatibility only: fall back to the unversioned cached copy.
          return cache.match(request, { ignoreSearch: true });
        }
      })
    );
    return;
  }

  // Word Index requests the published master network-first, so a new vocabulary
  // release is visible on its first online visit. Keep the usual Study caching unchanged.
  if (url.pathname.endsWith('/flashcards/wlp/wlp-flashcard-master.tsv') &&
      url.searchParams.get('wordIndex') === '1') {
    event.respondWith(caches.open(CACHE_NAME).then(async cache => {
      try {
        const response = await fetch(request, { cache: 'no-store' });
        if (response.ok) {
          await cache.put(request, response.clone()).catch(() => {});
          return response;
        }
        throw new Error('Master unavailable');
      } catch (_) {
        const cached = await cache.match(request) ||
          await cache.match('./flashcards/wlp/wlp-flashcard-master.tsv');
        if (!cached) return new Response('Master unavailable', {status: 503});
        const headers = new Headers(cached.headers);
        headers.delete('Content-Encoding');
        headers.delete('Content-Length');
        headers.set('X-WLP-Index-Cache', '1');
        return new Response(cached.body, {status: cached.status, headers});
      }
    }));
    return;
  }

  // Stable local assets/data: exact cache key first, refresh in background.
  event.respondWith(
    caches.open(CACHE_NAME).then(async cache => {
      const cached = await cache.match(request);
      const network = fetch(request).then(response => {
        if (response && response.ok) {
          cache.put(request, response.clone());
        }
        return response;
      }).catch(() => cached);
      return cached || network;
    })
  );
});
