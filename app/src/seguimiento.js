// Seguimiento en ruta: con la ruta dibujada (rutaMapa) y las posiciones del GPS, en qué tramo se
// va, qué paradas se han pasado y a qué hora, y la predicción del resto. Puro: sin DOM ni GPS (se
// prueba en Node con un trayecto grabado). Las horas de paso son solo para la pantalla: no se
// usan para medir los horarios (eso sale de GPS Logger, pipeline/analizar_gps.py).
//
// Horas: segundos desde las 00:00 del día de la consulta (como las del router; las de después de
// medianoche pasan de 86400).

import { fueraDeGranCanaria } from "./lugares.js";

const M_LAT = 110574, M_LON = 111320;

/** Umbrales (metros, km/h, segundos). */
export const UMBRALES = {
  precision_m: 50,     // posición con peor precisión: se ignora
  pasada_m: 20,        // la proyección supera la parada en esto o más: parada pasada
  cerca_m: 50,         // a más del recorrido de la guagua, la posición no cuenta para ella
  andar_m: 60,         // a más del camino a pie, no avanza (los caminos a pie son aproximados)
  subida_m: 30,        // "he subido": a esto o menos del recorrido...
  subida_kmh: 15,      // ...más allá de la parada de subida y a más de esto...
  subida_n: 2,         // ...en estas posiciones seguidas
  reanudar_s: 120,     // al abrir la ruta, se intenta retomar el viaje (reanudar) durante esto
  parada_m: 30,        // andando: a esto o menos del final (o de la parada) se espera la guagua
  llegada_kmh: 5,      // última parada del tramo: a pasada_m o menos y más despacio que esto
  margen_trasbordo_s: 60, // con menos margen: "Puedes perder el trasbordo"
  aviso_m: 400,        // "Prepárate": a esto o menos de la última parada por el recorrido...
  aviso_s: 60,         // ...o a esto o menos de su hora prevista (o al pasar la antepenúltima)
  sin_senal_m: 300,    // última posición a esto o menos de la última parada, yendo hacia ella...
  sin_senal_s: 60,     // ...y sin posiciones durante esto: parada alcanzada sin hora ("llegada sin señal")
  pegar_m: 30,         // punto del mapa: se pega a la línea a esto o menos (o a la precisión del GPS, si es mayor)...
  pegar_atras_m: 50,   // ...buscando solo desde esto por detrás del último avance...
  pegar_delante_m: 500, // ...hasta esto por delante (solo hacia delante: no salta a otro trozo cercano)
  avance_m: 150,       // en guagua, lo más que se avanza por el recorrido de una posición a la siguiente...
  avance_ms: 35,       // ...más esto por cada segundo desde la última sobre él (126 km/h): una línea que pasa
                       // 2 veces por la misma calle no salta a la 2.ª pasada (ni se saltan paradas)
  desvio_pie_m: 30,    // andando, a más del camino dibujado: se recalcula desde la posición (como un GPS)...
  desvio_pie_s: 10,    // ...como mucho una vez cada esto...
  sin_camino_pie_s: 60, // ...y, si no hubo camino (lejos o sin grafo a pie), no antes de esto
  muestras: 300,       // posiciones guardadas del tramo en guagua (para interpolar)
};

/**
 * Prepara la ruta: cada tramo en metros (x, y) con la distancia acumulada, y las paradas de
 * cada guagua con su distancia sobre el recorrido.
 * @param {object} ruta resultado de rutaMapa() (o de conCaminoPie(), que guarda la latitud de
 *   referencia de la original en lat0).
 * @returns {{tramos: object[], xy: function([number, number]): [number, number]}}
 */
export function prepararRuta(ruta) {
  // Latitud de referencia de la proyección: la del principio de la ruta original. Con un camino a
  // pie recalculado en el tramo 0 no puede cambiar: lo ya guardado en metros (la posición anterior,
  // para la velocidad) quedaría desplazado decenas de metros
  const lat0 = ruta.lat0 ?? ruta.tramos[0]?.puntos[0]?.[0] ?? 28;
  const kx = M_LON * Math.cos((lat0 * Math.PI) / 180);
  const xy = ([la, lo]) => [lo * kx, la * M_LAT];
  const latlon = ([x, y]) => [y / M_LAT, x / kx];
  const tramos = ruta.tramos.map((t) => {
    const ps = t.puntos.map(xy), acum = [0];
    for (let i = 1; i < ps.length; i++) acum.push(acum[i - 1] + Math.hypot(ps[i][0] - ps[i - 1][0], ps[i][1] - ps[i - 1][1]));
    const g = { tipo: t.tipo, ps, acum, largo: acum.at(-1), salida: t.salida, llegada: t.llegada, segundos: t.segundos ?? 0 };
    if (t.tipo === "guagua") {
      g.linea = t.linea?.nombre ?? "";
      g.paradas = t.paradas.map((p) => ({ s: acum[p.vertice], hora: p.hora, nombre: p.nombre }));
    }
    return g;
  });
  return { tramos, xy, latlon };
}

/**
 * Proyección de un punto sobre el recorrido de un tramo.
 * @param {object} g tramo preparado.
 * @param {number} x metros.
 * @param {number} y metros.
 * @param {boolean} [extender] si se prolonga el primer y el último segmento (antes de la parada
 *   de subida da distancias negativas; después de la última, más que el largo).
 * @param {number} [desde] no se proyecta antes de esta distancia (el avance no vuelve atrás).
 * @param {number} [hasta] ni después de esta.
 * @returns {{s: number, d: number, x: number, y: number}} s: distancia sobre el recorrido; d:
 *   distancia al recorrido; x, y: el punto proyectado (metros).
 */
