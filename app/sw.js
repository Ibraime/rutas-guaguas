// Service Worker de la app (plantilla). Al publicar, pipeline/servir_app.py sustituye
// __VERSION__ (hash del contenido de todos los ficheros) y __ARCHIVOS__ (lista exacta).
//
// - Instalación: guarda en una caché propia de esa versión TODO lo necesario para funcionar
//   sin conexión: la app, red.json y red.bin.gz. Nunca red.bin sin comprimir (no está en la
//   lista) ni nada que no esté en la lista (no hay caché en tiempo de ejecución).
// - Consultas: primero la caché; si no está, la red. Las navegaciones devuelven index.html.
// - Versión nueva: se instala en segundo plano y ESPERA a que se cierre la app (no se mezcla
//   código nuevo con datos viejos en la misma sesión). El botón "actualizar datos" de la
//   fase 5 enviará {tipo: "saltarEspera"} para aplicarla al momento.
// - Activación: borra las cachés de versiones anteriores de esta app (no la del mapa).

const VERSION = "__VERSION__";
const ARCHIVOS = __ARCHIVOS__;
const PREFIJO = "guaguas-";
const CACHE = PREFIJO + VERSION;

self.addEventListener("install", (ev) => {
  // cache: "reload" evita que la caché HTTP del navegador cuele una versión vieja
  ev.waitUntil(caches.open(CACHE).then((c) => c.addAll(ARCHIVOS.map((a) => new Request(a, { cache: "reload" })))));
});

self.addEventListener("activate", (ev) => {
  ev.waitUntil((async () => {
    for (const k of await caches.keys()) {
      // El fondo del mapa tiene su propia caché (src/fondo.js): no se borra con cada versión
      if (k.startsWith(PREFIJO) && !k.startsWith(PREFIJO + "mapa-") && k !== CACHE) await caches.delete(k);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("message", (ev) => {
  if (ev.data?.tipo === "saltarEspera") self.skipWaiting();
  if (ev.data?.tipo === "version") ev.source?.postMessage({ tipo: "version", version: VERSION });
});

self.addEventListener("fetch", (ev) => {
  const req = ev.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // nada externo (la CSP tampoco lo permite)
  ev.respondWith((async () => {
    const cache = await caches.open(CACHE);
    if (req.mode === "navigate") {
      // Una página propia de la lista (p. ej. las licencias) o, si no, la app
      return (await cache.match(req, { ignoreSearch: true })) ?? (await cache.match("index.html")) ?? fetch(req);
    }
    return (await cache.match(req, { ignoreSearch: true })) ?? fetch(req);
  })());
});
