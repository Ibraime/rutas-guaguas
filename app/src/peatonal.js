// Grafo peatonal (peatonal.bin): lectura, enganche de puntos libres y caminos más cortos.
// Port exacto de pipeline/raptor_ref/peatonal.py (formato y reglas, en su docstring): mismas
// operaciones en el mismo orden (solo +, -, *, / y raíz cuadrada) y distancias de los caminos en
// decímetros enteros, así que Python y JS dan los mismos metros y segundos.
// Sirve para los tramos andando desde o hasta un punto libre ("Mi ubicación", un sitio o un
// punto del mapa): el camino real por calles en vez de la línea recta x factor.

const MAGIA = "PEA1";
const VERSION = 1;
export const PREFERENCIA = 3, ACERA = 4, NUNCA = 8, SIN_ENGANCHE = 16, CANDIDATA = 32;
const CELDA_M = 100.0; // rejilla de las vías candidatas, para buscar las cercanas
export const INF = 2 ** 31 - 1; // "sin camino" (en decímetros)

/** Lector de varints sobre un Uint8Array. */
class Lector {
  /**
   * @param {Uint8Array} datos bytes.
   * @param {number} pos posición inicial.
   */
  constructor(datos, pos) {
    this.d = datos;
    this.p = pos;
  }

  /** Siguiente entero sin signo (LEB128). @returns {number} */
  varint() {
    let r = 0, m = 1, c;
    do {
      c = this.d[this.p++];
      r += (c & 0x7f) * m;
      m *= 128;
    } while (c >= 0x80);
    return r;
  }

  /** Siguiente entero con signo (zigzag). @returns {number} */
  zz() {
    const n = this.varint();
    return n % 2 ? -(n + 1) / 2 : n / 2;
  }
}

/**
 * Decodifica peatonal.bin (sin comprimir).
 * @param {ArrayBuffer|Uint8Array} buffer contenido del fichero.
 * @returns {object} grafo (arrays tipados; ver GrafoPie en peatonal.py).
 */
export function leerPeatonal(buffer) {
  const d = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (String.fromCharCode(d[0], d[1], d[2], d[3]) !== MAGIA) throw new Error("No es un grafo peatonal (peatonal.bin)");
  const r = new Lector(d, 4);
  if (r.varint() !== VERSION) throw new Error("Versión del grafo peatonal desconocida");
  const n = r.varint(), m = r.varint(), k = r.varint();
  const radioDm = r.varint(), variasDm = r.varint(), corteDm = r.varint();
  const lat0 = r.zz(), lon0 = r.zz();
  const vista = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const kx = vista.getFloat64(r.p, true), ky = vista.getFloat64(r.p + 8, true);
  r.p += 16;
  const latE5 = new Int32Array(n), lonE5 = new Int32Array(n);
  let acum = lat0;
  for (let i = 0; i < n; i++) { acum += r.zz(); latE5[i] = acum; }
  acum = lon0;
  for (let i = 0; i < n; i++) { acum += r.zz(); lonE5[i] = acum; }
  const x = new Float64Array(n), y = new Float64Array(n);
  for (let i = 0; i < n; i++) { x[i] = (lonE5[i] - lon0) * kx; y[i] = (latE5[i] - lat0) * ky; }
  const a = new Int32Array(m), b = new Int32Array(m), largo = new Int32Array(m), grupo = new Int32Array(m);
  acum = 0;
  for (let e = 0; e < m; e++) { acum += r.varint(); a[e] = acum; }
  for (let e = 0; e < m; e++) b[e] = a[e] + r.varint();
  for (let e = 0; e < m; e++) largo[e] = r.varint();
  const clase = d.slice(r.p, r.p + m);
  r.p += m;
  const geoIni = new Int32Array(m + 1);
  for (let e = 0; e < m; e++) geoIni[e + 1] = geoIni[e] + r.varint();
  const total = geoIni[m], geoLat = new Int32Array(total), geoLon = new Int32Array(total);
  for (let e = 0; e < m; e++) {
    let la = latE5[a[e]], lo = lonE5[a[e]];
    for (let i = geoIni[e]; i < geoIni[e + 1]; i++) {
      la += r.zz();
      lo += r.zz();
      geoLat[i] = la;
      geoLon[i] = lo;
    }
  }
  let nuevas = 0;
  for (let e = 0; e < m; e++) {
    const ref = r.varint();
    if (ref) grupo[e] = grupo[e - ref];
    else grupo[e] = nuevas++;
  }
  const paradas = new Map(), texto = new TextDecoder();
  for (let i = 0; i < k; i++) {
    const largoId = r.varint();
    const sid = texto.decode(d.subarray(r.p, r.p + largoId));
    r.p += largoId;
    paradas.set(sid, r.varint());
  }
  const geoX = new Float64Array(total), geoY = new Float64Array(total);
  for (let i = 0; i < total; i++) { geoX[i] = (geoLon[i] - lon0) * kx; geoY[i] = (geoLat[i] - lat0) * ky; }
  // CSR no dirigido: cada arista en la lista de sus 2 extremos
  const adyIni = new Int32Array(n + 1);
  for (let e = 0; e < m; e++) { adyIni[a[e] + 1]++; adyIni[b[e] + 1]++; }
  for (let i = 0; i < n; i++) adyIni[i + 1] += adyIni[i];
  const ady = new Int32Array(adyIni[n]), pos = adyIni.slice(0, n);
  for (let e = 0; e < m; e++) { ady[pos[a[e]]++] = e; ady[pos[b[e]]++] = e; }
  const g = { radio_m: radioDm / 10, radio_varias_m: variasDm / 10, corte_dm: corteDm, lat0, lon0, kx, ky, latE5, lonE5,
    x, y, a, b, largo, clase, grupo, geoIni, geoLat, geoLon, geoX, geoY, adyIni, ady, paradas, celdas: new Map() };
  rejilla(g);
  return g;
}