export function proyectar(g, x, y, extender = false, desde = -Infinity, hasta = Infinity) {
  const { ps, acum } = g, n = ps.length;
  if (n === 1) return { s: 0, d: Math.hypot(x - ps[0][0], y - ps[0][1]), x: ps[0][0], y: ps[0][1] };
  let mejor = { s: 0, d: Infinity, x: ps[0][0], y: ps[0][1] };
  for (let i = 0; i + 1 < n; i++) {
    const largo = acum[i + 1] - acum[i];
    if (acum[i + 1] < desde && i + 2 < n) continue;
    if (acum[i] > hasta && i > 0) continue;
    const [ax, ay] = ps[i], [bx, by] = ps[i + 1];
    let u = largo > 0 ? ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / (largo * largo) : 0;
    const min = extender && i === 0 ? -Infinity : 0, max = extender && i + 2 === n ? Infinity : 1;
    u = Math.min(max, Math.max(min, u));
    let s = acum[i] + u * largo;
    if (s < desde) { s = desde; u = largo > 0 ? (desde - acum[i]) / largo : 0; }
    if (s > hasta) { s = hasta; u = largo > 0 ? (hasta - acum[i]) / largo : 0; }
    const px = ax + u * (bx - ax), py = ay + u * (by - ay);
    const d = Math.hypot(x - px, y - py);
    if (d < mejor.d) mejor = { s, d, x: px, y: py };
  }
  return mejor;
}

/**
 * Punto de la posición para el mapa: pegado a la línea del tramo actual (la guagua o el camino a
 * pie dibujado) si está a pegar_m o menos (o a la precisión del GPS, si es mayor), buscando
 * solo entre pegar_atras_m por detrás y pegar_delante_m por delante del último avance. Si no,
 * null: se pinta la posición real. Solo es para el dibujo: el avance, el desfase y los avisos
 * siguen saliendo de avanzar().
 * @param {object} geo resultado de prepararRuta().
 * @param {object} e estado.
 * @param {{lat: number, lon: number, precision: number}} pos posición del GPS.
 * @param {object} [u] umbrales.
 * @returns {{lat: number, lon: number, s: number, d: number}|null}
 */
export function puntoEnLinea(geo, e, pos, u = UMBRALES) {
  const g = geo.tramos[e.k];
  if (e.fin || !g) return null;
  const [x, y] = geo.xy([pos.lat, pos.lon]);
  const p = proyectar(g, x, y, false, e.s - u.pegar_atras_m, e.s + u.pegar_delante_m);
  if (!(p.d <= Math.max(u.pegar_m, pos.precision ?? 0))) return null;
  const [lat, lon] = geo.latlon([p.x, p.y]);
  return { lat, lon, s: p.s, d: p.d };
}

/**
 * Andando (como un GPS): true si la posición se ha salido del camino a pie dibujado del tramo
 * actual (a más de desvio_pie_m) y hay que pedir uno nuevo desde ella. Solo con buena precisión y
 * como mucho una vez cada desvio_pie_s. Solo cambia el dibujo: la ruta (guaguas y horas) es la misma.
 * @param {object} geo resultado de prepararRuta().
 * @param {object} e estado.
 * @param {{lat: number, lon: number, precision: number, t: number}} pos posición.
 * @param {number} ultimaT hora (s del día) de la última petición (-Infinity si ninguna).
 * @param {object} [u] umbrales.
 * @returns {boolean}
 */
export function desvioAPie(geo, e, pos, ultimaT, u = UMBRALES) {
  const g = geo.tramos[e.k];
  if (e.fin || !g || g.tipo !== "andar" || !(pos.precision <= u.precision_m)) return false;
  if (pos.t - ultimaT < u.desvio_pie_s) return false;
  const [x, y] = geo.xy([pos.lat, pos.lon]);
  return proyectar(g, x, y).d > u.desvio_pie_m;
}

/**
 * La ruta con el camino a pie del tramo k cambiado por uno recalculado (desvioAPie), sin tocar la
 * original: para prepararRuta() y para el mapa. Guarda en lat0 la latitud de referencia de la
 * original, para que la proyección en metros de prepararRuta() sea la misma.
 * @param {object} ruta resultado de rutaMapa().
 * @param {number} k tramo andando.
 * @param {Array<[number, number]>} puntos [lat, lon] del camino nuevo, desde la posición.
 * @param {number} segundos lo que se tarda andando.
 * @returns {object}
 */
export function conCaminoPie(ruta, k, puntos, segundos) {
  const lat0 = ruta.lat0 ?? ruta.tramos[0]?.puntos[0]?.[0];
  return { ...ruta, lat0, tramos: ruta.tramos.map((t, i) => (i === k ? { ...t, puntos, segundos, real: true, aprox: false } : t)) };
}

/**
 * Hora a la que se pasó por la distancia `s`: interpolada entre las 2 posiciones que quedan a
 * los lados (la última vez que se cruzó), o null si ninguna pareja la cruza.
 * @param {Array<{t: number, s: number}>} muestras posiciones proyectadas, en orden.
 * @param {number} s distancia de la parada.
 * @returns {number|null}
 */
