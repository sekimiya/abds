// ABDS PWA Service Worker
const CACHE_VERSION = 'abds-v104';
const APP_SHELL_CACHE = `app-shell-${CACHE_VERSION}`;
const DATA_CACHE = `data-${CACHE_VERSION}`;
const IMAGE_CACHE = 'card-images-v1';

const APP_SHELL_FILES = [
  './',
  './index.html',
  './mobile.html',
  './decks.html',
  './decks_mobile.html',
  './corrections.html',
  './guide.html',
  './deck_scan.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

const DATA_FILES = [
  './data/card_index.json',
  './data/card_details.json',
  './data/link_index.json',
  './data/tactics_cards.json',
  './data/card_signatures.json',
  './data/version.json',
];

// Install: pre-cache app shell and data
self.addEventListener('install', (event) => {
  event.waitUntil(
    Promise.all([
      caches.open(APP_SHELL_CACHE).then(cache => cache.addAll(APP_SHELL_FILES)),
      caches.open(DATA_CACHE).then(cache =>
        Promise.all(DATA_FILES.map(url =>
          fetch(url).then(res => {
            if (res.ok) return cache.put(url, res);
          }).catch(() => {})
        ))
      ),
    ]).then(() => self.skipWaiting())
  );
});

// Activate: clean up ALL old caches (except image cache) and notify clients
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys
          .filter(k => k !== APP_SHELL_CACHE && k !== DATA_CACHE && k !== IMAGE_CACHE)
          .map(k => caches.delete(k))
      )
    ).then(() => self.clients.claim())
     .then(() => self.clients.matchAll().then(clients =>
       clients.forEach(c => c.postMessage({ type: 'UPDATE_AVAILABLE' }))
     ))
  );
});

// Fetch strategy
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Card images from official site — Cache Only (公式サイトへのアクセスを防止)
  // キャッシュにない場合は空レスポンスを返し、ネットワークアクセスしない
  if (url.hostname === 'www.gundam-ab.com' && url.pathname.startsWith('/images/')) {
    event.respondWith(
      caches.open(IMAGE_CACHE).then(cache =>
        cache.match(event.request).then(cached => {
          if (cached) return cached;
          // キャッシュミス: 公式サイトにアクセスせず空レスポンスを返す
          return new Response('', { status: 404, statusText: 'Not Cached' });
        })
      )
    );
    return;
  }

  // Only handle same-origin requests below
  if (url.origin !== self.location.origin) return;

  // アーセナルコマンダー版(commander/)はこのSWの対象外にする。
  // ここを通すと、ネットワーク取得に失敗したときにキャッシュも無いため「Offline」だけの画面になり、
  // ABからAC版へ切り替えられないことがあった(AC版はSWを使っていない)
  if (url.pathname.includes('/commander/')) return;

  // Data JSON: strip query params for cache key
  const isData = url.pathname.includes('/data/') && url.pathname.endsWith('.json');
  const cacheUrl = isData ? url.origin + url.pathname : event.request.url;

  // All same-origin requests — Network First, cache fallback
  event.respondWith(
    fetch(event.request).then(response => {
      if (response.ok) {
        const cacheName = isData ? DATA_CACHE : APP_SHELL_CACHE;
        const cacheReq = isData ? new Request(cacheUrl) : event.request;
        const clone = response.clone();
        caches.open(cacheName).then(cache => cache.put(cacheReq, clone));
      }
      return response;
    }).catch(() => {
      const cacheReq = isData ? new Request(cacheUrl) : event.request;
      return caches.match(cacheReq).then(cached => cached || new Response('Offline', { status: 503 }));
    })
  );
});

// Message handler
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'CHECK_UPDATE') {
    fetch('./data/version.json', { cache: 'no-store' })
      .then(r => r.json())
      .then(data => {
        event.source.postMessage({ type: 'VERSION_INFO', data });
      })
      .catch(() => {});
  }

  // CACHE_IMAGE: クライアントから依頼された画像をfetchしてキャッシュに格納
  // SWのfetchハンドラはcache-onlyなので、ダウンロード時はこのメッセージ経由で行う
  if (event.data && event.data.type === 'CACHE_IMAGE') {
    const { url } = event.data;
    caches.open(IMAGE_CACHE).then(cache =>
      fetch(url, { mode: 'no-cors' }).then(res => {
        if (res.status === 0 || res.ok) {
          cache.put(new Request(url), res);
          event.source.postMessage({ type: 'CACHE_IMAGE_OK', url });
        } else {
          event.source.postMessage({ type: 'CACHE_IMAGE_FAIL', url });
        }
      }).catch(() => {
        event.source.postMessage({ type: 'CACHE_IMAGE_FAIL', url });
      })
    );
  }
});
