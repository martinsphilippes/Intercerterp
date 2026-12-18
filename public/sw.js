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

// Avisos do app do gestor (37.05): o aviso traz só o tipo da pendência — nunca nome ou CPF de cliente. O detalhe abre
// dentro do app, que pede login. Endereço aceito só dentro do próprio site.
const sameSitePath = (u) => typeof u === "string" && /^\/[^/\\]/.test(u);

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const url = sameSitePath(data.url) ? data.url : "/celular/avisos";
  event.waitUntil(
    self.registration.showNotification(typeof data.title === "string" ? data.title : "Intercert", {
      body: typeof data.body === "string" ? data.body : "Novo aviso. Abra o app para ver o detalhe.",
      tag: typeof data.tag === "string" ? data.tag : undefined,
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      data: { url },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = event.notification.data && sameSitePath(event.notification.data.url) ? event.notification.data.url : "/celular/avisos";
  event.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const w of wins) {
        if (new URL(w.url).origin !== self.location.origin) continue;
        await w.focus();
        if ("navigate" in w) await w.navigate(target);
        return;
      }
      await self.clients.openWindow(target);
    })(),
  );
});