export function horaDePaso(muestras, s) {
  for (let j = muestras.length - 2; j >= 0; j--) {
    const a = muestras[j], b = muestras[j + 1];
    if (a.s < s && b.s >= s) return a.t + ((s - a.s) / (b.s - a.s)) * (b.t - a.t);
  }
  return null;
}

/**
 * Estado al abrir la ruta (sin nada pasado), o el guardado.
 * @param {object} [guardado] lo que devolvió aGuardar() (de localStorage).
 * @returns {object}
 */
export function estadoInicial(guardado = null) {
  return { k: guardado?.k ?? 0, subido: guardado?.subido ?? false, s: guardado?.s ?? 0, rapidas: 0, ant: null,
    muestras: [], pasadas: { ...(guardado?.pasadas ?? {}) }, desfase: { ...(guardado?.desfase ?? {}) },
    avisados: { ...(guardado?.avisados ?? {}) }, sin_senal: { ...(guardado?.sin_senal ?? {}) },
    fin: guardado?.fin ?? false, cerca_subida: false, espera_s: null, con_velocidad: false };
}

/**
 * Velocidad (km/h) de una posición, o null si no se sabe. La del GPS, si la trae. Si no:
 * - si en este viaje ya han llegado posiciones con la velocidad del GPS, null: una posición sin
 *   ella no viene del GPS sino del wifi o de la red de móvil (p. ej. bajo tierra, en la estación
 *   de Santa Catalina), que salta decenas de metros de una lectura a otra y daría velocidades
 *   falsas (una guagua "en marcha" sin haber salido);
 * - si no (un móvil que nunca la da), calculada con la posición anterior, quitando a la
 *   distancia el error de las 2 (lo que se ha movido seguro).
 * @param {object} e estado (ant: posición anterior, en metros, con su precisión).
 * @param {{t: number, precision: number, velocidad?: number|null}} pos posición.
 * @param {number} x posición en metros (geo.xy).
 * @param {number} y
 * @returns {number|null}
 */
function kmhDe(e, pos, x, y) {
  if (pos.velocidad !== null && pos.velocidad !== undefined) return pos.velocidad * 3.6;
  if (e.con_velocidad || !e.ant || !(pos.t > e.ant.t)) return null;
  const seguro = Math.max(0, Math.hypot(x - e.ant.x, y - e.ant.y) - pos.precision - (e.ant.p ?? 0));
  return (seguro / (pos.t - e.ant.t)) * 3.6;
}

/** Copia del estado (avanzar() no cambia el que recibe). */
function copia(e) {
  return { ...e, muestras: e.muestras.slice(), pasadas: { ...e.pasadas }, desfase: { ...e.desfase },
    avisados: { ...e.avisados }, sin_senal: { ...e.sin_senal } };
}

/** Pasa al tramo siguiente. */
function siguienteTramo(e) {
  e.k++;
  e.s = 0;
  e.subido = false;
  e.rapidas = 0;
  e.muestras = [];
  e.cerca_subida = false;
  e.espera_s = null;
}

/** Marca como pasada la parada q del tramo k con su hora (si se sabe) y anota el desfase. */
function marcar(e, g, k, q, hora) {
  e.pasadas[`${k}:${q}`] = hora === null ? null : Math.round(hora);
  if (hora !== null) e.desfase[k] = Math.round(hora - g.paradas[q].hora);
}

/**
 * Avisos de bajada del tramo k, cada uno 1 vez por tramo y nunca con la última ya alcanzada:
 * - "timbre" (toca el timbre: te bajas en la próxima): solo al pasar la penúltima parada, nunca
 *   antes (con un aviso antes de tiempo, la guagua pararía en la penúltima). En un tramo de 1
 *   parada, la penúltima es la de subida: salta al detectar la subida.
 * - "preparate" (te bajas en 2 paradas), solo en tramos de 2 paradas o más, con lo primero que
 *   pase: la antepenúltima pasada, la última a aviso_m o menos por el recorrido o a aviso_s o
 *   menos de su hora prevista. En un tramo de 2 paradas, la antepenúltima es la de subida.
 *   Si "timbre" salta antes (o a la vez), "preparate" ya no sale.
 * @param {object} e estado (se cambia: avisados).
 * @param {object} g tramo de prepararRuta().
 * @param {number} k índice del tramo.
 * @param {number} t hora de la posición.
 * @param {object} u umbrales.
 * @returns {object[]} avisos {tipo: "preparate"|"timbre", k, nombre, motivo}.
 */
function avisosDeBajada(e, g, k, t, u) {
  const n = g.paradas.length, ultima = g.paradas[n - 1], nombre = ultima.nombre;
  if (`${k}:${n - 1}` in e.pasadas || e.avisados[`${k}:timbre`]) return [];
  const pasada = (q) => q >= 0 && `${k}:${q}` in e.pasadas;
  if (pasada(n - 2)) {
    e.avisados[`${k}:timbre`] = true;
    e.avisados[`${k}:preparate`] = true;
    return [{ tipo: "timbre", k, nombre, motivo: "penultima" }];
  }
  if (n < 3 || e.avisados[`${k}:preparate`]) return [];
  const motivo = pasada(n - 3) ? "antepenultima"
    : ultima.s - e.s <= u.aviso_m ? "distancia"
    : t >= ultima.hora + (e.desfase[k] ?? 0) - u.aviso_s ? "hora" : null;
  if (!motivo) return [];
  e.avisados[`${k}:preparate`] = true;
  return [{ tipo: "preparate", k, nombre, motivo }];
}