/**
 * Puntos de la geometría de la arista e en metros locales, de a a b: [x0, y0, x1, y1, ...].
 * @param {object} g grafo.
 * @param {number} e arista.
 * @returns {number[]}
 */
function puntos(g, e) {
  const ps = [g.x[g.a[e]], g.y[g.a[e]]];
  for (let i = g.geoIni[e]; i < g.geoIni[e + 1]; i++) ps.push(g.geoX[i], g.geoY[i]);
  ps.push(g.x[g.b[e]], g.y[g.b[e]]);
  return ps;
}

/** Clave de una celda de la rejilla. */
const celda = (cx, cy) => `${cx},${cy}`;

/**
 * Reparte las aristas candidatas en celdas de CELDA_M (por su caja).
 * @param {object} g grafo (se le añaden las celdas).
 */
function rejilla(g) {
  for (let e = 0; e < g.a.length; e++) {
    if (!(g.clase[e] & CANDIDATA)) continue;
    const ps = puntos(g, e);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < ps.length; i += 2) {
      x0 = Math.min(x0, ps[i]); x1 = Math.max(x1, ps[i]);
      y0 = Math.min(y0, ps[i + 1]); y1 = Math.max(y1, ps[i + 1]);
    }
    for (let cx = Math.floor(x0 / CELDA_M); cx <= Math.floor(x1 / CELDA_M); cx++) {
      for (let cy = Math.floor(y0 / CELDA_M); cy <= Math.floor(y1 / CELDA_M); cy++) {
        const c = celda(cx, cy);
        const lista = g.celdas.get(c);
        if (lista) lista.push(e);
        else g.celdas.set(c, [e]);
      }
    }
  }
}

/**
 * (lat, lon) en grados -> metros locales del grafo.
 * @param {object} g grafo.
 * @param {number} lat latitud.
 * @param {number} lon longitud.
 * @returns {[number, number]}
 */
export function aLocal(g, lat, lon) {
  return [(lon * 100000.0 - g.lon0) * g.kx, (lat * 100000.0 - g.lat0) * g.ky];
}

