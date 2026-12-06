// Seguimiento en ruta: con la ruta dibujada (rutaMapa) y las posiciones del GPS, en qué tramo se
// va, qué paradas se han pasado y a qué hora, y la predicción del resto. Puro: sin DOM ni GPS (se
// prueba en Node con un trayecto grabado). Las horas de paso son solo para la pantalla: no se
// usan para medir los horarios (eso sale de GPS Logger, pipeline/analizar_gps.py).
//
// Horas: segundos desde las 00:00 del día de la consulta (como las del router; las de después de
// medianoche pasan de 86400).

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
  muestras: 300,       // posiciones guardadas del tramo en guagua (para interpolar)
};

/**
 * Prepara la ruta: cada tramo en metros (x, y) con la distancia acumulada, y las paradas de
 * cada guagua con su distancia sobre el recorrido.
 * @param {object} ruta resultado de rutaMapa().
 * @returns {{tramos: object[], xy: function([number, number]): [number, number]}}
 */
export function prepararRuta(ruta) {
  const lat0 = ruta.tramos[0]?.puntos[0]?.[0] ?? 28;
  const kx = M_LON * Math.cos((lat0 * Math.PI) / 180);
  const xy = ([la, lo]) => [lo * kx, la * M_LAT];
  const latlon = ([x, y]) => [y / M_LAT, x / kx];
  const tramos = ruta.tramos.map((t) => {
    const ps = t.puntos.map(xy), acum = [0];
    for (let i = 1; i < ps.length; i++) acum.push(acum[i - 1] + Math.hypot(ps[i][0] - ps[i - 1][0], ps[i][1] - ps[i - 1][1]));
    const g = { tipo: t.tipo, ps, acum, largo: acum.at(-1), salida: t.salida, llegada: t.llegada, segundos: t.segundos ?? 0 };
    if (t.tipo === "guagua") g.paradas = t.paradas.map((p) => ({ s: acum[p.vertice], hora: p.hora, nombre: p.nombre }));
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
    fin: guardado?.fin ?? false, cerca_subida: false, espera_s: null };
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
  let v = pos.velocidad ?? null;
  if (v === null && e.ant && pos.t > e.ant.t) v = Math.hypot(x - e.ant.x, y - e.ant.y) / (pos.t - e.ant.t);
  e.ant = { t: pos.t, x, y };
  const kmh = v === null ? null : v * 3.6;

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

    // Tramo en guagua
    const p = proyectar(g, x, y, true, e.subido ? e.s - u.parada_m : -Infinity);
    const s0 = g.paradas[0].s;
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
 * Al abrir la ruta a mitad de trayecto: con la posición actual, en qué guagua se va y qué
 * paradas ya están pasadas (sin hora, salvo las guardadas). Solo si la posición está sobre el
 * recorrido de una guagua, más allá de su parada de subida; si no, el estado no cambia.
 * @param {object} geo resultado de prepararRuta().
 * @param {object} estado estado (el guardado o el inicial).
 * @param {object} pos posición.
 * @param {object} [u] umbrales.
 * @returns {object}
 */
export function reanudar(geo, estado, pos, u = UMBRALES) {
  if (!(pos.precision <= u.precision_m) || estado.fin) return estado;
  const [x, y] = geo.xy([pos.lat, pos.lon]);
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

/**
 * True si hay que seguir la ruta hoy: hoy es el día de salida del viaje, el de llegada o uno
 * en medio (una ruta de 23:50 a 00:20 se sigue los 2 días).
 * @param {object} ruta resultado de rutaMapa().
 * @param {string} fecha fecha de la consulta.
 * @param {string} hoy fecha de hoy.
 * @returns {boolean}
 */
export function rutaActiva(ruta, fecha, hoy) {
  const { salida, llegada } = fechasDeRuta(ruta, fecha);
  return salida <= hoy && hoy <= llegada;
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
 * que llegaron antes de hoy (cada una guarda su fecha de llegada, `hasta`: una ruta de 23:50 a
 * 00:20 se conserva el 2.º día).
 * @param {object} guardado lo que había en localStorage ({fecha: {clave: estado}}) o null.
 * @param {string} fecha fecha de la consulta (ISO).
 * @param {string} clave claveRuta().
 * @param {object} e estado.
 * @param {string} hoy fecha de hoy (ISO).
 * @param {string} [hasta] fecha de llegada de la ruta (fechasDeRuta); sin ella, la de la consulta.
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
 * Segundos de `ms` desde las 00:00 (hora local) de `fecha`.
 * @param {string} fecha fecha ISO.
 * @param {number} ms milisegundos (Date.now() o la marca de la posición).
 * @returns {number}
 */
export function segundosDelDia(fecha, ms) {
  const [a, m, d] = fecha.split("-").map(Number);
  return (ms - new Date(a, m - 1, d).getTime()) / 1000;
}

/**
 * Lo que se enseña: fase, paradas pasadas (hora real y diferencia en minutos), horas
 * previstas, desfase de cada tramo, llegada prevista y aviso de trasbordo.
 * @param {object} geo resultado de prepararRuta().
 * @param {object} e estado.
 * @param {object} [u] umbrales.
 * @returns {{fase: string, k: number, ultima: {k: number, q: number}|null, paradas: object,
 *   desfase: object, llegada: number|null, desfase_llegada: number, trasbordo: boolean,
 *   progreso: {k: number, s: number}}}
 *   fase: "a_parada" | "esperando" | "en_guagua" | "a_destino" | "llegado".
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
  let llegada = final ? final.llegada : null, desfaseLlegada = 0, trasbordo = false;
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
    }
  }
  return { fase, k: e.k, ultima, paradas, desfase: { ...e.desfase }, llegada, desfase_llegada: desfaseLlegada, trasbordo,
    progreso: { k: e.fin ? geo.tramos.length : e.k, s: e.s } };
}

/** Peor precisión del GPS con la que "Recalcular desde aquí" acepta la posición (metros). */
export const RECALCULAR_PRECISION_M = 100;

/**
 * Por qué no se puede recalcular desde una posición ("" si se puede): sin posición del GPS o
 * con una precisión peor que RECALCULAR_PRECISION_M (saldrían paradas de otra calle).
 * @param {{precision: number}|null} p última posición del GPS, o null.
 * @returns {string}
 */
export function motivoSinRecalcular(p) {
  if (!p) return "Aún no hay posición del GPS: espera unos segundos y repite.";
  if (p.precision > RECALCULAR_PRECISION_M) {
    return `La posición es poco precisa (±${Math.round(p.precision)} m): espera unos segundos y repite.`;
  }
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
