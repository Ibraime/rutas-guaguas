// Qué se dibuja de una ruta: marcas (subida, trasbordo, última bajada y destino) y geometría
// en GeoJSON. Sin DOM ni librería de mapa: se prueba en Node.

/**
 * Punto de una parada sobre el recorrido dibujado ([lat, lon]): el vértice del trazo donde queda
 * (la parada del GTFS está en la acera, a unos metros de la línea). Sin vértice, la parada.
 * @param {object} t tramo en guagua de rutaMapa() ({puntos, paradas}).
 * @param {object} p parada del tramo ({lat, lon, vertice}).
 * @returns {[number, number]}
 */
export function enLinea(t, p) {
  return t.puntos[p.vertice] ?? [p.lat, p.lon];
}

/**
 * Clasifica las bajadas de una ruta y calcula la marca de destino.
 * Tipos de bajada: "trasbordo" (hay otra guagua después), "destino" (la última, en el propio
 * destino) o "bajada" (la última, y aún queda un tramo andando).
 * @param {object} ruta resultado de rutaMapa().
 * @returns {{bajadas: Array<{tipo: string, siguiente: string|null}>, destino: object}}
 *   bajadas: una por guagua, en orden. destino: {lat, lon, hora, estimada, aparte}; aparte es
 *   true si no coincide con la última bajada (necesita su propia marca).
 */
export function marcasDeRuta(ruta) {
  const buses = ruta.tramos.filter((t) => t.tipo === "guagua");
  const ultimo = ruta.tramos[ruta.tramos.length - 1];
  const aparte = ultimo.tipo === "andar";
  const bajadas = buses.map((t, k) => (k < buses.length - 1
    ? { tipo: "trasbordo", siguiente: buses[k + 1].linea.nombre }
    : { tipo: aparte ? "bajada" : "destino", siguiente: null }));
  const parada = buses.at(-1)?.paradas.at(-1);
  const [lat, lon] = aparte ? ultimo.puntos.at(-1) : enLinea(buses.at(-1), parada);
  // Andando, la hora es tan fiable como la de la guagua de la que se baja
  const estimada = parada?.estimada ?? false;
  return { bajadas, destino: { lat, lon, hora: ultimo.llegada, estimada, aparte } };
}

/** Prioridad de las etiquetas: si 2 chocan, se queda la de número menor. */
export const PRIORIDAD = { destino: 0, meta: 0, trasbordo: 1, bajada: 2, subida: 3 };

/**
 * Etiquetas fijas de una ruta, de más a menos prioritaria.
 * @param {object} ruta resultado de rutaMapa().
 * @param {{bajadas: object[], destino: object}} marcas resultado de marcasDeRuta().
 * @param {function(number, boolean): string} hora formato de hora.
 * @returns {Array<{tipo: string, corto: string, lineas: string[], lat: number, lon: number}>}
 *   corto: texto de lejos (sin hora). lineas: texto completo, al acercar.
 */
export function etiquetasDeRuta(ruta, { bajadas, destino }, hora) {
  const es = [];
  ruta.tramos.filter((t) => t.tipo === "guagua").forEach((t, k) => {
    // En el mismo punto que su círculo (sobre la línea), no en la parada del GTFS
    const s = t.paradas[0], b = t.paradas.at(-1), h = hora(b.hora, b.estimada), { tipo, siguiente } = bajadas[k];
    const [slat, slon] = enLinea(t, s), [blat, blon] = enLinea(t, b);
    es.push({ tipo: "subida", corto: "Sube", lineas: [`Sube ${hora(s.hora, s.estimada)}`], lat: slat, lon: slon });
    if (tipo === "trasbordo") es.push({ tipo, corto: `Cambia a la ${siguiente}`, lineas: [`Baja aquí ${h},`, `cambia a la ${siguiente}`], lat: blat, lon: blon });
    if (tipo === "bajada") es.push({ tipo, corto: "Baja aquí", lineas: [`Baja aquí ${h}`], lat: blat, lon: blon });
  });
  es.push({ tipo: destino.aparte ? "meta" : "destino", corto: "Destino", lineas: [`Destino ${hora(destino.hora, destino.estimada)}`], lat: destino.lat, lon: destino.lon });
  return es.sort((a, b) => PRIORIDAD[a.tipo] - PRIORIDAD[b.tipo]);
}

/**
 * Línea GeoJSON a partir de puntos [lat, lon] (GeoJSON va al revés: [lon, lat]).
 * @param {Array<[number, number]>} puntos puntos.
 * @param {object} propiedades tipo y color.
 * @returns {object}
 */
function linea(puntos, propiedades) {
  return { type: "Feature", properties: propiedades, geometry: { type: "LineString", coordinates: puntos.map(([la, lo]) => [lo, la]) } };
}