/**
 * Avanza el seguimiento con una posición nueva.
 * @param {object} geo resultado de prepararRuta().
 * @param {object} estado estado actual (no se cambia).
 * @param {{lat: number, lon: number, precision: number, t: number, velocidad?: number|null}} pos
 *   posición: t en segundos del día de la consulta; velocidad en m/s (del GPS) o nada.
 * @param {object} [u] umbrales.
 * @returns {{estado: object, avisos: object[]}} avisos: {tipo: "preparate"|"timbre", k, nombre,
 *   motivo}, cada tipo 1 vez por tramo en guagua (ver avisosDeBajada).
 */
export function avanzar(geo, estado, pos, u = UMBRALES) {
  if (!(pos.precision <= u.precision_m) || estado.fin) return { estado, avisos: [] };
  const e = copia(estado), avisos = [];
  const [x, y] = geo.xy([pos.lat, pos.lon]);
  const kmh = kmhDe(e, pos, x, y);
  e.ant = { t: pos.t, x, y, p: pos.precision };
  if (pos.velocidad !== null && pos.velocidad !== undefined) e.con_velocidad = true;

  for (let vueltas = 0; vueltas < geo.tramos.length + 1; vueltas++) {
    const g = geo.tramos[e.k];
    if (!g) { e.fin = true; break; }
    const sig = geo.tramos[e.k + 1];

    if (g.tipo === "andar") {
      const p = proyectar(g, x, y);
      if (p.d <= u.andar_m) e.s = Math.max(e.s, p.s);
      if (!sig) {
        if (e.s >= g.largo - u.parada_m) e.fin = true;
        break;
      }
      // Ya en la parada de la guagua siguiente (o ya subido a ella): se pasa a esperarla
      const q = proyectar(sig, x, y, true);
      const enParada = q.d <= u.parada_m && Math.abs(q.s - sig.paradas[0].s) <= u.parada_m;
      const enMarcha = q.d <= u.subida_m && q.s > sig.paradas[0].s + u.pasada_m && kmh !== null && kmh > u.subida_kmh;
      if (e.s >= g.largo - u.parada_m || enParada || enMarcha) { siguienteTramo(e); continue; }
      break;
    }

    // Tramo en guagua: se busca solo hasta lo que se puede haber avanzado desde la última
    // posición sobre el recorrido (ventanaAvance)
    const s0 = g.paradas[0].s;
    const p = proyectar(g, x, y, true, e.subido ? e.s - u.parada_m : -Infinity, ventanaAvance(e, s0, pos.t, u));
    if (p.d <= u.cerca_m) {
      e.muestras.push({ t: pos.t, s: p.s });
      if (e.muestras.length > u.muestras) e.muestras.shift();
    }
    if (!e.subido) {
      e.cerca_subida = p.d <= u.cerca_m && Math.abs(p.s - s0) <= u.cerca_m;
      if (e.cerca_subida && !(kmh > u.subida_kmh)) e.espera_s = Math.max(e.espera_s ?? -Infinity, p.s);
      const rapida = p.d <= u.subida_m && p.s > s0 && kmh !== null && kmh > u.subida_kmh;
      e.rapidas = rapida ? e.rapidas + 1 : 0;
      if (e.rapidas < u.subida_n) {
        // ¿Bajado ya de la guagua anterior y andando hacia esta? No hay nada más que mirar
        break;
      }
      e.subido = true;
    }
    if (p.d <= u.cerca_m) e.s = Math.max(e.s, p.s);
    const n = g.paradas.length;
    let acabado = false;
    for (let q = 0; q < n; q++) {
      if (`${e.k}:${q}` in e.pasadas) continue;
      const ps = g.paradas[q].s, ultima = q === n - 1;
      let pasa = e.s >= ps + u.pasada_m;
      // La última: la guagua para en ella; basta con llegar y estar parado
      if (ultima && !pasa) pasa = e.s >= ps - u.pasada_m && kmh !== null && kmh < u.llegada_kmh;
      // ...o ya se va andando por el tramo siguiente
      if (ultima && !pasa && sig?.tipo === "andar") {
        const a = proyectar(sig, x, y);
        pasa = a.d <= u.subida_m && a.s >= u.parada_m;
      }
      if (!pasa) break;
      let hora = horaDePaso(e.muestras, ps);
      if (hora === null && ultima) hora = e.muestras.find((m) => m.s >= ps - u.pasada_m)?.t ?? null;
      // Subida esperando unos metros más allá del poste: ninguna pareja cruza la parada; vale
      // el último cruce del sitio donde se esperaba (la mayor distancia mientras se esperaba)
      if (hora === null && q === 0) hora = horaDePaso(e.muestras, Math.max(ps, e.espera_s ?? ps) + 1);
      marcar(e, g, e.k, q, hora);
      if (ultima) acabado = true;
    }
    avisos.push(...avisosDeBajada(e, g, e.k, pos.t, u));
    if (acabado) { siguienteTramo(e); if (!sig) { e.fin = true; break; } continue; }
    break;
  }
  return { estado: e, avisos };
}

/**
 * Hasta dónde (metros por el recorrido del tramo en guagua) puede haber llegado la guagua: desde
 * lo ya avanzado (o la parada de subida, si aún no se ha subido), avance_m más avance_ms por cada
 * segundo desde la última posición sobre el recorrido. Sin posiciones sobre él, sin límite.
 * @param {object} e estado (tramo en guagua).
 * @param {number} s0 metros de la parada de subida.
 * @param {number} t hora de la posición nueva (segundos).
 * @param {object} u umbrales.
 * @returns {number}
 */
