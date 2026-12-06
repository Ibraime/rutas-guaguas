// Trazados de las guaguas y caminos a pie para dibujar una ruta en el mapa. Datos de
// pipeline/exportar_trazos.py (trazos.json + trazos.bin). Sin DOM: corre en el Worker.

import { esEstimada, leerArrays, llegada, paradaDeRuta, salida } from "./paquete.js";
import { caminoDesde } from "./peatonal.js";
import { DIA } from "./raptor.js";
import { lineaVista } from "./vista.js";

const E5 = 1e5;
const SIN_PARADA = 65536; // claves de camino: a * 65536 + b

/**
 * Crea los trazos y comprueba que son de la misma red (los índices de viaje coinciden).
 * @param {object} manifiesto contenido de trazos.json.
 * @param {ArrayBuffer} binario contenido de trazos.bin.
 * @param {object} red red cargada.
 * @returns {object}
 */
export function crearTrazos(manifiesto, binario, red) {
  if (manifiesto.red_sha256 !== red.manifiesto.sha256) throw new Error("Los trazados del mapa no son de estos horarios");
  const tz = leerArrays(manifiesto, binario);
  if (!tz.camino_dclave) throw new Error("Los recorridos del mapa son de otra versión de la app: ábrela con conexión");
  return { ...tz, ...indiceCaminos(tz.camino_dclave, tz.camino_n) };
}

/**
 * Reconstruye el índice de los caminos a pie, que se guarda compacto (comprime mucho mejor):
 * la clave de cada camino es la anterior + su diferencia, y su inicio, la suma de los puntos
 * de los anteriores.
 * @param {Uint32Array} dclave diferencias entre claves consecutivas (la 1.ª, con 0).
 * @param {Uint16Array} n puntos de cada camino.
 * @returns {{camino_clave: Float64Array, camino_ini: Uint32Array}}
 */
export function indiceCaminos(dclave, n) {
  // Float64: a * 65536 + b pasa de 2^31 y las operaciones de bits lo romperían
  const clave = new Float64Array(dclave.length), ini = new Uint32Array(n.length);
  let c = 0, p = 0;
  for (let k = 0; k < dclave.length; k++) {
    c += dclave[k];
    clave[k] = c;
    ini[k] = p;
    p += n[k];
  }
  return { camino_clave: clave, camino_ini: ini };
}

/**
 * Puntos [lat, lon] de una lista de diferencias, desde una referencia.
 * @param {Int16Array} dla diferencias de latitud (x 1e5).
 * @param {Int16Array} dlo diferencias de longitud.
 * @param {number} ini primer índice.
 * @param {number} n número de puntos.
 * @param {number} lat referencia (x 1e5).
 * @param {number} lon referencia (x 1e5).
 * @returns {Array<[number, number]>}
 */
function acumular(dla, dlo, ini, n, lat, lon) {
  const ps = [];
  for (let k = ini; k < ini + n; k++) {
    lat += dla[k];
    lon += dlo[k];
    ps.push([lat / E5, lon / E5]);
  }
  return ps;
}

/**
 * Recorrido de un tramo en guagua, recortado entre la subida y la bajada.
 * @param {object} tz trazos.
 * @param {object} red red.
 * @param {object} t tramo del router (viaje, ruta, pos_subida, pos_bajada, dia).
 * @returns {{puntos: Array<[number, number]>, paradas: object[], rectas: Array<[number, number]>}}
 *   rectas: [vértice inicial, vértice final] de los trozos sin recorrido conocido.
 */