/**
 * Punto de la arista e más cercano a (px, py).
 * @param {object} g grafo.
 * @param {number} e arista.
 * @param {number} px x del punto (metros locales).
 * @param {number} py y del punto.
 * @returns {[number, number, number, number]} distancia, fracción de la geometría desde a,
 *   segmento y posición t en el segmento.
 */
export function proyectar(g, e, px, py) {
  const ps = puntos(g, e);
  let mejor = Infinity, posMejor = 0.0, seg = 0, tMejor = 0.0, acum = 0.0;
  for (let i = 0; i + 3 < ps.length; i += 2) {
    const ax = ps[i], ay = ps[i + 1], bx = ps[i + 2], by = ps[i + 3];
    const dx = bx - ax, dy = by - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 === 0 ? 0.0 : Math.max(0.0, Math.min(1.0, ((px - ax) * dx + (py - ay) * dy) / l2));
    const qx = ax + t * dx - px, qy = ay + t * dy - py;
    const d = Math.sqrt(qx * qx + qy * qy);
    const lseg = Math.sqrt(l2);
    if (d < mejor) { mejor = d; posMejor = acum + t * lseg; seg = i / 2; tMejor = t; }
    acum += lseg;
  }
  return [mejor, acum > 0 ? posMejor / acum : 0.0, seg, tMejor];
}

/**
 * [distancia, fracción, arista] de las candidatas a radio o menos del punto.
 * @param {object} g grafo.
 * @param {number} px x del punto.
 * @param {number} py y del punto.
 * @param {number} radio metros.
 * @returns {Array<[number, number, number]>}
 */
function cercanas(g, px, py, radio) {
  const vistas = new Set(), salida = [];
  for (let cx = Math.floor((px - radio) / CELDA_M); cx <= Math.floor((px + radio) / CELDA_M); cx++) {
    for (let cy = Math.floor((py - radio) / CELDA_M); cy <= Math.floor((py + radio) / CELDA_M); cy++) {
      for (const e of g.celdas.get(celda(cx, cy)) ?? []) {
        if (vistas.has(e)) continue;
        vistas.add(e);
        const [d, frac] = proyectar(g, e, px, py);
        if (d <= radio) salida.push([d, frac, e]);
      }
    }
  }
  return salida;
}

/**
 * Vías a las que se une un punto libre, con la regla de osm_red.enganchar_pie (ver
 * pipeline/raptor_ref/peatonal.py).
 * @param {object} g grafo.
 * @param {number} lat latitud.
 * @param {number} lon longitud.
 * @returns {Array<[number, number, number]>} [arista, fracción desde a, coste de la unión en dm].
 *   Vacío si no hay ninguna vía candidata a corte_dm o menos (el móvil en otra isla, p. ej.).
 */
export function enganchar(g, lat, lon) {
  const [px, py] = aLocal(g, lat, lon);
  let cerca = cercanas(g, px, py, Math.max(g.radio_m, g.radio_varias_m));
  const acera = cerca.some(([d, , e]) => d <= g.radio_varias_m && g.clase[e] & ACERA);
  const prohibida = acera ? SIN_ENGANCHE : NUNCA;
  const porVia = new Map();
  for (const [d, frac, e] of cerca) {
    if (d <= g.radio_varias_m && !(g.clase[e] & prohibida)) {
      const v = g.grupo[e], ya = porVia.get(v);
      if (!ya || d < ya[0] || (d === ya[0] && e < ya[1])) porVia.set(v, [d, e, frac]);
    }
  }
  if (porVia.size) {
    return [...porVia.values()].sort((p, q) => p[0] - q[0] || p[1] - q[1])
      .map(([d, e, frac]) => [e, frac, Math.floor(d * 10 + 0.5)]);
  }
  let mejor = null;
  for (const [d, frac, e] of cerca) {
    if (d > g.radio_m) continue;
    const c = g.clase[e] & PREFERENCIA;
    if (!mejor || c < mejor[0] || (c === mejor[0] && (d < mejor[1] || (d === mejor[1] && e < mejor[2])))) mejor = [c, d, e, frac];
  }
  if (mejor) return [[mejor[2], mejor[3], 0]];
  // La más cercana: radios crecientes hasta que la mejor quede dentro (antes no es segura), y
  // como mucho corte_dm
  const corteM = g.corte_dm / 10;
  for (let radio = Math.min(2 * CELDA_M, corteM); ; radio = Math.min(2 * radio, corteM)) {
    cerca = cercanas(g, px, py, radio);
    if (cerca.length) {
      let m = cerca[0];
      for (const c of cerca) if (c[0] < m[0] || (c[0] === m[0] && c[2] < m[2])) m = c;
      return [[m[2], m[1], 0]];
    }
    if (radio >= corteM) return [];
  }
}