/**
 * Trozo de una línea partido por el avance del seguimiento: lo ya recorrido lleva hecho = true.
 * @param {Array<[number, number]>} ps puntos del trozo.
 * @param {number} a índice (en el tramo) de su primer vértice.
 * @param {number} ti índice del tramo.
 * @param {object} props propiedades.
 * @param {{k: number, i: number, punto: [number, number]}|null} corte avance (tramo, vértice
 *   anterior y punto), o null sin seguimiento.
 * @returns {object[]} 1 o 2 Features.
 */
function trozos(ps, a, ti, props, corte) {
  if (!corte) return [linea(ps, props)];
  if (ti !== corte.k) return [linea(ps, { ...props, hecho: ti < corte.k })];
  const i = corte.i - a;
  if (i < 0) return [linea(ps, { ...props, hecho: false })];
  if (i >= ps.length - 1) return [linea(ps, { ...props, hecho: true })];
  return [linea([...ps.slice(0, i + 1), corte.punto], { ...props, hecho: true }),
    linea([corte.punto, ...ps.slice(i + 1)], { ...props, hecho: false })];
}

/**
 * Recorridos de una ruta: trozos conocidos ("guagua"), trozos en línea recta ("recta") y
 * tramos andando ("andar"). Cada guagua acaba EXACTAMENTE en el vértice de su bajada.
 * @param {object} ruta resultado de rutaMapa().
 * @param {string[]} colores color de cada guagua (hex sin "#"), en orden.
 * @param {{k: number, i: number, punto: [number, number]}|null} [corte] avance del seguimiento:
 *   lo ya recorrido (tramos anteriores y el tramo k hasta el punto) lleva hecho = true.
 * @param {number|null} [arriba] tramo (índice en ruta.tramos) elegido con el botón de los roces:
 *   sus trozos llevan arriba = true (se pintan encima de todo).
 * @returns {object} FeatureCollection.
 */
export function lineasDeRuta(ruta, colores, corte = null, arriba = null) {
  const fs = [];
  let k = 0;
  ruta.tramos.forEach((t, ti) => {
    if (t.tipo === "andar") { fs.push(...trozos(t.puntos, 0, ti, { tipo: "andar" }, corte)); return; }
    // tramo y arriba: para el orden de pintado (mapa.js)
    const color = `#${colores[k++]}`, tramo = ti, enc = ti === arriba ? { arriba: true } : {};
    const cortes = [0, ...t.rectas.flat(), t.puntos.length - 1];
    for (let c = 0; c + 1 < cortes.length; c += 2) {
      const ps = t.puntos.slice(cortes[c], cortes[c + 1] + 1);
      if (ps.length > 1) fs.push(...trozos(ps, cortes[c], ti, { tipo: "guagua", color, tramo, ...enc }, corte));
    }
    for (const [a, b] of t.rectas) fs.push(...trozos(t.puntos.slice(a, b + 1), a, ti, { tipo: "recta", color, tramo, ...enc }, corte));
  });
  return { type: "FeatureCollection", features: fs };
}

/**
 * Puntos de las paradas de una ruta y, si va aparte de la última bajada, del destino ("meta").
 * Cada parada se dibuja sobre la línea (enLinea), no en la acera.
 * @param {object} ruta resultado de rutaMapa().
 * @param {string[]} colores color de cada guagua (hex sin "#"), en orden.
 * @param {{bajadas: object[], destino: object}} marcas resultado de marcasDeRuta().
 * @param {Set<string>|null} [pasadas] paradas pasadas del seguimiento ("tramo de la ruta:parada",
 *   con el índice del tramo en ruta.tramos): llevan pasada = true.
 * @param {number|null} [arriba] tramo (índice en ruta.tramos) elegido con el botón de los roces:
 *   sus paradas llevan arriba = true.
 * @returns {object} FeatureCollection; cada parada lleva {tipo, color, tramo, parada}.
 */
export function paradasDeRuta(ruta, colores, { bajadas, destino }, pasadas = null, arriba = null) {
  const fs = [];
  let k = 0;
  ruta.tramos.forEach((t, ti) => {
    if (t.tipo !== "guagua") return;
    const kb = k++;
    t.paradas.forEach((p, q) => {
      const tipo = q === 0 ? "subida" : q === t.paradas.length - 1 ? bajadas[kb].tipo : "intermedia";
      const props = { tipo, color: `#${colores[kb]}`, tramo: kb, parada: q };
      if (pasadas) props.pasada = pasadas.has(`${ti}:${q}`);
      if (ti === arriba) props.arriba = true;
      const [lat, lon] = enLinea(t, p);
      fs.push({ type: "Feature", properties: props, geometry: { type: "Point", coordinates: [lon, lat] } });
    });
  });
  if (destino.aparte) fs.push({ type: "Feature", properties: { tipo: "meta" }, geometry: { type: "Point", coordinates: [destino.lon, destino.lat] } });
  return { type: "FeatureCollection", features: fs };
}

