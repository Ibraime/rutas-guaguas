// Service Worker de la app (plantilla). Al publicar, pipeline/servir_app.py sustituye
// 8d4ce2a5896b190a (hash del contenido de todos los ficheros) y ["index.html", "estilos.css", "manifest.webmanifest", "iconos/icono-192.png", "iconos/icono-32.png", "iconos/icono-512.png", "iconos/icono-maskable-512.png", "src/app.js", "src/arranque.js", "src/caducidad.js", "src/casa.js", "src/cliente.js", "src/colores.js", "src/demo.js", "src/dibujo.js", "src/dom.js", "src/enruta.js", "src/favoritos.js", "src/fondo.js", "src/geo.js", "src/grupos.js", "src/horarios.js", "src/lugares.js", "src/mapa.js", "src/nativo.js", "src/operadores.js", "src/paquete.js", "src/peatonal.js", "src/planificador.js", "src/raptor.js", "src/registro_viaje.js", "src/reloj.js", "src/rumbo.js", "src/salidas.js", "src/seguimiento.js", "src/servicio.js", "src/sitios.js", "src/tema-inicio.js", "src/tema.js", "src/trazos.js", "src/ubicacion.js", "src/vista.js", "src/worker.js", "lib/basemaps.js", "lib/fuentes/Noto Sans Italic/0-255.pbf", "lib/fuentes/Noto Sans Italic/1024-1279.pbf", "lib/fuentes/Noto Sans Italic/256-511.pbf", "lib/fuentes/Noto Sans Italic/512-767.pbf", "lib/fuentes/Noto Sans Italic/768-1023.pbf", "lib/fuentes/Noto Sans Italic/8192-8447.pbf", "lib/fuentes/Noto Sans Italic/8448-8703.pbf", "lib/fuentes/Noto Sans Medium/0-255.pbf", "lib/fuentes/Noto Sans Medium/1024-1279.pbf", "lib/fuentes/Noto Sans Medium/256-511.pbf", "lib/fuentes/Noto Sans Medium/512-767.pbf", "lib/fuentes/Noto Sans Medium/768-1023.pbf", "lib/fuentes/Noto Sans Medium/8192-8447.pbf", "lib/fuentes/Noto Sans Medium/8448-8703.pbf", "lib/fuentes/Noto Sans Regular/0-255.pbf", "lib/fuentes/Noto Sans Regular/1024-1279.pbf", "lib/fuentes/Noto Sans Regular/256-511.pbf", "lib/fuentes/Noto Sans Regular/512-767.pbf", "lib/fuentes/Noto Sans Regular/768-1023.pbf", "lib/fuentes/Noto Sans Regular/8192-8447.pbf", "lib/fuentes/Noto Sans Regular/8448-8703.pbf", "lib/iconos-mapa/dark.json", "lib/iconos-mapa/dark.png", "lib/iconos-mapa/dark@2x.json", "lib/iconos-mapa/dark@2x.png", "lib/iconos-mapa/light.json", "lib/iconos-mapa/light.png", "lib/iconos-mapa/light@2x.json", "lib/iconos-mapa/light@2x.png", "lib/LICENCIAS.txt", "lib/maplibre-gl-worker.mjs", "lib/maplibre-gl.css", "lib/maplibre-gl.mjs", "lib/pmtiles.js", "datos/red.json", "datos/red.bin.gz", "datos/trazos.json", "datos/trazos.bin.gz", "datos/peatonal.bin.gz", "datos/sitios.json.gz", "datos/mapa.json"] (lista exacta).
//
// - Instalación: guarda en una caché propia de esa versión TODO lo necesario para funcionar
//   sin conexión: la app, red.json y red.bin.gz. Nunca red.bin sin comprimir (no está en la
//   lista) ni nada que no esté en la lista (no hay caché en tiempo de ejecución).
// - Consultas: primero la caché; si no está, la red. Las navegaciones devuelven index.html.
// - Versión nueva: se instala en segundo plano y ESPERA a que se cierre la app (no se mezcla
//   código nuevo con datos viejos en la misma sesión). El botón "actualizar datos" de la
//   fase 5 enviará {tipo: "saltarEspera"} para aplicarla al momento.
// - Activación: borra las cachés de versiones anteriores de esta app (no la del mapa).

const VERSION = "8d4ce2a5896b190a";
const ARCHIVOS = ["index.html", "estilos.css", "manifest.webmanifest", "iconos/icono-192.png", "iconos/icono-32.png", "iconos/icono-512.png", "iconos/icono-maskable-512.png", "src/app.js", "src/arranque.js", "src/caducidad.js", "src/casa.js", "src/cliente.js", "src/colores.js", "src/demo.js", "src/dibujo.js", "src/dom.js", "src/enruta.js", "src/favoritos.js", "src/fondo.js", "src/geo.js", "src/grupos.js", "src/horarios.js", "src/lugares.js", "src/mapa.js", "src/nativo.js", "src/operadores.js", "src/paquete.js", "src/peatonal.js", "src/planificador.js", "src/raptor.js", "src/registro_viaje.js", "src/reloj.js", "src/rumbo.js", "src/salidas.js", "src/seguimiento.js", "src/servicio.js", "src/sitios.js", "src/tema-inicio.js", "src/tema.js", "src/trazos.js", "src/ubicacion.js", "src/vista.js", "src/worker.js", "lib/basemaps.js", "lib/fuentes/Noto Sans Italic/0-255.pbf", "lib/fuentes/Noto Sans Italic/1024-1279.pbf", "lib/fuentes/Noto Sans Italic/256-511.pbf", "lib/fuentes/Noto Sans Italic/512-767.pbf", "lib/fuentes/Noto Sans Italic/768-1023.pbf", "lib/fuentes/Noto Sans Italic/8192-8447.pbf", "lib/fuentes/Noto Sans Italic/8448-8703.pbf", "lib/fuentes/Noto Sans Medium/0-255.pbf", "lib/fuentes/Noto Sans Medium/1024-1279.pbf", "lib/fuentes/Noto Sans Medium/256-511.pbf", "lib/fuentes/Noto Sans Medium/512-767.pbf", "lib/fuentes/Noto Sans Medium/768-1023.pbf", "lib/fuentes/Noto Sans Medium/8192-8447.pbf", "lib/fuentes/Noto Sans Medium/8448-8703.pbf", "lib/fuentes/Noto Sans Regular/0-255.pbf", "lib/fuentes/Noto Sans Regular/1024-1279.pbf", "lib/fuentes/Noto Sans Regular/256-511.pbf", "lib/fuentes/Noto Sans Regular/512-767.pbf", "lib/fuentes/Noto Sans Regular/768-1023.pbf", "lib/fuentes/Noto Sans Regular/8192-8447.pbf", "lib/fuentes/Noto Sans Regular/8448-8703.pbf", "lib/iconos-mapa/dark.json", "lib/iconos-mapa/dark.png", "lib/iconos-mapa/dark@2x.json", "lib/iconos-mapa/dark@2x.png", "lib/iconos-mapa/light.json", "lib/iconos-mapa/light.png", "lib/iconos-mapa/light@2x.json", "lib/iconos-mapa/light@2x.png", "lib/LICENCIAS.txt", "lib/maplibre-gl-worker.mjs", "lib/maplibre-gl.css", "lib/maplibre-gl.mjs", "lib/pmtiles.js", "datos/red.json", "datos/red.bin.gz", "datos/trazos.json", "datos/trazos.bin.gz", "datos/peatonal.bin.gz", "datos/sitios.json.gz", "datos/mapa.json"];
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