export function ventanaAvance(e, s0, t, u = UMBRALES) {
  const ultima = e.muestras.at(-1);
  if (!ultima) return Infinity;
  return (e.subido ? e.s : s0) + u.avance_m + u.avance_ms * Math.max(0, t - ultima.t);
}

/**
 * Pérdida de señal al final de un tramo en guagua (p. ej. una estación subterránea): si la
 * última posición está a sin_senal_m o menos de la última parada, iba hacia ella y lleva
 * sin_senal_s o más sin llegar otra, la parada (y las que faltaran del tramo) se da por
 * alcanzada sin hora y se pasa al tramo siguiente. Si vuelve la señal, avanzar() sigue con él.
 * @param {object} geo resultado de prepararRuta().
 * @param {object} estado estado (no se cambia).
 * @param {number} ahora segundos del día de la consulta.
 * @param {object} [u] umbrales.
 * @returns {object} el mismo estado si no pasa nada; si no, uno nuevo.
 */
export function comprobarSilencio(geo, estado, ahora, u = UMBRALES) {
  const g = geo.tramos[estado.k];
  if (estado.fin || !g || g.tipo !== "guagua" || !estado.subido || !estado.ant) return estado;
  const n = g.paradas.length, ultima = g.paradas[n - 1], m = estado.muestras;
  if (`${estado.k}:${n - 1}` in estado.pasadas || ahora - estado.ant.t < u.sin_senal_s) return estado;
  // La última posición válida tiene que estar sobre este tramo, cerca de la parada y avanzando
  if (m.length < 2 || m.at(-1).t !== estado.ant.t || !(m.at(-1).s > m.at(-2).s)) return estado;
  if (ultima.s - estado.s > u.sin_senal_m) return estado;
  const e = copia(estado);
  g.paradas.forEach((p, q) => {
    const c = `${e.k}:${q}`;
    if (!(c in e.pasadas)) { e.pasadas[c] = null; e.sin_senal[c] = true; }
  });
  const ultimoTramo = e.k === geo.tramos.length - 1;
  siguienteTramo(e);
  if (ultimoTramo) e.fin = true;
  return e;
}

/**
 * True si el seguimiento dice que se está haciendo la ruta: en la parada de subida de una guagua
 * esperándola, o ya dentro. Sirve para encender los avisos solos (enruta.js), en el paso de
 * false a true, nunca con solo abrir la ruta.
 * @param {object} geo resultado de prepararRuta().
 * @param {object} estado estado del seguimiento.
 * @returns {boolean}
 */
export function haciendoRuta(geo, estado) {
  return !estado.fin && geo.tramos[estado.k]?.tipo === "guagua" && (estado.cerca_subida || estado.subido);
}

/**
 * Al abrir la ruta a mitad de trayecto: con la posición actual, en qué guagua se va y qué
 * paradas ya están pasadas (sin hora, salvo las guardadas). Solo si la posición está sobre el
 * recorrido de una guagua, más allá de su parada de subida, y en marcha (a más de subida_kmh):
 * parado junto a esa calle (un andén del intercambiador, o la casa en la calle de la guagua) no
 * se va en ella. Si no, el estado no cambia (enruta.js lo vuelve a intentar un rato, reanudar_s).
 * @param {object} geo resultado de prepararRuta().
 * @param {object} estado estado (el guardado o el inicial).
 * @param {object} pos posición.
 * @param {object} [u] umbrales.
 * @returns {object}
 */
export function reanudar(geo, estado, pos, u = UMBRALES) {
  if (!(pos.precision <= u.precision_m) || estado.fin) return estado;
  const [x, y] = geo.xy([pos.lat, pos.lon]);
  if (!(kmhDe(estado, pos, x, y) > u.subida_kmh)) return estado;
  let mejor = null;
  geo.tramos.forEach((g, k) => {
    if (g.tipo !== "guagua" || k < estado.k) return;
    const p = proyectar(g, x, y);
    if (p.d <= u.subida_m && p.s >= g.paradas[0].s + u.pasada_m && (!mejor || p.d < mejor.d)) mejor = { k, ...p };
  });
  if (!mejor || (mejor.k === estado.k && estado.subido && mejor.s <= estado.s)) return estado;
  const e = copia(estado);
  for (let k = 0; k <= mejor.k; k++) {
    const g = geo.tramos[k];
    if (g.tipo !== "guagua") continue;
    g.paradas.forEach((p, q) => {
      if ((k < mejor.k || p.s + u.pasada_m <= mejor.s) && !(`${k}:${q}` in e.pasadas)) e.pasadas[`${k}:${q}`] = null;
    });
  }
  Object.assign(e, { k: mejor.k, subido: true, s: mejor.s, rapidas: 0, muestras: [], cerca_subida: false });
  return e;
}

/**
 * Lo que se guarda en localStorage (sin las posiciones).
 * @param {object} e estado.
 * @returns {object}
 */
export function aGuardar(e) {
  return { k: e.k, subido: e.subido, s: Math.round(e.s), pasadas: e.pasadas, desfase: e.desfase,
    avisados: e.avisados, sin_senal: e.sin_senal, fin: e.fin };
}

