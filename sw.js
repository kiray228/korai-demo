/* KorAI service worker.
 *
 * `BUILD_ID` and `PRECACHE_URLS` are filled in by the `korai-sw` plugin in vite.config.ts when the app is built
 * (build id = hash of the emitted files + the model/wasm in public/), so every release gets its own cache and the
 * previous one is deleted on activate. Served as-is (dev) the placeholders stay and nothing is precached.
 *
 * - install:    precaches the shell, hashed JS/CSS, manifest, icons, the face model, the MediaPipe wasm and the room light.
 *               The small shell is required; the big model/wasm files are best-effort.
 * - navigation: network-first with a ~3 s timeout (and on 5xx), falling back to the cached shell.
 * - assets/:    cache-first (content-hashed names are immutable).
 * - models/, mediapipe/, icons/, env/: stale-while-revalidate (stable names, so they must be revalidated).
 * - never caches partial (206), opaque or non-OK responses; never touches non-GET, Range or cross-origin requests.
 * - updates: a new worker waits while the old release is open; on the next page load the page (src/pwa.ts) sees
 *   the waiting worker and sends it 'skipWaiting', so the new release controls from then on without ever
 *   swapping assets under a running session.
 */
const BUILD_ID = '1.0.0-d0dd4a798b';
const PRECACHE_URLS = ["./","assets/capture-CLj46ECv.js","assets/capture.worker-B5hHLN7s.js","assets/catalog-DIyLIhpv.js","assets/defineProperty-Dh_H4_pV.js","assets/digitize-Cxs-t8X_.js","assets/engine-BUObQyKY.js","assets/factory-Be6yNQL5.js","assets/glb-lE4ibiOS.js","assets/GLTFLoader-DJXZ1qut.js","assets/main-BPaG7Mfh.js","assets/main-nNoJ7W83.css","assets/OrbitControls-AB9OTk7w.js","assets/preload-helper-c35zNk3E.js","assets/rolldown-runtime-DK3Fl9T5.js","assets/size-_bvDuA6_.js","assets/specularAA-DWF9OfMj.js","assets/thumbnails-BQxBo-X7.js","index.html","models/face_landmarker.task","mediapipe/vision_wasm_internal.js","mediapipe/vision_wasm_internal.wasm","env/room.jpg","manifest.webmanifest","icons/icon.svg","icons/icon-192.png","icons/icon-512.png","icons/apple-touch-icon.png"];

const CACHE_PREFIX = 'korai-';
const CACHE_NAME = CACHE_PREFIX + BUILD_ID;
const NAVIGATION_TIMEOUT_MS = 3000;

const SWR_PATH = /\/(models|mediapipe|icons|env)\//;
const HASHED_ASSET_PATH = /\/assets\/[^/]+-[A-Za-z0-9_-]{6,}\.[a-z0-9]+$/i;
const BIG_FILE_PATH = /\/(models|mediapipe|env)\//;
/** Owner-editable live data (prices, models, contacts): always network-first, cached copy only when offline. */
const RUNTIME_JSON_PATH = /\/(catalog|store)\.json$/;
const RUNTIME_JSON_FILES = ['catalog.json', 'store.json'];
// Shorter than the page's own 8 s fetch timeout, so a stalled network answers with the last cached copy in time.
const JSON_TIMEOUT_MS = 6000;

const scopeUrl = (path) => new URL(path, self.registration.scope).href;

self.addEventListener('install', (event) => {
  event.waitUntil(precache());
});

