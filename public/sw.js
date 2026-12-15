/* Service worker do Intercert ERP (PWA).
 * - Arquivos estáticos versionados do Next (/_next/static, ícones): cache primeiro (imutáveis).
 * - Páginas: sempre rede (dados do ERP nunca são servidos de cache); sem conexão, mostra /offline.html.
 * - APIs, ações do servidor e downloads: nunca interceptados (sem cache de dados sensíveis).
 * - PDV sem internet (/pdv-offline): página estática SEM dados (tudo vem do IndexedDB do aparelho); rede primeiro e,
 *   sem conexão, a última cópia guardada — é o que permite abrir o caixa sem internet.
 */
const VERSION = "intercert-v1";
const STATIC_CACHE = `${VERSION}-static`;
const OFFLINE_URL = "/offline.html";
const OFFLINE_PDV_URL = "/pdv-offline";
const PDV_CACHE = `${VERSION}-pdv-offline`;
const PRECACHE = [OFFLINE_URL, "/icons/icon-192.png", "/icons/icon-512.png", "/icons/icon.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(STATIC_CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;

  // estáticos imutáveis
  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(
      caches.open(STATIC_CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      }),
    );
    return;
  }

  // PDV sem internet: rede primeiro, guarda a cópia; sem conexão, abre a cópia guardada
  if (req.mode === "navigate" && url.pathname === OFFLINE_PDV_URL) {
    event.respondWith(
      caches.open(PDV_CACHE).then((cache) =>
        fetch(req)
          .then((res) => {
            if (res.ok && !res.redirected) cache.put(OFFLINE_PDV_URL, res.clone());
            return res;
          })
          .catch(async () => (await cache.match(OFFLINE_PDV_URL)) || caches.match(OFFLINE_URL)),
      ),
    );
    return;
  }

  // navegação: rede sempre; offline → página informativa
  if (req.mode === "navigate") {
    event.respondWith(fetch(req).catch(() => caches.match(OFFLINE_URL)));
  }
});