/**
 * Fecha ISO `dias` días después de `fecha`.
 * @param {string} fecha fecha ISO.
 * @param {number} dias días (puede ser negativo).
 * @returns {string}
 */
export function sumarDias(fecha, dias) {
  const d = new Date(`${fecha}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

/**
 * Fechas reales de salida y de llegada de una ruta: las horas van desde las 00:00 de la fecha
 * de la consulta y pueden pasar de 24 h (de 23:50 a 00:20) o ser negativas.
 * @param {object} ruta resultado de rutaMapa().
 * @param {string} fecha fecha de la consulta (ISO).
 * @returns {{salida: string, llegada: string}}
 */
export function fechasDeRuta(ruta, fecha) {
  const ini = ruta.tramos[0]?.salida ?? 0, fin = ruta.tramos.at(-1)?.llegada ?? ini;
  return { salida: sumarDias(fecha, Math.floor(ini / 86400)), llegada: sumarDias(fecha, Math.floor(fin / 86400)) };
}

/** Tiempo que un viaje puede seguir después de su llegada programada, aunque pase de medianoche (s). */
export const RETRASO_MAX_S = 2 * 3600;

/**
 * Hasta cuándo puede seguir un viaje al que no se ha llegado: el final del día de llegada o, si se
 * llega tan tarde que con un retraso pasaría de medianoche, RETRASO_MAX_S después de la llegada
 * programada.
 * @param {object} ruta resultado de rutaMapa().
 * @returns {number} segundos desde las 00:00 de la fecha de la consulta.
 */
export function finDelViaje(ruta) {
  const llegada = ruta.tramos.at(-1)?.llegada ?? 0;
  return Math.max((Math.floor(llegada / 86400) + 1) * 86400, llegada + RETRASO_MAX_S);
}

/**
 * True si hay que seguir la ruta hoy: hoy es el día de salida del viaje, el de llegada o uno
 * en medio (una ruta de 23:50 a 00:20 se sigue los 2 días). Con la hora, también pasada la
 * medianoche del día de llegada si la guagua puede ir con retraso (finDelViaje).
 * @param {object} ruta resultado de rutaMapa().
 * @param {string} fecha fecha de la consulta.
 * @param {string} hoy fecha de hoy.
 * @param {number|null} [ahora] segundos desde las 00:00 de `fecha`; null: solo cuentan los días.
 * @returns {boolean}
 */
export function rutaActiva(ruta, fecha, hoy, ahora = null) {
  const { salida, llegada } = fechasDeRuta(ruta, fecha);
  return salida <= hoy && (ahora === null ? hoy <= llegada : ahora < finDelViaje(ruta));
}

/**
 * Clave de una ruta para guardar su seguimiento: líneas, paradas de subida y horas.
 * @param {object} ruta resultado de rutaMapa().
 * @returns {string}
 */
export function claveRuta(ruta) {
  return ruta.tramos.map((t) => (t.tipo === "guagua" ? `${t.linea.nombre}@${t.paradas[0].id}@${t.paradas[0].hora}` : "a")).join("|");
}

/**
 * Guarda el seguimiento de una ruta (por fecha de la consulta y ruta) y borra el de las rutas
 * que acabaron antes de hoy (cada una guarda su último día, `hasta`: una ruta de 23:50 a 00:20 se
 * conserva el 2.º día).
 * @param {object} guardado lo que había en localStorage ({fecha: {clave: estado}}) o null.
 * @param {string} fecha fecha de la consulta (ISO).
 * @param {string} clave claveRuta().
 * @param {object} e estado.
 * @param {string} hoy fecha de hoy (ISO).
 * @param {string} [hasta] último día del viaje (el de finDelViaje); sin él, el de la consulta.
 * @returns {object} lo que hay que guardar.
 */
export function guardarSeguimiento(guardado, fecha, clave, e, hoy, hasta = fecha) {
  const r = {};
  for (const [f, rutas] of Object.entries(guardado ?? {})) {
    if (!rutas || typeof rutas !== "object") continue;
    const vivas = Object.entries(rutas).filter(([, x]) => x && typeof x === "object" && (x.hasta ?? f) >= hoy);
    if (vivas.length) r[f] = Object.fromEntries(vivas);
  }
  r[fecha] = { ...(r[fecha] ?? {}), [clave]: { ...aGuardar(e), hasta } };
  return r;
}

/**
 * Seguimiento guardado de una ruta, o null.
 * @param {object} guardado lo que hay en localStorage.
 * @param {string} fecha fecha de la consulta.
 * @param {string} clave claveRuta().
 * @returns {object|null}
 */
export function leerSeguimiento(guardado, fecha, clave) {
  const e = guardado?.[fecha]?.[clave];
  return e && typeof e === "object" && Number.isInteger(e.k) ? e : null;
}

/**
 * Fecha local (ISO) de un momento.
 * @param {number} [ms] milisegundos (por defecto, ahora).
 * @returns {string}
 */
export function fechaISO(ms = Date.now()) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Segundos de `ms` desde las 00:00 de `fecha`, como los cuentan los horarios: la hora que marca el
 * reloj, más 24 h por cada día de diferencia. No vale restar milisegundos desde la medianoche: los
 * domingos de cambio de hora el día tiene 23 o 25 horas y saldrían 60 min de error.
 * @param {string} fecha fecha ISO.
 * @param {number} ms milisegundos (Date.now() o la marca de la posición).
 * @returns {number} negativo si es de un día anterior; más de 86400 si es de uno posterior.
 */
export function segundosDelDia(fecha, ms) {
  const [a, m, d] = fecha.split("-").map(Number), h = new Date(ms);
  const dias = (Date.UTC(h.getFullYear(), h.getMonth(), h.getDate()) - Date.UTC(a, m - 1, d)) / 86400000;
  return dias * 86400 + h.getHours() * 3600 + h.getMinutes() * 60 + h.getSeconds() + h.getMilliseconds() / 1000;
}

/**
 * Lo que se enseña: fase, paradas pasadas (hora real y diferencia en minutos), horas
 * previstas, desfase de cada tramo, llegada prevista y aviso de trasbordo.
 * @param {object} geo resultado de prepararRuta().
 * @param {object} e estado.
 * @param {object} [u] umbrales.
 * @returns {{fase: string, k: number, ultima: {k: number, q: number}|null, paradas: object,
 *   desfase: object, llegada: number|null, desfase_llegada: number, trasbordo: boolean,
 *   sale: {linea: string, hora: number}|null, progreso: {k: number, s: number}}}
 *   fase: "a_parada" | "esperando" | "en_guagua" | "a_destino" | "llegado".
 *   sale: con el trasbordo en peligro, la línea de la guagua siguiente y su salida (horario).
 *   paradas["k:q"]: {pasada, real, dif (min), prevista, sin_senal}.
 */
export function vistaSeguimiento(geo, e, u = UMBRALES) {
  const g = geo.tramos[e.k];
  const buses = geo.tramos.map((t, k) => (t.tipo === "guagua" ? k : -1)).filter((k) => k >= 0);
  let fase;
  if (e.fin || !g) fase = "llegado";
  else if (g.tipo === "andar") fase = buses.some((k) => k > e.k) ? "a_parada" : "a_destino";
  else if (e.subido) fase = "en_guagua";
  else fase = e.cerca_subida || e.k > 0 ? "esperando" : "a_parada";

  const paradas = {};
  let ultima = null;
  for (const k of buses) {
    const t = geo.tramos[k], d = e.desfase[k];
    t.paradas.forEach((p, q) => {
      const clave = `${k}:${q}`;
      if (clave in e.pasadas) {
        const real = e.pasadas[clave];
        paradas[clave] = { pasada: true, real, dif: real === null ? null : Math.round((real - p.hora) / 60), prevista: null,
          sin_senal: !!e.sin_senal?.[clave] };
        ultima = { k, q };
      } else {
        paradas[clave] = { pasada: false, real: null, dif: null, prevista: d === undefined ? null : p.hora + d };
      }
    });
  }

  // Llegada prevista y trasbordo: con el desfase del tramo en guagua en el que se va (o del
  // último con desfase conocido, si aún no se ha subido al siguiente)
  const final = geo.tramos.at(-1);
  let llegada = final ? final.llegada : null, desfaseLlegada = 0, trasbordo = false, sale = null;
  const actual = [...buses].reverse().find((k) => k <= e.k && e.desfase[k] !== undefined);
  if (actual !== undefined && !e.fin) {
    const d = e.desfase[actual], t = geo.tramos[actual];
    const terminado = `${actual}:${t.paradas.length - 1}` in e.pasadas;
    const siguiente = buses.find((k) => k > actual);
    if (siguiente === undefined) {
      if (!terminado || e.k > actual) { llegada += d; desfaseLlegada = d; }
    } else if (!terminado) {
      let andar = 0;
      for (let k = actual + 1; k < siguiente; k++) andar += geo.tramos[k].segundos;
      const llegaA = t.paradas.at(-1).hora + d + andar;
      trasbordo = geo.tramos[siguiente].paradas[0].hora - llegaA < u.margen_trasbordo_s;
      // En la tarjeta del aviso va la salida de la guagua del trasbordo, no la llegada al destino
      if (trasbordo) sale = { linea: geo.tramos[siguiente].linea, hora: geo.tramos[siguiente].paradas[0].hora };
    }
  }
  return { fase, k: e.k, ultima, paradas, desfase: { ...e.desfase }, llegada, desfase_llegada: desfaseLlegada, trasbordo, sale,
    progreso: { k: e.fin ? geo.tramos.length : e.k, s: e.s } };
}

/**
 * Horas de los cuadros del mapa: para el próximo trasbordo (si
 * queda alguno) y para el destino, la llegada prevista ahora y la "fija", la prevista al pasar
 * la primera parada del viaje (hasta entonces, la del horario). Como mucho 2 metas: con varios
 * trasbordos, solo el próximo.
 * Prevista: horario de la meta más el desfase actual de su guagua (la que llega a ella); sin
 * desfase conocido, el horario. Fija: horario más el desfase con el que se pasó la primera parada,
 * solo para las metas de esa misma guagua (las demás, el horario).
 * @param {object} geo resultado de prepararRuta().
 * @param {object} e estado.
 * @returns {Array<{tipo: "trasbordo"|"destino", prevista: number, fija: number}>} vacío si no hay
 *   guaguas o ya se ha llegado.
 */
export function horasMetas(geo, e) {
  const buses = geo.tramos.map((t, k) => (t.tipo === "guagua" ? k : -1)).filter((k) => k >= 0);
  if (!buses.length || e.fin) return [];
  // Desfase con el que se pasó la primera parada del viaje (subida de la primera guagua)
  const k0 = buses[0], real0 = e.pasadas[`${k0}:0`];
  const d0 = typeof real0 === "number" ? real0 - geo.tramos[k0].paradas[0].hora : null;
  const meta = (tipo, kb, horario) => {
    const d = e.desfase[kb];
    return { tipo, prevista: horario + (d ?? 0), fija: horario + (kb === k0 && d0 !== null ? d0 : 0) };
  };
  const metas = [];
  // Próximo trasbordo: la bajada de la primera guagua (que no sea la última) aún sin pasar
  const kt = buses.slice(0, -1).find((k) => !(`${k}:${geo.tramos[k].paradas.length - 1}` in e.pasadas));
  if (kt !== undefined) metas.push(meta("trasbordo", kt, geo.tramos[kt].paradas.at(-1).hora));
  const kl = buses.at(-1), final = geo.tramos.at(-1);
  metas.push(meta("destino", kl, final.llegada));
  return metas;
}

/** Peor precisión del GPS con la que "Recalcular desde aquí" acepta la posición (metros). */
export const RECALCULAR_PRECISION_M = 100;

/**
 * Por qué no se puede recalcular desde una posición ("" si se puede): sin posición del GPS, con
 * una precisión peor que RECALCULAR_PRECISION_M (saldrían paradas de otra calle) o fuera de la isla.
 * @param {{precision: number, lat: number, lon: number}|null} p última posición del GPS, o null.
 * @returns {string}
 */
export function motivoSinRecalcular(p) {
  if (!p) return "Aún no hay posición del GPS: espera unos segundos y repite.";
  if (p.precision > RECALCULAR_PRECISION_M) {
    return `La posición es poco precisa (±${Math.round(p.precision)} m): espera unos segundos y repite.`;
  }
  if (fueraDeGranCanaria(p)) return "Tu posición está fuera de Gran Canaria: desde ahí no hay rutas.";
  return "";
}

/**
 * Texto de los minutos que faltan hasta una hora prevista ("en 4 min"; "ahora" si ya es la
 * hora o ha pasado sin llegar).
 * @param {number} prevista hora prevista (segundos del día de la consulta).
 * @param {number} ahora hora actual (misma escala).
 * @returns {string}
 */
export function textoMinutos(prevista, ahora) {
  const m = Math.round((prevista - ahora) / 60);
  return m <= 0 ? "ahora" : `en ${m} min`;
}

/**
 * Cuenta atrás de "Sal a las ..." (lista de resultados y lista del mapa): "en 12 min", "ahora" y,
 * pasado más de 1 min de la hora, "ya pasó" (que se pinta en color de aviso, como "Vas justo").
 * @param {number} hora hora de salir (segundos del día de la consulta).
 * @param {number} ahora hora actual (misma escala).
 * @returns {{texto: string, paso: boolean}}
 */
export function cuentaSalida(hora, ahora) {
  const paso = hora < ahora - 60;
  return { texto: paso ? "ya pasó" : textoMinutos(hora, ahora), paso };
}

/**
 * Aviso de la tarjeta flotante del mapa, por prioridad:
 *   "timbre" (desde "Toca el timbre" hasta bajar), "preparate" (desde "Prepárate" hasta el
 *   timbre), "trasbordo" (puede perderse el trasbordo) y "sin_senal" (la última parada pasada se
 *   dio por alcanzada sin señal: desde ahí hasta subir a otra guagua, o hasta el final).
 * @param {object} geo resultado de prepararRuta().
 * @param {object} e estado.
 * @param {object} [v] vistaSeguimiento(geo, e) si ya está calculada.
 * @returns {{tipo: "timbre"|"preparate"|"trasbordo"|"sin_senal", nombre: string|null}|null}
 *   nombre: la parada de bajada (timbre y prepárate) o la alcanzada sin señal.
 */
export function avisoActual(geo, e, v = vistaSeguimiento(geo, e)) {
  if (v.fase === "en_guagua") {
    const nombre = geo.tramos[e.k].paradas.at(-1).nombre;
    if (e.avisados[`${e.k}:timbre`]) return { tipo: "timbre", nombre };
    if (e.avisados[`${e.k}:preparate`]) return { tipo: "preparate", nombre };
  }
  if (v.trasbordo) return { tipo: "trasbordo", nombre: null };
  const u = v.ultima;
  if (v.fase !== "en_guagua" && u && v.paradas[`${u.k}:${u.q}`].sin_senal) {
    return { tipo: "sin_senal", nombre: geo.tramos[u.k].paradas[u.q].nombre };
  }
  return null;
}

/**
 * Punto de corte de una línea a `s` metros: índice del vértice anterior y el punto [lat, lon].
 * @param {Array<[number, number]>} puntos [lat, lon].
 * @param {number[]} acum distancia acumulada de cada vértice (de prepararRuta()).
 * @param {number} s metros.
 * @returns {{i: number, punto: [number, number]}}
 */
export function cortarEn(puntos, acum, s) {
  if (s <= 0) return { i: 0, punto: puntos[0] };
  for (let i = 0; i + 1 < puntos.length; i++) {
    if (acum[i + 1] >= s) {
      const f = acum[i + 1] > acum[i] ? (s - acum[i]) / (acum[i + 1] - acum[i]) : 0;
      const [a, b] = [puntos[i], puntos[i + 1]];
      return { i, punto: [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])] };
    }
  }
  return { i: puntos.length - 1, punto: puntos.at(-1) };
}
