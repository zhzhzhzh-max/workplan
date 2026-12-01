/* ============================================================
   sw.js —— PWA 离线缓存（仅本地模式由 app.js 注册，电脑后端模式不受影响）
   策略：静态资源 stale-while-revalidate（缓存优先、后台更新），API 不拦截。
   版本号与 index.html 资源版本保持一致，升级时更新 CACHE 名即可全量刷新。
   ============================================================ */
const CACHE = "workplan-pwa-v20261201b";

self.addEventListener("install", e => {
  e.waitUntil(
    caches.open(CACHE).then(c => c.addAll(["./", "./index.html", "./manifest.json"]))
        .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;      // 跨域请求（如 GitHub 云存档 API）直接放行
  if (url.pathname.includes("/api/")) return;           // 本地模式不发 API，服务器模式不缓存
  if (e.request.method !== "GET") return;
  e.respondWith(
    caches.open(CACHE).then(async cache => {
      const cached = await cache.match(e.request);
      const net = fetch(e.request).then(res => {
        if (res && res.ok) cache.put(e.request, res.clone());
        return res;
      }).catch(() => null);
      const fresh = await net;
      return cached || fresh || cache.match("./index.html");
    })
  );
});