/**
 * GeoJSON del recorrido de una línea vista desde la tarjeta de parada: lo que queda desde la
 * parada (antes = false) y lo anterior (antes = true, más tenue); y sus paradas sobre la línea,
 * con la de la tarjeta como "aqui".
 * @param {Array<{puntos: Array<[number, number]>, vertices: number[], aqui: number}>} recs
 *   resultado de recorridosDeLinea() (trazos.js).
 * @param {string} color color de la línea ("#rrggbb").
 * @returns {{lineas: object, paradas: object}} 2 FeatureCollection.
 */
export function recorridoLineaGeojson(recs, color) {
  const lineas = [], paradas = [];
  for (const r of recs) {
    const v = r.vertices[r.aqui];
    if (v > 0) lineas.push(linea(r.puntos.slice(0, v + 1), { color, antes: true }));
    if (v < r.puntos.length - 1) lineas.push(linea(r.puntos.slice(v), { color, antes: false }));
    r.vertices.forEach((w, q) => {
      const [lat, lon] = r.puntos[w];
      paradas.push({ type: "Feature", properties: { color, antes: q < r.aqui, tipo: q === r.aqui ? "aqui" : "parada" },
        geometry: { type: "Point", coordinates: [lon, lat] } });
    });
  }
  return { lineas: { type: "FeatureCollection", features: lineas }, paradas: { type: "FeatureCollection", features: paradas } };
}

/**
 * Flechas del sentido: una en el punto medio del recorrido entre cada 2 paradas seguidas (así
 * nunca caen junto a una parada), con el rumbo de ese punto en grados desde el norte.
 * @param {Array<[number, number]>} puntos recorrido ([lat, lon]).
 * @param {number[]} vertices vértice de cada parada en `puntos`, en orden.
 * @param {function(number): object|null} propiedades propiedades de la flecha entre la parada q y
 *   la q + 1 (null: sin flecha).
 * @returns {object[]} Features de tipo Point ([lon, lat]) con "rumbo".
 */
export function flechasEntreParadas(puntos, vertices, propiedades) {
  const fs = [], rad = Math.PI / 180;
  /** Metros en este y norte de un tramo (plano local: tramos cortos). */
  const tramo = ([la1, lo1], [la2, lo2]) => [(lo2 - lo1) * 111320 * Math.cos(la1 * rad), (la2 - la1) * 110574];
  for (let q = 0; q + 1 < vertices.length; q++) {
    const props = propiedades(q), a = vertices[q], b = vertices[q + 1];
    if (props === null || !(b > a)) continue;
    let total = 0;
    for (let i = a; i < b; i++) total += Math.hypot(...tramo(puntos[i], puntos[i + 1]));
    // Recorre hasta la mitad y pone la flecha dentro del tramo en el que cae
    let falta = total / 2;
    for (let i = a; i < b; i++) {
      const [dx, dy] = tramo(puntos[i], puntos[i + 1]), d = Math.hypot(dx, dy);
      if (d === 0 || falta > d) { falta -= d; continue; }
      const k = falta / d, [la1, lo1] = puntos[i], [la2, lo2] = puntos[i + 1];
      fs.push({ type: "Feature", properties: { ...props, rumbo: Math.round((Math.atan2(dx, dy) / rad + 360) % 360) },
        geometry: { type: "Point", coordinates: [lo1 + (lo2 - lo1) * k, la1 + (la2 - la1) * k] } });
      break;
    }
  }
  return fs;
}

/**
 * Flechas del sentido de las guaguas de una ruta (flechasEntreParadas), más claras en lo ya
 * recorrido del seguimiento (las 2 paradas pasadas).
 * @param {object} ruta resultado de rutaMapa().
 * @param {Set<string>|null} [pasadas] paradas pasadas ("tramo de la ruta:parada").
 * @returns {object} FeatureCollection.
 */
export function flechasDeRuta(ruta, pasadas = null) {
  const fs = [];
  ruta.tramos.forEach((t, ti) => {
    if (t.tipo !== "guagua") return;
    fs.push(...flechasEntreParadas(t.puntos, t.paradas.map((p) => p.vertice),
      (q) => ({ hecho: !!pasadas?.has(`${ti}:${q + 1}`) })));
  });
  return { type: "FeatureCollection", features: fs };
}

/**
 * Flechas del sentido del recorrido de una línea (tarjeta de parada): solo desde la parada.
 * @param {Array<{puntos: Array<[number, number]>, vertices: number[], aqui: number}>} recs
 *   resultado de recorridosDeLinea() (trazos.js).
 * @returns {object} FeatureCollection.
 */