export function trazoGuagua(tz, red, t) {
  const i = tz.viaje_trazo[t.viaje];
  const todos = acumular(tz.punto_dlat, tz.punto_dlon, tz.trazo_ini[i], tz.trazo_n[i], tz.trazo_lat0[i], tz.trazo_lon0[i]);
  const p0 = tz.trazo_paradas_ini[i];
  const v0 = tz.parada_vertice[p0 + t.pos_subida], v1 = tz.parada_vertice[p0 + t.pos_bajada];
  const paradas = [], rectas = [];
  for (let q = t.pos_subida; q <= t.pos_bajada; q++) {
    const s = paradaDeRuta(red, t.ruta, q);
    const v = tz.parada_vertice[p0 + q] - v0;
    const hora = q === t.pos_subida ? salida(red, t.viaje, q) : llegada(red, t.viaje, q);
    paradas.push({ id: red.stop_ids[s], nombre: red.stop_nombres[s], lat: red.stop_lat[s], lon: red.stop_lon[s],
      hora: hora + t.dia * DIA, estimada: esEstimada(red, t.ruta, q), vertice: v });
    if (q > t.pos_subida && tz.parada_recta[p0 + q]) rectas.push([paradas[paradas.length - 2].vertice, v]);
  }
  return { puntos: todos.slice(v0, v1 + 1), paradas, rectas };
}

/**
 * Recorridos completos de una línea que pasan por unas paradas (tarjeta de parada del mapa):
 * uno por trazado distinto, con dónde está la parada en él. Solo los que salen de ella (no
 * acaban ahí); si ninguno sale, los que acaban ahí.
 * @param {object} tz trazos.
 * @param {object} red red.
 * @param {number} l índice de línea.
 * @param {number[]} paradas paradas de la tarjeta (las de un mismo sitio).
 * @param {string|null} [destino] solo los recorridos hacia este destino (si hay alguno).
 * @returns {Array<{destino: string, puntos: Array<[number, number]>, vertices: number[], aqui: number}>}
 *   vertices: vértice de cada parada en puntos; aqui: posición de la parada de la tarjeta.
 */
export function recorridosDeLinea(tz, red, l, paradas, destino = null) {
  const set = new Set(paradas), salen = [], acaban = [], vistos = new Set();
  red.ruta_linea.forEach((x, r) => {
    if (x !== l) return;
    const n = red.ruta_n_paradas[r];
    let aqui = -1;
    for (let q = 0; q < n && aqui < 0; q++) if (set.has(paradaDeRuta(red, r, q))) aqui = q;
    if (aqui < 0) return;
    const viaje = red.ruta_viajes_ini[r], trazo = tz.viaje_trazo[viaje];
    if (vistos.has(trazo)) return;
    vistos.add(trazo);
    const t = trazoGuagua(tz, red, { viaje, ruta: r, pos_subida: 0, pos_bajada: n - 1, dia: 0 });
    (aqui < n - 1 ? salen : acaban).push({ destino: red.viaje_destino[viaje], puntos: t.puntos,
      vertices: t.paradas.map((p) => p.vertice), aqui });
  });
  const todos = salen.length ? salen : acaban;
  const hacia = todos.filter((x) => x.destino === destino);
  return destino && hacia.length ? hacia : todos;
}

/**
 * Camino a pie real entre 2 paradas, o null si no se conoce.
 * @param {object} tz trazos.
 * @param {object} red red.
 * @param {number} a parada de salida.
 * @param {number} b parada de llegada.
 * @returns {Array<[number, number]>|null}
 */
export function caminoAPie(tz, red, a, b) {
  const [x, y] = a < b ? [a, b] : [b, a];
  const clave = x * SIN_PARADA + y, cs = tz.camino_clave;
  let lo = 0, hi = cs.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (cs[m] < clave) lo = m + 1;
    else hi = m;
  }
  if (cs[lo] !== clave) return null;
  const ps = acumular(tz.camino_dlat, tz.camino_dlon, tz.camino_ini[lo], tz.camino_n[lo],
    Math.round(red.stop_lat[x] * E5), Math.round(red.stop_lon[x] * E5));
  return a < b ? ps : ps.reverse();
}

/**
 * Parada propia del lugar que se une andando con `s` (la de menos segundos), o -1 (un punto del
 * mapa no tiene: se dibuja una recta).
 * @param {object} red red.
 * @param {object} lugar origen o destino.
 * @param {number} s parada.
 * @returns {number}
 */