/**
 * Nodo del grafo de cada parada de la red (-1 si no está: se usa la línea recta).
 * @param {object} g grafo.
 * @param {string[]} stopIds paradas de la red, en su orden.
 * @returns {Int32Array}
 */
export function nodosDeParadas(g, stopIds) {
  return Int32Array.from(stopIds, (s) => g.paradas.get(s) ?? -1);
}

/**
 * Decímetros desde a hasta el punto de la arista e en esa fracción de su geometría.
 * @param {object} g grafo.
 * @param {number} e arista.
 * @param {number} frac fracción (0-1).
 * @returns {number}
 */
export function posicion(g, e, frac) {
  return Math.min(g.largo[e], Math.max(0, Math.floor(g.largo[e] * frac + 0.5)));
}

/**
 * Extremos de las aristas enganchadas, con los dm desde el punto (unión + trozo de arista).
 * @param {object} g grafo.
 * @param {Array<[number, number, number]>} enganche de enganchar().
 * @returns {Array<[number, number]>} [nodo, dm].
 */
export function fuentes(g, enganche) {
  const salida = [];
  for (const [e, frac, c] of enganche) {
    const p = posicion(g, e, frac);
    salida.push([g.a[e], c + p], [g.b[e], c + g.largo[e] - p]);
  }
  return salida;
}

/** Montículo binario de (distancia, nodo, vía de llegada), por distancia y luego nodo. */
class Monticulo {
  constructor() {
    this.d = [];
    this.n = [];
    this.v = [];
  }

  /** Menor (d, n) primero. */
  menor(i, j) {
    return this.d[i] < this.d[j] || (this.d[i] === this.d[j] && this.n[i] < this.n[j]);
  }

  /** Intercambia 2 posiciones. */
  cambiar(i, j) {
    [this.d[i], this.d[j]] = [this.d[j], this.d[i]];
    [this.n[i], this.n[j]] = [this.n[j], this.n[i]];
    [this.v[i], this.v[j]] = [this.v[j], this.v[i]];
  }

  /** Mete una entrada. */
  meter(d, n, v) {
    this.d.push(d);
    this.n.push(n);
    this.v.push(v);
    let i = this.d.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.menor(i, p)) break;
      this.cambiar(i, p);
      i = p;
    }
  }

  /** Saca el menor: [d, n, v]. */
  sacar() {
    const r = [this.d[0], this.n[0], this.v[0]], ud = this.d.pop(), un = this.n.pop(), uv = this.v.pop();
    if (this.d.length) {
      this.d[0] = ud;
      this.n[0] = un;
      this.v[0] = uv;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, rr = l + 1;
        let m = i;
        if (l < this.d.length && this.menor(l, m)) m = l;
        if (rr < this.d.length && this.menor(rr, m)) m = rr;
        if (m === i) break;
        this.cambiar(i, m);
        i = m;
      }
    }
    return r;
  }

  /** Cuántos quedan. */
  get size() {
    return this.d.length;
  }
}

/**
 * Distancia (dm) desde los orígenes a cada nodo alcanzable a corteDm o menos.
 * @param {object} g grafo.
 * @param {Array<[number, number]>} origenes [nodo, dm iniciales].
 * @param {number} corteDm distancia máxima.
 * @param {Int32Array|null} [pred] si se da, la arista por la que se llega a cada nodo (-1 - k:
 *   el origen k).
 * @returns {Int32Array} distancia de cada nodo (-1 = no alcanzado).
 */