async function precache() {
  if (!PRECACHE_URLS.length) return;
  const cache = await caches.open(CACHE_NAME);
  const urls = PRECACHE_URLS.map(scopeUrl);
  const required = urls.filter((u) => !BIG_FILE_PATH.test(u));
  const big = urls.filter((u) => BIG_FILE_PATH.test(u));
  // Small files: `cache: 'reload'` bypasses the HTTP cache so a new release never stores stale bytes.
  // Big model/wasm: `cache: 'no-cache'` revalidates against the server (a 304 when the page already downloaded
  // them — registration happens after the engine finished loading), so they are not downloaded twice.
  const store = async (url) => {
    const mode = BIG_FILE_PATH.test(url) ? 'no-cache' : 'reload';
    const response = await fetch(new Request(url, { cache: mode }));
    if (!isCacheable(response)) throw new Error('not cacheable: ' + url);
    await cache.put(url, response);
  };
  await Promise.all(required.map(store)); // a failure here aborts the install; the old worker keeps running
  await Promise.all(big.map((url) => store(url).catch(() => {}))); // retried lazily by the fetch handler
  // The live catalog and shop settings, so a repeat visit opens offline with real prices and frames. Best effort:
  // they are refreshed network-first on every visit anyway (networkFirstJson).
  await Promise.all(
    RUNTIME_JSON_FILES.map(scopeUrl).map(async (url) => {
      try {
        const response = await fetch(new Request(url, { cache: 'no-cache' }));
        if (response.ok) await putSafe(cache, url, response);
      } catch {
        /* offline during install: cached on the first online visit */
      }
    }),
  );
}

self.addEventListener('message', (event) => {
  if (event.data === 'skipWaiting') self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME).map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (request.headers.has('range')) return; // partial responses cannot be served from / stored in the cache

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(navigationResponse(event, request));
  } else if (RUNTIME_JSON_PATH.test(url.pathname)) {
    event.respondWith(networkFirstJson(event, request));
  } else if (HASHED_ASSET_PATH.test(url.pathname)) {
    event.respondWith(cacheFirst(event, request));
  } else if (SWR_PATH.test(url.pathname)) {
    event.respondWith(staleWhileRevalidate(event, request));
  }
});

/** Only complete, same-origin, successful responses may be stored (cache.put rejects 206 anyway). */
function isCacheable(response) {
  return response.status === 200 && response.type === 'basic';
}

async function putSafe(cache, request, response) {
  if (!isCacheable(response)) return;
  try {
    await cache.put(request, response);
  } catch {
    /* quota exceeded etc. — caching is best effort */
  }
}

async function cacheFirst(event, request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  event.waitUntil(putSafe(cache, request, response.clone())); // keep the worker alive until stored
  return response;
}

async function staleWhileRevalidate(event, request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  const refresh = fetch(request).then(async (response) => {
    await putSafe(cache, request, response.clone());
    return response;
  });
  event.waitUntil(refresh.catch(() => {})); // store completes even after the response was handed out
  if (cached) return cached;
  return refresh;
}

async function networkFirstJson(event, request) {
  const cache = await caches.open(CACHE_NAME);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), JSON_TIMEOUT_MS);
  try {
    const response = await fetch(request.url, { cache: 'no-cache', signal: controller.signal });
    if (response.ok) {
      event.waitUntil(putSafe(cache, request.url, response.clone()));
      return response;
    }
    // 4xx/5xx from the host or a proxy: a cached good copy beats an error page; with none, pass the error through.
    return (await cache.match(request.url)) || response;
  } catch {
    const cached = await cache.match(request.url);
    return cached || new Response('{}', { status: 503, headers: { 'Content-Type': 'application/json' } });
  } finally {
    clearTimeout(timer);
  }
}

async function cachedShell(cache, request) {
  return (
    (await cache.match(request, { ignoreSearch: true })) ||
    (await cache.match(scopeUrl('./'))) ||
    (await cache.match(scopeUrl('index.html')))
  );
}

async function navigationResponse(event, request) {
  const cache = await caches.open(CACHE_NAME);
  const network = fetch(request).then((response) => {
    // A redirected response cannot be used to answer a navigation later, so never store one.
    if (!response.redirected) event.waitUntil(putSafe(cache, request, response.clone()));
    return response;
  });
  // Keep the request alive after a timeout so the cache is still refreshed when the network finally answers.
  event.waitUntil(network.catch(() => {}));

  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(resolve, NAVIGATION_TIMEOUT_MS, null);
  });
  try {
    const response = await Promise.race([network, timeout]);
    if (response && response.status < 500) return response;
    // Timed out or the host answered 5xx: prefer the cached shell, else keep waiting for / return the network.
    const cached = await cachedShell(cache, request);
    return cached || response || (await network);
  } catch {
    const cached = await cachedShell(cache, request);
    return cached || new Response('Offline', { status: 503, statusText: 'Service Unavailable' });
  } finally {
    clearTimeout(timer);
  }
}