function paradaPropia(red, lugar, s) {
  let mejor = -1, seg = Infinity;
  if (lugar.punto) return -1;
  for (const u of lugar.paradas_propias) {
    if (u === s) return s;
    for (let e = red.acc_ini[u]; e < red.acc_ini[u] + red.acc_n[u]; e++) {
      if (red.acc_destino[e] === s && red.acc_seg[e] < seg) { mejor = u; seg = red.acc_seg[e]; }
    }
  }
  return mejor;
}

/**
 * Camino por el grafo peatonal de un tramo andando desde o hasta un punto libre (o del "todo
 * andando" con algún punto libre), o null si no lo hay (sin grafo, entre paradas o sin camino).
 * @param {object} red red (con red.peatonal si se ha cargado).
 * @param {object} plan plan del router.
 * @param {object} t tramo andando.
 * @returns {Array<[number, number]>|null} puntos, del principio al final del tramo.
 */
function caminoPeatonal(red, plan, t) {
  const g = red.peatonal, o = plan.origen.pie, d = plan.destino.pie;
  if (!g) return null;
  const nodos = (lugar) => lugar.paradas_propias.map((s) => red.peatonal_nodo[s]);
  /** El camino desde un punto, al revés si el punto es el final del tramo. */
  const desde = (pie, destino, alReves) => {
    const c = caminoDesde(g, pie, destino);
    return c ? (alReves ? c.puntos.reverse() : c.puntos) : null;
  };
  if (t.desde < 0 && t.hasta >= 0) return o ? desde(o, { nodos: [red.peatonal_nodo[t.hasta]] }, false) : null;
  if (t.hasta < 0 && t.desde >= 0) return d ? desde(d, { nodos: [red.peatonal_nodo[t.desde]] }, true) : null;
  if (t.desde < 0 && t.hasta < 0) {
    if (o && d) return desde(o, { pie: d }, false);
    if (o) return desde(o, { nodos: nodos(plan.destino) }, false);
    if (d) return desde(d, { nodos: nodos(plan.origen) }, true);
  }
  return null;
}

/**
 * Todo lo que se dibuja de una ruta: tramos en guagua (recorrido y paradas con hora) y
 * andando (camino real, o recta si no se conoce).
 * @param {object} tz trazos.
 * @param {object} red red.
 * @param {object} plan plan del router.
 * @param {number} i posición del itinerario.
 * @returns {object}
 */
export function rutaMapa(tz, red, plan, i) {
  const it = plan.itinerarios[i];
  if (!it) throw new Error("Esa ruta ya no está en los resultados");
  const punto = (s) => [red.stop_lat[s], red.stop_lon[s]];
  const tramos = it.tramos.map((t) => {
    if (t.tipo === "guagua") {
      return { tipo: "guagua", linea: lineaVista(red, t.linea), destino: red.viaje_destino[t.viaje],
        salida: t.salida, llegada: t.llegada, ...trazoGuagua(tz, red, t) };
    }
    // Desde o hasta un punto libre, por el grafo peatonal (si está cargado)
    const pie = caminoPeatonal(red, plan, t);
    if (pie) {
      return { tipo: "andar", segundos: t.segundos, salida: t.salida, llegada: t.llegada, real: true, aprox: false, puntos: pie };
    }
    const a = t.desde >= 0 ? t.desde : t.hasta >= 0 ? paradaPropia(red, plan.origen, t.hasta) : -1;
    const b = t.hasta >= 0 ? t.hasta : t.desde >= 0 ? paradaPropia(red, plan.destino, t.desde) : -1;
    const camino = a >= 0 && b >= 0 ? caminoAPie(tz, red, a, b) : null;
    const pa = a >= 0 ? punto(a) : [plan.origen.lat, plan.origen.lon];
    const pb = b >= 0 ? punto(b) : [plan.destino.lat, plan.destino.lon];
    // El camino empieza y acaba en la calle más cercana: se une con las paradas
    return { tipo: "andar", segundos: t.segundos, salida: t.salida, llegada: t.llegada, real: camino !== null,
      aprox: !!((t.desde < 0 && plan.origen.punto) || (t.hasta < 0 && plan.destino.punto)),
      puntos: camino ? [pa, ...camino, pb] : [pa, pb] };
  });
  return { tramos, origen: plan.origen.nombre, destino: plan.destino.nombre };
}