export function dijkstra(g, origenes, corteDm, pred = null) {
  const dist = new Int32Array(g.x.length).fill(-1), cola = new Monticulo();
  origenes.forEach(([u, d], k) => { if (d <= corteDm) cola.meter(d, u, -1 - k); });
  while (cola.size) {
    const [d, u, via] = cola.sacar();
    if (dist[u] >= 0) continue;
    dist[u] = d;
    if (pred) pred[u] = via;
    for (let k = g.adyIni[u]; k < g.adyIni[u + 1]; k++) {
      const e = g.ady[k], v = g.a[e] === u ? g.b[e] : g.a[e], nd = d + g.largo[e];
      if (nd <= corteDm && dist[v] < 0) cola.meter(nd, v, e);
    }
  }
  return dist;
}

/**
 * Engancha un punto libre al grafo, sin calcular distancias: basta para caminoDesde(), que hace
 * su propio Dijkstra (con desdePunto se haría 2 veces).
 * @param {object} g grafo.
 * @param {number} lat latitud.
 * @param {number} lon longitud.
 * @returns {{lat: number, lon: number, enganche: Array, fuentes: Array}}
 */
export function enganchePunto(g, lat, lon) {
  const enganche = enganchar(g, lat, lon);
  return { lat, lon, enganche, fuentes: fuentes(g, enganche) };
}

/**
 * Engancha un punto libre y calcula sus distancias por el grafo hasta corte_dm.
 * @param {object} g grafo.
 * @param {number} lat latitud.
 * @param {number} lon longitud.
 * @returns {{lat: number, lon: number, enganche: Array, fuentes: Array, dist: Int32Array}}
 */
export function desdePunto(g, lat, lon) {
  const p = enganchePunto(g, lat, lon);
  return { ...p, dist: dijkstra(g, p.fuentes, g.corte_dm) };
}

/**
 * Decímetros del camino más corto entre 2 puntos libres (INF si pasa de corte_dm).
 * @param {object} g grafo.
 * @param {object} o punto de salida (desdePunto).
 * @param {object} d punto de llegada (desdePunto).
 * @returns {number}
 */
export function entrePuntos(g, o, d) {
  let mejor = INF;
  for (const [u, c] of d.fuentes) if (o.dist[u] >= 0) mejor = Math.min(mejor, o.dist[u] + c);
  // Los 2 enganchados a la misma arista: por ella, sin pasar por sus extremos
  for (const [e1, f1, c1] of o.enganche) {
    for (const [e2, f2, c2] of d.enganche) {
      if (e1 === e2) mejor = Math.min(mejor, c1 + c2 + Math.abs(posicion(g, e1, f1) - posicion(g, e2, f2)));
    }
  }
  return mejor <= g.corte_dm ? mejor : INF;
}

/**
 * Vértices de la arista e en grados [lat, lon], de a a b.
 * @param {object} g grafo.
 * @param {number} e arista.
 * @returns {Array<[number, number]>}
 */
function verticesGrados(g, e) {
  const v = [[g.latE5[g.a[e]] / 1e5, g.lonE5[g.a[e]] / 1e5]];
  for (let i = g.geoIni[e]; i < g.geoIni[e + 1]; i++) v.push([g.geoLat[i] / 1e5, g.geoLon[i] / 1e5]);
  v.push([g.latE5[g.b[e]] / 1e5, g.lonE5[g.b[e]] / 1e5]);
  return v;
}

/**
 * Trozo de la arista enganchada entre el punto y uno de sus extremos: el punto, su proyección
 * sobre la arista y los vértices hasta el extremo.
 * @param {object} g grafo.
 * @param {object} pie punto (desdePunto).
 * @param {number} e arista enganchada.
 * @param {boolean} haciaB true: hasta b; false: hasta a.
 * @returns {Array<[number, number]>}
 */