export function flechasDeLinea(recs) {
  const fs = recs.flatMap((r) => flechasEntreParadas(r.puntos, r.vertices, (q) => (q < r.aqui ? null : {})));
  return { type: "FeatureCollection", features: fs };
}

/** Umbrales de rocesDeRuta (metros). */
export const ROCE = Object.freeze({ cerca: 12, extremos: 60, minimo: 150, trozo: 10 });

/**
 * Pares de guaguas de una ruta que se pisan: van por la misma calle más de ROCE.minimo metros
 * (a ROCE.cerca o menos una de otra). No cuenta lo que está a ROCE.extremos o menos de las
 * subidas y bajadas: así, bajar en una parada y coger otra ahí mismo no es un roce.
 * @param {object} ruta resultado de rutaMapa().
 * @param {object} [umbrales] los de ROCE (para los tests).
 * @returns {Array<{a: number, b: number, metros: number}>} índices en ruta.tramos (a < b) y
 *   metros de a que van sobre b.
 */
export function rocesDeRuta(ruta, umbrales = ROCE) {
  const { cerca, extremos, minimo, trozo } = umbrales;
  const guaguas = [];
  ruta.tramos.forEach((t, ti) => { if (t.tipo === "guagua" && t.puntos.length > 1) guaguas.push(ti); });
  if (guaguas.length < 2) return [];
  // Plano local en metros (la isla es pequeña): x al este, y al norte
  const lat0 = ruta.tramos[guaguas[0]].puntos[0][0] * Math.PI / 180;
  const plano = (ps) => ps.map(([la, lo]) => [lo * 111320 * Math.cos(lat0), la * 110574]);
  const xy = new Map(guaguas.map((ti) => [ti, plano(ruta.tramos[ti].puntos)]));
  const CELDA = 50;
  /** Rejilla de los segmentos de una guagua (celdas de 50 m) para no mirarlos todos. */
  const rejilla = (ps) => {
    const g = new Map();
    for (let i = 0; i + 1 < ps.length; i++) {
      const [[x1, y1], [x2, y2]] = [ps[i], ps[i + 1]];
      for (let cx = Math.floor((Math.min(x1, x2) - cerca) / CELDA); cx <= Math.floor((Math.max(x1, x2) + cerca) / CELDA); cx++) {
        for (let cy = Math.floor((Math.min(y1, y2) - cerca) / CELDA); cy <= Math.floor((Math.max(y1, y2) + cerca) / CELDA); cy++) {
          const k = `${cx},${cy}`;
          if (!g.has(k)) g.set(k, []);
          g.get(k).push(i);
        }
      }
    }
    return g;
  };
  /** Distancia de un punto a un segmento. */
  const aSegmento = ([px, py], [x1, y1], [x2, y2]) => {
    const dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy;
    const u = l2 ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / l2)) : 0;
    return Math.hypot(px - x1 - u * dx, py - y1 - u * dy);
  };
  const roces = [];
  for (let i = 0; i < guaguas.length; i++) {
    for (let j = i + 1; j < guaguas.length; j++) {
      const A = xy.get(guaguas[i]), B = xy.get(guaguas[j]), gB = rejilla(B);
      const fuera = [A[0], A.at(-1), B[0], B.at(-1)];
      let metros = 0;
      // Cada segmento de A en trozos de 10 m como mucho: cuenta el trozo si su punto medio está cerca de B
      for (let s = 0; s + 1 < A.length; s++) {
        const [x1, y1] = A[s], [x2, y2] = A[s + 1], largo = Math.hypot(x2 - x1, y2 - y1);
        const n = Math.max(1, Math.ceil(largo / trozo));
        for (let q = 0; q < n; q++) {
          const f = (q + 0.5) / n, m = [x1 + (x2 - x1) * f, y1 + (y2 - y1) * f];
          if (fuera.some(([x, y]) => Math.hypot(m[0] - x, m[1] - y) <= extremos)) continue;
          const segs = gB.get(`${Math.floor(m[0] / CELDA)},${Math.floor(m[1] / CELDA)}`);
          if (segs?.some((k) => aSegmento(m, B[k], B[k + 1]) <= cerca)) metros += largo / n;
        }
      }
      if (metros > minimo) roces.push({ a: guaguas[i], b: guaguas[j], metros: Math.round(metros) });
    }
  }
  return roces;
}

/**
 * Guagua que va encima entre las que se pisan, si no se ha elegido con el botón: la primera que
 * aún no se ha recorrido entera (la anterior va encima hasta bajarse de ella); si ya están
 * todas, la última.
 * @param {number[]} candidatas tramos con roce (índices en ruta.tramos), en orden.
 * @param {{k: number}|null} corte avance del seguimiento (tramo actual), o null.
 * @returns {number}
 */
export function encimaAutomatica(candidatas, corte) {
  return candidatas.find((ti) => !corte || ti >= corte.k) ?? candidatas.at(-1);
}
