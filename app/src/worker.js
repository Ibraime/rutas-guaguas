// Web Worker (módulo) del router: el cálculo no bloquea la pantalla.
// Protocolo: la página envía {id, tipo, ...}; el Worker responde {id, ok, resultado|error}.
// "cargar" recibe la URL base de los datos (red.json y red.bin.gz, del mismo origen; y
// sitios.json.gz y peatonal.bin.gz, que son opcionales: sin el primero no hay sitios en el
// buscador ni en el mapa; sin el segundo, los tramos andando desde o hasta un punto libre van en
// línea recta x factor). Responde en cuanto está la red: los sitios y el grafo peatonal siguen
// cargando, y los mensajes siguientes (salvo "info") esperan a que acaben, así que dan lo mismo
// que si se hubiera esperado. "arranque" da los tiempos de la carga, al acabar.

import { atender, cargar, cargarPeatonal, cargarSitios, cargarTrazos, consultaActual, hayTrazos } from "./servicio.js";

let baseDatos = "";
/** Carga de los sitios y del grafo peatonal en curso (nunca falla), o null. */
let extras = null;
/** Tiempos de la carga (ms; ver cargarDesde). */
let tiempos = null;

/**
 * Descarga un fichero .gz; si no existe, el mismo sin ".gz" (en el APK de la app nativa, el
 * empaquetado de Android guarda los .gz de assets descomprimidos y sin la extensión).
 * @param {string} url URL terminada en ".gz".
 * @returns {Promise<Response>}
 */
async function bajarGz(url) {
  const r = await fetch(url).catch(() => null);
  if (r?.ok) return r;
  return fetch(url.replace(/\.gz$/, ""));
}

/**
 * Descarga el paquete y carga la red; los sitios y el grafo peatonal, en segundo plano (extras).
 * @param {string} base URL de la carpeta de datos (termina en "/").
 * @returns {Promise<object>} info de la red y tiempos de cada paso.
 */
async function cargarDesde(base) {
  // Tiempos del arranque (ms desde que empieza el Worker), para la pantalla "i"
  const t0 = performance.now();
  const [rj, rb] = await Promise.all([fetch(base + "red.json"), bajarGz(base + "red.bin.gz")]);
  if (!rj.ok || !rb.ok) throw new Error(`No se pudieron descargar los datos (${rj.status}/${rb.status})`);
  baseDatos = base;
  const manifiesto = await rj.json();
  const bytes = await rb.arrayBuffer();
  const tLeido = performance.now();
  const info = await cargar(manifiesto, bytes);
  const desde = (t) => Math.round(t - t0);
  // inicio: cuándo empieza a cargar (ms desde que se creó el Worker); el resto, desde ahí
  tiempos = { inicio: Math.round(t0), leer_red: desde(tLeido), red: desde(performance.now()), sitios: null, peatonal: null, total: null };
  // El grafo peatonal, a la vez que los sitios
  const peatonal = manifiesto.peatonal
    ? bajarGz(base + "peatonal.bin.gz").then(async (r) => (r.ok ? cargarPeatonal(await r.arrayBuffer()) : null))
      .then(() => { tiempos.peatonal = desde(performance.now()); })
      .catch((e) => { console.warn("Grafo peatonal no cargado:", e); })
    : Promise.resolve();
  const sitios = bajarGz(base + "sitios.json.gz")
    .then(async (rs) => { if (rs.ok) await cargarSitios(await rs.arrayBuffer()); tiempos.sitios = desde(performance.now()); })
    .catch((e) => { console.warn("Sitios no cargados:", e); });
  extras = Promise.all([peatonal, sitios]).then(() => { tiempos.total = desde(performance.now()); });
  return info;
}

/** Descarga y carga los recorridos del mapa (solo la primera vez que hacen falta). */
async function asegurarTrazos() {
  if (hayTrazos()) return;
  const [rj, rb] = await Promise.all([fetch(baseDatos + "trazos.json"), bajarGz(baseDatos + "trazos.bin.gz")]);
  if (!rj.ok || !rb.ok) throw new Error(`No se pudieron cargar los recorridos del mapa (${rj.status}/${rb.status})`);
  await cargarTrazos(await rj.json(), await rb.arrayBuffer());
}

self.onmessage = async (ev) => {
  const { id, tipo } = ev.data;
  // La búsqueda a la que se refiere, apuntada al llegar: mientras espera a los recorridos puede atenderse otra
  if (tipo === "mapa") ev.data.consulta ??= consultaActual();
  try {
    // Los mensajes que dibujan una ruta necesitan los recorridos (la demostración y el recorrido de una línea también)
    if (tipo !== "cargar" && tipo !== "info") await extras;
    if (tipo === "mapa" || tipo === "ruta_demo" || tipo === "recorrido_linea") await asegurarTrazos();
    const resultado = tipo === "cargar" ? await cargarDesde(ev.data.base) : tipo === "arranque" ? tiempos : atender(ev.data);
    self.postMessage({ id, ok: true, resultado });
  } catch (e) {
    self.postMessage({ id, ok: false, error: String(e?.message ?? e) });
  }
};