function trozoEnganche(g, pie, e, haciaB) {
  const [px, py] = aLocal(g, pie.lat, pie.lon);
  const [, , seg, t] = proyectar(g, e, px, py), v = verticesGrados(g, e);
  const q = [v[seg][0] + t * (v[seg + 1][0] - v[seg][0]), v[seg][1] + t * (v[seg + 1][1] - v[seg][1])];
  return [[pie.lat, pie.lon], q, ...(haciaB ? v.slice(seg + 1) : v.slice(0, seg + 1).reverse())];
}

/**
 * Camino a pie (para dibujarlo) desde un punto libre hasta una parada (nodo), hasta la más
 * cercana de varias, o hasta otro punto libre. Mismos metros que lugarDeCoordenadas y entrePuntos.
 * @param {object} g grafo.
 * @param {object} pie punto de salida (desdePunto).
 * @param {{nodos?: number[], pie?: object}} destino nodos (paradas; -1 = no está) u otro punto.
 * @returns {{dm: number, puntos: Array<[number, number]>}|null} null sin camino de corte_dm o menos.
 */
export function caminoDesde(g, pie, destino) {
  const pred = new Int32Array(g.x.length), dist = dijkstra(g, pie.fuentes, g.corte_dm, pred);
  // Llegada: el nodo de menos distancia (más lo que falte hasta el otro punto)
  let mejor = INF, fin = -1, finK = -1;
  if (destino.pie) {
    destino.pie.fuentes.forEach(([u, c], k) => { if (dist[u] >= 0 && dist[u] + c < mejor) { mejor = dist[u] + c; fin = u; finK = k; } });
    // Los 2 en la misma arista: directo por ella, si es más corto
    let directo = null;
    for (const [e1, f1, c1] of pie.enganche) {
      for (const [e2, f2, c2] of destino.pie.enganche) {
        const p1 = posicion(g, e1, f1), p2 = posicion(g, e2, f2), m = c1 + c2 + Math.abs(p1 - p2);
        if (e1 === e2 && m < (directo?.m ?? INF)) directo = { e: e1, m, adelante: p2 > p1 };
      }
    }
    if (directo && directo.m < mejor && directo.m <= g.corte_dm) {
      const { e, m, adelante } = directo;
      const ida = trozoEnganche(g, pie, e, adelante), vuelta = trozoEnganche(g, destino.pie, e, !adelante).reverse();
      // De la proyección del 1.º a la del 2.º: los vértices que quedan entre las 2
      const [ax, ay] = aLocal(g, pie.lat, pie.lon), [bx, by] = aLocal(g, destino.pie.lat, destino.pie.lon);
      const s1 = proyectar(g, e, ax, ay)[2], s2 = proyectar(g, e, bx, by)[2], v = verticesGrados(g, e);
      const medio = adelante ? v.slice(s1 + 1, s2 + 1) : v.slice(s2 + 1, s1 + 1).reverse();
      return { dm: m, puntos: [ida[0], ida[1], ...medio, vuelta.at(-2), vuelta.at(-1)] };
    }
  } else {
    for (const u of destino.nodos ?? []) if (u >= 0 && dist[u] >= 0 && dist[u] < mejor) { mejor = dist[u]; fin = u; }
  }
  if (fin < 0 || mejor > g.corte_dm) return null;
  // Aristas del camino, del final al principio, hasta un origen (un extremo de una arista enganchada)
  const aristas = [];
  let u = fin;
  while (pred[u] >= 0) {
    const e = pred[u];
    aristas.push(e);
    u = g.a[e] === u ? g.b[e] : g.a[e];
  }
  const k = -1 - pred[u], [e0] = pie.enganche[k >> 1];
  const puntos = trozoEnganche(g, pie, e0, k % 2 === 1);
  let nodo = u;
  for (const e of aristas.reverse()) {
    const v = verticesGrados(g, e), haciaB = g.a[e] === nodo;
    puntos.push(...(haciaB ? v : v.reverse()).slice(1));
    nodo = haciaB ? g.b[e] : g.a[e];
  }
  if (destino.pie) {
    const [e1] = destino.pie.enganche[finK >> 1];
    puntos.push(...trozoEnganche(g, destino.pie, e1, finK % 2 === 1).reverse().slice(1));
  }
  return { dm: mejor, puntos };
}
