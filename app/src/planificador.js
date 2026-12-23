// Planificador: lugares, búsqueda de paradas, ejecuciones de RAPTOR y selección de rutas.
// Port de pipeline/raptor_ref/planificador.py (el oráculo); ver ahí la explicación.

import { divmod, formatoSinDecimales, haversineM, normalizar, segundosAndando, sumaPython } from "./geo.js";
import { esAdicional } from "./operadores.js";
import { esEstimada, llegada, margenSubida, paradaDeRuta, serviciosActivos, sumarDias } from "./paquete.js";
import { INF as SIN_CAMINO, desdePunto, entrePuntos } from "./peatonal.js";
import { DIA, INF, Itinerario, Tramo, ajustarSalida, ejecutarRaptor } from "./raptor.js";

export const ORDENES = ["llegada", "trasbordos", "andar"];

/**
 * Parámetros del planificador a partir de los del paquete (config.toml exportado).
 * @param {object} p manifiesto.parametros.
 * @returns {object} parámetros con los nombres de Python.
 */
export function parametrosDe(p) {
  return {
    velocidad_kmh: p.velocidad_kmh, factor: p.factor_linea_recta, radio_origen_m: p.radio_origen_m,
    radio_transbordo_m: p.radio_transbordo_m, trasbordo_min_s: p.trasbordo_min_s, max_tramo_s: p.max_tramo_s,
    horizonte_s: p.horizonte_s, ventana_s: p.ventana_s, max_parejas: p.max_parejas,
    radio_acceso_m: p.radio_acceso_m, sust_max_s: p.sust_max_s, sust_margen_s: p.sust_margen_s, sust_extra_s: p.sust_extra_s,
    margen_salida_s: p.margen_salida_s ?? 120,
    plan_b_acceso_max_s: p.plan_b_acceso_max_s ?? 780, plan_b_max_s: p.plan_b_max_s ?? 3600, plan_b_andar_s: p.plan_b_andar_s ?? 480,
  };
}

/**
 * Hora a la que salir con margen, para una ruta que empieza andando (solo en pantalla; port de
 * salida_con_margen de Python). El router hace llegar a la parada justo a la hora de la guagua;
 * se resta p.margen_salida_s si la hora es publicada, o el margen de subida con hora estimada de
 * estimada (2, 5 u 8 min). Si queda antes de la hora de la consulta, la ruta va justa.
 * @param {object} red red.
 * @param {object} it itinerario.
 * @param {number} hora hora de la consulta (s desde medianoche).
 * @param {object} p parámetros (parametrosDe).
 * @returns {{hora: number, margen_s: number, justo: boolean}|null} null si no empieza andando.
 */
export function salidaConMargen(red, it, hora, p) {
  if (it.solo_andando || !it.tramos.length || it.tramos[0].tipo !== "andar" || !it.guaguas.length) return null;
  const g = it.guaguas[0];
  let margen = esEstimada(red, g.ruta, g.pos_subida) ? margenSubida(red, g.ruta, g.pos_subida) : 0;
  if (margen <= 0) margen = p.margen_salida_s;
  const sal = it.tramos[0].salida - margen;
  return { hora: sal, margen_s: margen, justo: sal < hora };
}

/**
 * Texto de la hora de salir con margen ("" si la ruta no empieza andando). Igual que
 * texto_salida de la CLI de Python.
 * @param {{hora: number, margen_s: number, justo: boolean}|null} s resultado de salidaConMargen.
 * @returns {string}
 */
export function textoSalida(s) {
  if (!s) return "";
  // El margen se resta pero no se enseña (casi siempre son los mismos 2 min)
  return s.justo ? "Vas justo: sal ya" : `Sal a las ${hhmm(s.hora)}`;
}

/**
 * Opciones con los valores por defecto de Python.
 * @param {object} [o] max_trasbordos, max_tramo_andar_min, operador, orden.
 * @returns {object} opciones completas.
 */
export function opciones(o = {}) {
  return {
    max_trasbordos: o.max_trasbordos ?? 2,
    max_tramo_andar_min: o.max_tramo_andar_min ?? null,
    operador: o.operador ?? "ambos",
    orden: o.orden ?? "llegada",
  };
}

/**
 * Paradas a 0 s más sus vecinas a pie, ordenadas por (segundos, parada).
 * @param {number[]} paradas paradas del lugar.
 * @param {object} ini inicio de las vecinas de cada parada (transb_* o acc_* de la red).
 * @param {object} n número de vecinas.
 * @param {object} destino vecinas.
 * @param {object} segundos segundos a pie.
 * @returns {Array<[number, number]>} [parada, segundos].
 */
function conVecinas(paradas, ini, n, destino, segundos) {
  const mejor = new Map();
  for (const s of paradas) mejor.set(s, 0);
  for (const s of paradas) {
    const fin = ini[s] + n[s];
    for (let e = ini[s]; e < fin; e++) {
      const v = destino[e], seg = segundos[e];
      if (seg < (mejor.has(v) ? mejor.get(v) : INF)) mejor.set(v, seg);
    }
  }
  return [...mejor.entries()].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
}

/**
 * Lugar formado por unas paradas (centro = media de coordenadas, en el mismo orden que Python).
 * @param {object} red red.
 * @param {number[]} paradas índices de parada.
 * @param {string} nombre nombre para mostrar.
 * @returns {object} lugar {nombre, lat, lon, paradas, paradas_propias, lejos}.
 */
export function lugarDeParadas(red, paradas, nombre) {
  // sum() de Python 3.12+ usa suma compensada: sumaPython la reproduce exactamente
  const lat = sumaPython(paradas.map((s) => red.stop_lat[s]));
  const lon = sumaPython(paradas.map((s) => red.stop_lon[s]));
  return { nombre, lat: lat / paradas.length, lon: lon / paradas.length,
    paradas: conVecinas(paradas, red.transb_ini, red.transb_n, red.transb_destino, red.transb_seg), paradas_propias: [...paradas],
    lejos: conVecinas(paradas, red.acc_ini, red.acc_n, red.acc_destino, red.acc_seg) };
}

/**
 * Lugar en un punto cualquiera (GPS, sitio o punto del mapa): las paradas a
 * max(radio_origen_m, radio_acceso_m) o menos en línea recta (las cercanas, a radio_origen_m).
 * Tiempo andando: con grafo peatonal (red.peatonal), el del camino más corto por calles; una
 * parada sin camino de corte_m o menos se queda sin acceso a pie. Sin grafo, o si la parada no
 * está en él, la línea recta x factor (ver lugar_de_coordenadas de Python).
 * @param {object} red red.
 * @param {number} lat latitud.
 * @param {number} lon longitud.
 * @param {string} nombre nombre para mostrar.
 * @param {object} p parámetros.
 * @returns {object} lugar (con punto = true y pie: enganche y distancias por el grafo, o null).
 */
export function lugarDeCoordenadas(red, lat, lon, nombre, p) {
  const pie = red.peatonal ? desdePunto(red.peatonal, lat, lon) : null;
  const lejos = [], cercanas = new Set(), radio = Math.max(p.radio_origen_m, p.radio_acceso_m);
  for (let s = 0; s < red.stop_ids.length; s++) {
    const d = haversineM(lat, lon, red.stop_lat[s], red.stop_lon[s]);
    if (d > radio) continue;
    let seg = segundosAndando(d, p.velocidad_kmh, p.factor);
    if (pie && red.peatonal_nodo[s] >= 0) {
      const dm = pie.dist[red.peatonal_nodo[s]];
      if (dm < 0) continue;
      seg = segundosAndando(dm / 10, p.velocidad_kmh, 1.0);
    }
    lejos.push([s, seg]);
    if (d <= p.radio_origen_m) cercanas.add(s);
  }
  lejos.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const paradas = lejos.filter(([s]) => cercanas.has(s));
  return { nombre, lat, lon, paradas, paradas_propias: paradas.map(([s]) => s), lejos, punto: true, pie };
}

/**
 * Decímetros del camino por el grafo peatonal entre origen y destino, si alguno es un punto
 * libre (ver metros_a_pie de Python).
 * @param {object} red red.
 * @param {object} origen lugar.
 * @param {object} destino lugar.
 * @returns {number|null} dm; SIN_CAMINO si el camino real pasa de corte_m; null si no se puede
 *   usar el grafo (se usa la línea recta x factor).
 */
export function metrosAPie(red, origen, destino) {
  const g = red.peatonal, o = origen.pie ?? null, d = destino.pie ?? null;
  if (!g || (!o && !d)) return null;
  let m;
  if (o && d) m = entrePuntos(g, o, d);
  else {
    const [punto, grupo] = o ? [o, destino] : [d, origen];
    const nodos = grupo.paradas_propias.map((s) => red.peatonal_nodo[s]).filter((n) => n >= 0);
    if (!nodos.length) return null;
    m = SIN_CAMINO;
    for (const n of nodos) if (punto.dist[n] >= 0) m = Math.min(m, punto.dist[n]);
  }
  if (m === SIN_CAMINO && haversineM(origen.lat, origen.lon, destino.lat, destino.lon) > g.corte_dm / 10) return null;
  return m;
}

/**
 * Agrupa paradas con enlace completo usando la vecindad precalculada (radio de origen).
 * Equivale a agrupar_paradas() de Python sin calcular distancias.
 * @param {object} red red.
 * @param {number[]} paradas paradas a agrupar, en orden.
 * @returns {number[][]} grupos.
 */
export function agruparParadas(red, paradas) {
  const vecinos = (s) => {
    const ini = red.lugar_vecinos_ini[s];
    return new Set(red.lugar_vecinos.subarray(ini, ini + red.lugar_vecinos_n[s]));
  };
  const grupos = [];
  for (const s of paradas) {
    const vs = vecinos(s);
    const g = grupos.find((g) => g.every((t) => vs.has(t)));
    if (g) g.push(s);
    else grupos.push([s]);
  }
  return grupos;
}

/**
 * Compara textos por punto de código (como sorted() de Python).
 * @param {string} a texto.
 * @param {string} b texto.
 * @returns {number}
 */
function cmpTexto(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Nombre y líneas de un grupo de paradas (como describir_grupo, sin la referencia).
 * @param {object} red red.
 * @param {number[]} grupo paradas.
 * @returns {{nombre: string, lineas: string[]}}
 */
export function describirGrupo(red, grupo) {
  const nombres = [...new Set(grupo.map((s) => red.stop_nombres[s]))].sort(cmpTexto);
  const nombre = nombres.length === 1 ? nombres[0] : `${nombres[0]} y ${nombres.length - 1} más`;
  const lineas = [];
  for (const s of grupo) {
    const fin = red.parada_rutas_ini[s] + red.parada_rutas_n[s];
    for (let e = red.parada_rutas_ini[s]; e < fin; e++) {
      const n = red.linea_nombres[red.ruta_linea[red.parada_rutas_ruta[e]]];
      if (!lineas.includes(n)) lineas.push(n);
    }
  }
  return { nombre, lineas: lineas.sort(cmpTexto) };
}

/**
 * Busca paradas por nombre: coincidencia exacta del nombre normalizado o, si no hay,
 * los nombres que contienen el texto; agrupadas por cercanía.
 * @param {object} red red.
 * @param {string} texto lo que escribe el usuario.
 * @returns {{normalizado: string, grupos: Array<{paradas: number[], nombre: string, lineas: string[]}>}}
 */
export function buscarParadas(red, texto) {
  const buscado = normalizar(texto);
  const grupos = [];
  if (buscado) {
    const n = red.stop_normalizados;
    let coinc = [];
    for (let s = 0; s < n.length; s++) if (n[s] === buscado) coinc.push(s);
    if (!coinc.length) for (let s = 0; s < n.length; s++) if (n[s].includes(buscado)) coinc.push(s);
    for (const g of agruparParadas(red, coinc)) grupos.push({ paradas: g, ...describirGrupo(red, g) });
  }
  return { normalizado: buscado, grupos };
}

/**
 * Itinerario de referencia "todo andando": por el grafo peatonal si alguno es un punto libre
 * (metrosAPie); si no, en línea recta x factor (it.recta = true, para la pantalla).
 * @param {object} red red.
 * @param {object} origen lugar.
 * @param {object} destino lugar.
 * @param {number} hora hora de salida (s).
 * @param {object} p parámetros.
 * @returns {Itinerario|null} null si el camino real pasa de corte_m (no se cambia por la recta).
 */
export function itinerarioAndando(red, origen, destino, hora, p) {
  const m = metrosAPie(red, origen, destino);
  if (m === SIN_CAMINO) return null;
  const seg = m === null
    ? segundosAndando(haversineM(origen.lat, origen.lon, destino.lat, destino.lon), p.velocidad_kmh, p.factor)
    : segundosAndando(m / 10, p.velocidad_kmh, 1.0);
  const it = new Itinerario([new Tramo("andar", -1, -1, hora, hora + seg)], true);
  it.recta = m === null;
  return it;
}

/**
 * Comparador del orden elegido (último desempate: sale más tarde).
 * @param {string} orden "llegada" | "trasbordos" | "andar".
 * @returns {function(Itinerario, Itinerario): number}
 */
export function comparadorOrden(orden) {
  const clave = orden === "trasbordos"
    ? (it) => [it.trasbordos, it.llegada, it.segundosAndando, -it.salida]
    : orden === "andar"
      ? (it) => [it.segundosAndando, it.llegada, it.trasbordos, -it.salida]
      : (it) => [it.llegada, it.trasbordos, it.segundosAndando, -it.salida];
  return (a, b) => {
    const ka = clave(a), kb = clave(b);
    for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i] - kb[i];
    return 0;
  };
}

/**
 * Secuencia de líneas del itinerario (["andando"] si va todo andando).
 * @param {Itinerario} it itinerario.
 * @returns {Array<number|string>}
 */
export function combinacion(it) {
  return it.solo_andando ? ["andando"] : it.guaguas.map((t) => t.linea);
}

/**
 * Tramo andando más largo (s), 0 si no anda.
 * @param {Itinerario} it itinerario.
 * @returns {number}
 */
export function maxTramoAndando(it) {
  let m = 0;
  for (const t of it.tramos) if (t.tipo === "andar" && t.segundos > m) m = t.segundos;
  return m;
}

/**
 * True si `s` hace absurda a `r`: menos guaguas, llega igual o antes y anda igual o menos.
 * @param {Itinerario} r candidata a descartar.
 * @param {Itinerario} s con la que se compara.
 * @returns {boolean}
 */
export function esAbsurda(r, s) {
  return s.guaguas.length < r.guaguas.length && s.llegada <= r.llegada && s.segundosAndando <= r.segundosAndando;
}

/**
 * True si `s` domina a `r`: sale igual o más tarde, llega igual o antes, con los mismos trasbordos
 * o menos y los mismos segundos andando o menos, y es mejor en al menos 1 de los 4 (como domina()
 * de Python). La mejor de cada orden nunca está dominada: las 3 rutas fijas no se pierden.
 * @param {Itinerario} s con la que se compara.
 * @param {Itinerario} r candidata a descartar.
 * @returns {boolean}
 */
export function domina(s, r) {
  return s.salida >= r.salida && s.llegada <= r.llegada && s.trasbordos <= r.trasbordos
    && s.segundosAndando <= r.segundosAndando
    && (s.salida > r.salida || s.llegada < r.llegada || s.trasbordos < r.trasbordos || s.segundosAndando < r.segundosAndando);
}

/**
 * True si alguna guagua de la ruta es de un operador adicional.
 * @param {object} red red.
 * @param {Itinerario} it ruta.
 * @returns {boolean}
 */
export function usaAdicional(red, it) {
  return it.guaguas.some((t) => esAdicional(red, t.linea));
}

/**
 * Paradas desde las que se busca el plan B de cada línea: de cada recorrido (sentido o variante),
 * la parada de acceso más cercana (paradas_plan_b() de Python).
 * @param {object} red red.
 * @param {Array<[number, number]>} accesos [parada, segundos], de menos a más segundos.
 * @param {number} maxTramo segundos máximos andando hasta la parada.
 * @param {boolean[]} permitidas bool por ruta.
 * @returns {Map<number, Array<[number, number]>>} línea -> sus accesos.
 */
export function paradasPlanB(red, accesos, maxTramo, permitidas) {
  const porLinea = new Map(), vistas = new Set();
  for (const [s, seg] of accesos) {
    if (seg > maxTramo) continue;
    const fin = red.parada_rutas_ini[s] + red.parada_rutas_n[s];
    for (let e = red.parada_rutas_ini[s]; e < fin; e++) {
      const r = red.parada_rutas_ruta[e];
      if (!permitidas[r] || vistas.has(r) || red.parada_rutas_pos[e] === red.ruta_n_paradas[r] - 1) continue;
      vistas.add(r);
      const l = red.ruta_linea[r];
      if (!porLinea.has(l)) porLinea.set(l, []);
      if (!porLinea.get(l).some(([x]) => x === s)) porLinea.get(l).push([s, seg]);
    }
  }
  return porLinea;
}

/**
 * Rutas de plan B: las que empiezan por una línea que no sale directa y no usan ninguna línea de la
 * 1.ª opción, todas desde una sola parada por línea (ver rescatar_plan_b() de Python).
 * @param {Itinerario[]} mostrados rutas elegidas, en orden.
 * @param {Itinerario[]} candidatos rutas válidas de la búsqueda del plan B, en el orden elegido.
 * @param {object} p parámetros.
 * @param {function(Itinerario): boolean} [conAdicional] true si alguna guagua de la ruta es de un operador adicional.
 * @param {Itinerario} [primera] la 1.ª opción, si no es la 1.ª de mostrados.
 * @returns {Itinerario[]}
 */
export function rescatarPlanB(mostrados, candidatos, p, conAdicional = () => false, primera = mostrados[0]) {
  if (!mostrados.length) return [];
  const evitar = new Set(primera.guaguas.map((t) => t.linea));
  const directas = new Set(mostrados.filter((it) => it.guaguas.length === 1).map((it) => it.guaguas[0].linea));
  const limite = Math.min(...mostrados.map((it) => it.llegada)) + p.plan_b_max_s;
  const porLinea = new Map();
  for (const it of candidatos) {
    const g = it.guaguas;
    if (g.length < 2 || directas.has(g[0].linea) || it.llegada > limite || g.some((t) => evitar.has(t.linea))) continue;
    if (!porLinea.has(g[0].linea)) porLinea.set(g[0].linea, []);
    porLinea.get(g[0].linea).push(it);
  }
  const planB = [];
  for (const rutas of porLinea.values()) {
    // La parada de la línea: la de su mejor ruta (menos guaguas; si las hay solo del operador principal, entre ellas)
    const delPrincipal = rutas.filter((it) => !conAdicional(it));
    const base = delPrincipal.length ? delPrincipal : rutas;
    const minimo = Math.min(...base.map((it) => it.guaguas.length));
    const desde = base.find((it) => it.guaguas.length === minimo).guaguas[0].desde;
    const combos = new Map();
    for (const it of rutas) {
      const clave = combinacion(it).join(">");
      if (it.guaguas[0].desde === desde && !combos.has(clave)) combos.set(clave, it);
    }
    const suyas = [...combos.values()];
    planB.push(...suyas.filter((it) => {
      const mismas = suyas.filter((x) => conAdicional(it) || !conAdicional(x));
      return it.guaguas.length === Math.min(...mismas.map((x) => x.guaguas.length))
        && it.llegada <= Math.min(...mismas.map((x) => x.llegada)) + p.ventana_s
        && !mismas.some((x) => x.llegada <= it.llegada && x.segundosAndando + p.plan_b_andar_s < it.segundosAndando);
    }));
  }
  return planB;
}

/**
 * Líneas permitidas que pasan por alguna de las paradas, ordenadas por (operador, nombre).
 * @param {object} red red.
 * @param {number[]} paradas paradas.
 * @param {boolean[]} permitidas bool por ruta.
 * @returns {number[]}
 */
function lineasDeParadas(red, paradas, permitidas) {
  const lineas = [];
  for (const s of paradas) {
    const fin = red.parada_rutas_ini[s] + red.parada_rutas_n[s];
    for (let e = red.parada_rutas_ini[s]; e < fin; e++) {
      const r = red.parada_rutas_ruta[e];
      if (permitidas[r] && !lineas.includes(red.ruta_linea[r])) lineas.push(red.ruta_linea[r]);
    }
  }
  return lineas.sort((a, b) => cmpTexto(red.linea_operador[a], red.linea_operador[b])
    || cmpTexto(red.linea_nombres[a], red.linea_nombres[b]));
}

/**
 * True si 2 listas de accesos [parada, segundos] son iguales.
 * @param {Array<[number, number]>} a lista.
 * @param {Array<[number, number]>} b lista.
 * @returns {boolean}
 */
function mismosAccesos(a, b) {
  return a.length === b.length && a.every(([s, seg], i) => s === b[i][0] && seg === b[i][1]);
}

/**
 * Segundos por calles conocidas de una parada a otra (INF si no se conoce).
 * @param {object} red red.
 * @param {number} a parada.
 * @param {number} b parada.
 * @returns {number}
 */
function aPieConocido(red, a, b) {
  if (a === b) return 0;
  const fin = red.acc_ini[a] + red.acc_n[a];
  for (let e = red.acc_ini[a]; e < fin; e++) if (red.acc_destino[e] === b) return red.acc_real[e] ? red.acc_seg[e] : INF;
  return INF;
}

/**
 * Segundos andando entre un punto libre y cada parada de `lugar.lejos`, solo por caminos del grafo
 * peatonal: fuera las que no están en él, que van en línea recta (accesos_reales() de Python).
 * @param {object} red red.
 * @param {object} lugar lugar.
 * @returns {Map<number, number>} parada -> segundos; vacío en un grupo de paradas o sin grafo.
 */
export function accesosReales(red, lugar) {
  return new Map(lugar.pie ? lugar.lejos.filter(([s]) => red.peatonal_nodo[s] >= 0) : []);
}

/**
 * Función que da los segundos por calles conocidas de una parada al destino, o INF
 * (segundos_al_destino() de Python).
 * @param {object} red red.
 * @param {object} destino lugar.
 * @param {Map<number, number>} [alPunto] accesosReales() del destino.
 * @returns {function(number): number}
 */
export function segundosAlDestino(red, destino, alPunto = accesosReales(red, destino)) {
  const propias = destino.paradas.filter(([, seg]) => seg === 0).map(([s]) => s);
  return (a) => alPunto.get(a) ?? Math.min(INF, ...propias.map((y) => aPieConocido(red, a, y)));
}

/**
 * Final del motivo de una guagua que sobra: cuánto antes o después se llega y cuánto más se anda.
 * @param {number} tarde segundos que se llega más tarde (negativo: antes).
 * @param {number} extra segundos que se anda de más (negativo: menos).
 * @returns {string}
 */
function cuandoYMas(tarde, extra) {
  const minutos = tarde > 0 ? Math.ceil(tarde / 60) : Math.floor(-tarde / 60);
  const cuando = minutos ? `${minutos} min ${tarde > 0 ? "después" : "antes"}` : "a la misma hora";
  return `${cuando} y ${extra > 0 ? `${Math.ceil(extra / 60)} min más de andar` : "sin andar más"}`;
}

/**
 * Motivo si una guagua de la ruta se puede sustituir andando, o null (guagua_sustituible() de Python).
 * Con destino en un punto, la última guagua solo se compara con ir directo por el grafo peatonal
 * (accesosReales()), que es el andar que el router ofrece; con origen en un punto, la primera no se evalúa.
 * @param {object} red red.
 * @param {object} origen lugar.
 * @param {object} destino lugar.
 * @param {Itinerario} it itinerario.
 * @param {object} p parámetros.
 * @param {number} maxTramo segundos máximos de cada tramo andando.
 * @returns {string|null}
 */
export function guaguaSustituible(red, origen, destino, it, p, maxTramo) {
  if (it.guaguas.length < 2) return null;
  const aPie = (a, b) => aPieConocido(red, a, b);
  const propias = (l) => l.paradas.filter(([, seg]) => seg === 0).map(([s]) => s);
  const alPunto = accesosReales(red, destino), alDestino = segundosAlDestino(red, destino, alPunto);
  const ts = it.tramos;
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i];
    if (t.tipo !== "guagua") continue;
    const antes = i > 0 && ts[i - 1].tipo === "andar" ? ts[i - 1] : null;
    const despues = ts[i + 1]?.tipo === "andar" ? ts[i + 1] : null;
    const previa = ts[antes ? i - 2 : i - 1] ?? null, siguiente = ts[despues ? i + 2 : i + 1] ?? null;
    let seg = INF;
    const aB = siguiente ? (x) => aPie(x, siguiente.desde) : alDestino;
    const vias = alPunto.size && !siguiente ? [] : [t.desde, t.hasta];
    for (const x of previa ? [previa.hasta] : propias(origen)) {
      seg = Math.min(seg, aB(x), ...vias.map((v) => aPie(x, v) + aB(v)));
    }
    if (seg > Math.min(p.sust_max_s, maxTramo)) continue;
    const inicio = previa ? previa.llegada : (antes ?? t).salida;
    const tarde = inicio + seg - (despues ?? t).llegada;
    const extra = seg - (antes?.segundos ?? 0) - (despues?.segundos ?? 0);
    if (tarde > p.sust_margen_s || extra > p.sust_extra_s) continue;
    return `la ${nombreLinea(red, t.linea)} sobra: en su lugar se llega andando ${Math.ceil(seg / 60)} min, ${cuandoYMas(tarde, extra)}`;
  }
  return null;
}

/**
 * Motivo si la última guagua de la ruta sobra bajándose antes de la penúltima y andando desde ahí
 * hasta el destino, o null (bajarse_antes() de Python). Solo dice que se puede: quien descarta la
 * ruta, y solo si la que la sustituye sale en la lista, es quitarPasadasDeLargo().
 * @param {object} red red.
 * @param {function(number): number} alDestino segundosAlDestino().
 * @param {Itinerario} it itinerario, con la salida ya ajustada.
 * @param {object} p parámetros (sust_*).
 * @param {number} maxTramo segundos máximos de cada tramo andando.
 * @returns {string|null}
 */
export function bajarseAntes(red, alDestino, it, p, maxTramo) {
  if (it.guaguas.length < 2) return null;
  const [previa, ultima] = it.guaguas.slice(-2);
  // Lo que se anda desde que se deja la penúltima guagua: el trasbordo y el final
  let andado = 0;
  for (const t of it.tramos.slice(it.tramos.indexOf(previa))) if (t.tipo === "andar") andado += t.segundos;
  let mejor = null;
  for (let q = previa.pos_subida + 1; q < previa.pos_bajada; q++) {
    const s = paradaDeRuta(red, previa.ruta, q), seg = alDestino(s);
    if (seg > Math.min(p.sust_max_s, maxTramo)) continue;
    const llega = llegada(red, previa.viaje, q) + previa.dia * DIA + seg;
    if (llega - it.llegada <= p.sust_margen_s && seg - andado <= p.sust_extra_s
      && (!mejor || llega < mejor.llega || (llega === mejor.llega && seg < mejor.seg))) mejor = { llega, seg, s };
  }
  if (!mejor) return null;
  const { llega, seg, s } = mejor, andando = seg ? `se llega andando ${Math.ceil(seg / 60)} min` : "ya se llega";
  return `la ${nombreLinea(red, ultima.linea)} sobra: bajándose antes de la ${nombreLinea(red, previa.linea)}, `
    + `en ${red.stop_nombres[s]}, ${andando}, ${cuandoYMas(llega - it.llegada, seg - andado)}`;
}

/**
 * Quita de las rutas que se van a mostrar las que se pasan de largo y vuelven (bajarseAntes()), solo
 * si la que las sustituye también se muestra: las mismas líneas menos la última o las 2 últimas, dentro de los límites.
 * Nunca quita la única que llega antes que las demás; la 1.ª opción, como cualquier otra (quitar_pasadas_de_largo() de Python).
 * @param {Itinerario[]} mostrados rutas elegidas, en orden, con las del plan B.
 * @param {object} p parámetros (sust_*).
 * @param {function(Itinerario): string|null} motivoDe motivo si a la ruta le sobra la última guagua bajándose antes, o null.
 * @returns {[Itinerario[], object[]]} [las que quedan, descartadas].
 */
export function quitarPasadasDeLargo(mostrados, p, motivoDe) {
  const quedan = [...mostrados], desc = [];
  for (const it of mostrados.filter((x) => x.guaguas.length >= 2).sort((a, b) => a.guaguas.length - b.guaguas.length)) {
    const lineas = combinacion(it);
    const valen = quedan.filter((x) => x.guaguas.length && x.guaguas.length < lineas.length && x.guaguas.every((t, i) => t.linea === lineas[i])
      && x.llegada <= it.llegada + p.sust_margen_s && x.segundosAndando <= it.segundosAndando + p.sust_extra_s);
    // Si valen las 2, la que solo pierde la última guagua, que es la que dice el motivo
    const otra = valen.find((x) => x.guaguas.length === lineas.length - 1) ?? valen[0];
    if (!otra || !quedan.some((x) => x !== it && x.guaguas.length && x.llegada <= it.llegada)) continue;
    const motivo = motivoDe(it);
    if (motivo === null) continue;
    quedan.splice(quedan.indexOf(it), 1);
    desc.push({ itinerario: it, motivo: "sustituible", detalle: motivo, frente_a: otra });
  }
  return [quedan, desc];
}

/**
 * Candidatas a plan B: cada línea de las paradas de origen que no sale directa ni está en la 1.ª
 * opción, desde su parada más cercana en cada sentido (buscar_plan_b() de Python). Primero solo
 * rutas de 2 guaguas, con cada última línea; si no hay ninguna, las de 3.
 * @param {object} red red.
 * @param {object} plan plan con la consulta de la búsqueda amplia (se suman sus ejecuciones).
 * @param {Itinerario[]} previas rutas elegidas sin plan B.
 * @param {object} p parámetros.
 * @param {object} o opciones.
 * @returns {Itinerario[]} con la salida ya ajustada.
 */
function buscarPlanB(red, plan, previas, p, o) {
  if (!previas.length || o.max_trasbordos < 1) return [];
  const evitar = new Set(previas[0].guaguas.map((t) => t.linea));
  const directas = new Set(previas.filter((it) => it.guaguas.length === 1).map((it) => it.guaguas[0].linea));
  const base = plan.consulta, rutas = [];
  const tope = Math.min(base.max_tramo_andar, p.plan_b_acceso_max_s);
  for (const [linea, accesos] of paradasPlanB(red, base.accesos, tope, base.rutas_permitidas)) {
    if (evitar.has(linea) || directas.has(linea)) continue;
    const c = { ...base, accesos, max_rondas: 2, linea_forzada: linea };
    const nuevas = [];
    const probar = (ultima) => {
      c.linea_forzada_final = ultima;
      for (const it of ejecutarRaptor(red, c)) if (it.guaguas.length > 1) nuevas.push(it);
      plan.ejecuciones += 1;
    };
    for (const b of plan.lineas_destino) if (b !== linea && !evitar.has(b)) probar(b);
    if (!nuevas.length && o.max_trasbordos > 1) {
      c.max_rondas = 3;
      probar(-1);
    }
    for (const it of nuevas) {
      it.linea_forzada = linea;
      ajustarSalida(red, c, it);
      rutas.push(it);
    }
  }
  return rutas;
}

/**
 * Calcula todas las rutas útiles (ver planificar() de Python).
 * @param {object} red red.
 * @param {object} origen lugar.
 * @param {object} destino lugar.
 * @param {string} fecha fecha ISO.
 * @param {number} hora segundos desde las 00:00.
 * @param {object} p parámetros.
 * @param {object} o opciones.
 * @returns {object} plan.
 */
export function planificar(red, origen, destino, fecha, hora, p, o) {
  if (!ORDENES.includes(o.orden)) throw new Error(`Orden desconocido: ${o.orden}`);
  if (o.operador !== "ambos" && !Object.hasOwn(red.operadores, o.operador)) throw new Error(`Operador desconocido: ${o.operador}`);
  if (!(o.max_trasbordos >= 0 && o.max_trasbordos <= 2)) throw new Error("max_trasbordos debe estar entre 0 y 2");

  const inicio = Date.now();
  const plan = { origen, destino, fecha, hora, itinerarios: [], descartadas: [], lineas_origen: [],
    lineas_destino: [], modo: "", consulta: null, ejecuciones: 0, segundos: 0 };
  const maxTramo = o.max_tramo_andar_min !== null ? Math.trunc(o.max_tramo_andar_min * 60) : p.max_tramo_s;
  const permitidas = Array.from(red.ruta_linea, (l) => o.operador === "ambos" || o.operador === red.linea_operador[l]);
  const activos = [-1, 0, 1].map((d) => serviciosActivos(red, sumarDias(fecha, d)));
  const candidatos = [];
  // Cerca (500 m) y lejos (800 m): la 2.ª no sustituye a la 1.ª (ver planificar() de Python)
  const busquedas = [[origen.paradas, destino.paradas]];
  if (!mismosAccesos(origen.paradas, origen.lejos) || !mismosAccesos(destino.paradas, destino.lejos)) busquedas.push([origen.lejos, destino.lejos]);
  for (const [accesos, egresos] of busquedas) {
    const c = {
      accesos, egresos, hora, servicios_activos: activos,
      max_rondas: o.max_trasbordos + 1, max_tramo_andar: maxTramo, rutas_permitidas: permitidas,
      trasbordo_min: p.trasbordo_min_s, linea_forzada: -1, linea_forzada_final: -1,
    };
    plan.consulta = c;
    plan.lineas_origen = lineasDeParadas(red, accesos.filter(([, seg]) => seg <= maxTramo).map(([s]) => s), permitidas);
    plan.lineas_destino = lineasDeParadas(red, egresos.filter(([, seg]) => seg <= maxTramo).map(([s]) => s), permitidas);

    const nuevos = ejecutarRaptor(red, c);
    plan.ejecuciones += 1;
    let forzar;
    const nParejas = plan.lineas_origen.length * plan.lineas_destino.length;
    if (nParejas <= p.max_parejas) {
      plan.modo = "parejas";
      forzar = [];
      for (const a of plan.lineas_origen) for (const b of plan.lineas_destino) forzar.push([a, b]);
    } else {
      plan.modo = "por separado";
      forzar = plan.lineas_origen.map((a) => [a, -1]).concat(plan.lineas_destino.map((b) => [-1, b]));
    }
    for (const [primera, ultima] of forzar) {
      c.linea_forzada = primera; c.linea_forzada_final = ultima;
      for (const it of ejecutarRaptor(red, c)) {
        it.linea_forzada = primera;
        nuevos.push(it);
      }
      plan.ejecuciones += 1;
    }
    c.linea_forzada = c.linea_forzada_final = -1;
    for (const it of nuevos) ajustarSalida(red, c, it);
    for (const it of nuevos) candidatos.push(it);
  }
  const andando = itinerarioAndando(red, origen, destino, hora, p);
  if (andando) candidatos.push(andando);
  const sustituible = (it) => guaguaSustituible(red, origen, destino, it, p, maxTramo);
  const conAdicional = (it) => usaAdicional(red, it);
  const alDestino = segundosAlDestino(red, destino), pasadaDeLargo = (it) => bajarseAntes(red, alDestino, it, p, maxTramo);
  // Plan B: se busca aparte, sabiendo ya cuál es la 1.ª opción (la que queda tras quitar las que se
  // pasan de largo) y qué líneas salen directas
  const [previas] = seleccionar([...candidatos], hora, p, o, maxTramo, sustituible, [], conAdicional, pasadaDeLargo);
  const planB = buscarPlanB(red, plan, previas, p, o);
  [plan.itinerarios, plan.descartadas] = seleccionar(candidatos, hora, p, o, maxTramo, sustituible, planB, conAdicional, pasadaDeLargo);
  plan.segundos = (Date.now() - inicio) / 1000;
  return plan;
}

/**
 * Ordena los candidatos y elige los que se muestran (pasos 1-9 de planificar() de Python).
 * @param {Itinerario[]} candidatos itinerarios (se ordenan in situ).
 * @param {number} hora hora pedida (s).
 * @param {object} p parámetros.
 * @param {object} o opciones.
 * @param {number} maxTramo segundos máximos de cada tramo andando.
 * @param {function(Itinerario): string|null} [sustituible] motivo si a la ruta le sobra una guagua, o null.
 * @param {Itinerario[]} [candidatosB] candidatas a plan B (buscarPlanB()).
 * @param {function(Itinerario): boolean} [conAdicional] true si alguna guagua de la ruta es de un operador adicional (plan B).
 * @param {function(Itinerario): string|null} [pasadaDeLargo] motivo si a la ruta le sobra la última guagua bajándose antes (bajarseAntes()), o null.
 * @returns {[Itinerario[], object[]]} [mostrados, descartadas {itinerario, motivo, detalle, frente_a}].
 */
export function seleccionar(candidatos, hora, p, o, maxTramo, sustituible = () => null, candidatosB = [],
  conAdicional = () => false, pasadaDeLargo = () => null) {
  candidatos.sort(comparadorOrden(o.orden)); // sort de JS es estable, como el de Python
  let desc = [], mostrados = [];
  const d = (it, motivo, detalle, frenteA = null) => desc.push({ itinerario: it, motivo, detalle, frente_a: frenteA });

  const validos = [];
  for (const it of candidatos) {
    let motivo;
    if (!it.solo_andando && it.salida > hora + p.horizonte_s) {
      d(it, "horizonte", `sale más de ${Math.floor(p.horizonte_s / 3600)} h después de la hora pedida`);
    } else if (it.trasbordos > o.max_trasbordos) {
      d(it, "trasbordos", `${it.trasbordos} trasbordos (máximo ${o.max_trasbordos})`);
    } else if (maxTramoAndando(it) > maxTramo) {
      d(it, "andar", `un tramo andando de ${Math.floor(maxTramoAndando(it) / 60)} min ` +
        `(máximo ${Math.floor(maxTramo / 60)} min por tramo)`);
    } else if ((motivo = sustituible(it)) !== null) {
      d(it, "sustituible", motivo);
    } else {
      validos.push(it);
    }
  }

  const porFirma = new Map(), porCombo = new Map(), unicos = [];
  for (const it of validos) {
    const f = it.firma(), cb = combinacion(it).join(">");
    if (porFirma.has(f)) d(it, "duplicada", "mismos viajes que otra ruta", porFirma.get(f));
    else if (porCombo.has(cb)) d(it, "combinacion", "misma combinación de líneas que otra ruta mejor", porCombo.get(cb));
    else { porFirma.set(f, it); porCombo.set(cb, it); unicos.push(it); }
  }

  const sensatas = [];
  for (const it of unicos) {
    const mejor = unicos.find((s) => s !== it && esAbsurda(it, s));
    if (mejor === undefined || it.guaguas.length === 1) sensatas.push(it);
    else d(it, "absurda", "otra ruta con menos guaguas llega igual o antes y anda igual o menos", mejor);
  }

  const utiles = [];
  for (const it of sensatas) {
    const mejor = sensatas.find((s) => s !== it && domina(s, it));
    if (mejor === undefined || it.guaguas.length === 1) utiles.push(it);
    else d(it, "dominada", "otra ruta sale igual o más tarde, llega igual o antes y no tiene más trasbordos ni más andar", mejor);
  }

  if (utiles.length) {
    const mejorLlegada = Math.min(...utiles.map((it) => it.llegada));
    for (const it of utiles) {
      if (it.llegada > mejorLlegada + p.ventana_s && it.guaguas.length !== 1) d(it, "ventana", `llega más de ${Math.floor(p.ventana_s / 60)} min después de la mejor`);
      else mostrados.push(it);
    }
  }

  const validasB = candidatosB.filter((it) => !(it.salida > hora + p.horizonte_s) && it.trasbordos <= o.max_trasbordos
    && maxTramoAndando(it) <= maxTramo && sustituible(it) === null).sort(comparadorOrden(o.orden));
  // La 1.ª opción, sin las que se pasan de largo. Aquí no se quita ninguna: se decide después, con las del
  // plan B, porque la que sustituye a otra tiene que estar en la lista definitiva
  const primera = validasB.length ? quitarPasadasDeLargo(mostrados, p, pasadaDeLargo)[0][0] : undefined;
  const planB = rescatarPlanB(mostrados, validasB, p, conAdicional, primera);
  if (planB.length) {
    // Cada línea con plan B sale desde una sola parada: sus otras rutas desde otra parada (o la
    // misma combinación) se cambian por estas, salvo las que llegan antes que todas ellas
    const evitar = new Set(primera.guaguas.map((t) => t.linea));
    const cambiada = (it) => {
      const suyas = planB.filter((x) => x.guaguas[0].linea === it.guaguas[0]?.linea);
      if (!suyas.length || it.guaguas.length < 2 || it.guaguas.some((t) => evitar.has(t.linea))) return false;
      if (suyas.some((x) => combinacion(x).join(">") === combinacion(it).join(">"))) return true;
      return it.guaguas[0].desde !== suyas[0].guaguas[0].desde && it.llegada >= Math.min(...suyas.map((x) => x.llegada));
    };
    // La misma ruta (mismos viajes) que ya entra por el plan B no queda como descartada
    const elegidas = new Set(planB.map((it) => it.firma()));
    desc = desc.filter((x) => !elegidas.has(x.itinerario.firma()));
    const fuera = new Set(mostrados.filter(cambiada));
    mostrados = mostrados.filter((it) => !fuera.has(it));
    for (const it of fuera) {
      if (elegidas.has(it.firma())) continue;
      const mejor = planB.find((x) => combinacion(x).join(">") === combinacion(it).join(">")
        && x.guaguas[0].desde === it.guaguas[0].desde);
      if (mejor === undefined) d(it, "otra_parada", "el plan B de su línea sale desde otra parada");
      else d(it, "combinacion", "misma combinación de líneas que otra ruta mejor", mejor);
    }
    mostrados = mostrados.concat(planB).sort(comparadorOrden(o.orden));
  }

  const [quedan, deLargo] = quitarPasadasDeLargo(mostrados, p, pasadaDeLargo);
  mostrados = quedan;
  desc.push(...deLargo);

  // Tras la 1.ª opción, antes las que no dependen de sus líneas
  if (mostrados.length) {
    const suyas = new Set(mostrados[0].guaguas.map((t) => t.linea));
    const depende = (it) => it.guaguas.some((t) => suyas.has(t.linea));
    const resto = mostrados.slice(1);
    mostrados = [mostrados[0], ...resto.filter((it) => !depende(it)), ...resto.filter(depende)];
  }
  return [mostrados, desc];
}

/**
 * Nombre corto de la línea; las de un operador adicional llevan su prefijo delante.
 * @param {object} red red.
 * @param {number} linea índice de línea.
 * @returns {string}
 */
export function nombreLinea(red, linea) {
  return red.operadores[red.linea_operador[linea]].prefijo + red.linea_nombres[linea];
}

/**
 * Segundos -> "HH:MM", con " (+d)" si es de otro día (como _hhmm de Python).
 * @param {number} seg segundos desde las 00:00 de la fecha de consulta.
 * @returns {string}
 */
export function hhmm(seg) {
  const [dias, resto] = divmod(seg, DIA);
  const t = `${String(Math.floor(resto / 3600)).padStart(2, "0")}:${String(Math.floor(resto % 3600 / 60)).padStart(2, "0")}`;
  return dias ? `${t} (+${dias})` : t;
}

/**
 * Índices de línea que corresponden al texto ("17", "M17" con la letra del operador, o el ID con prefijo).
 * @param {object} red red.
 * @param {string} texto línea escrita por el usuario.
 * @returns {number[]}
 */
export function buscarLineas(red, texto) {
  let t = texto.trim();
  const i = red.linea_ids.indexOf(t);
  if (i >= 0) return [i];
  let operador = null;
  // Los adicionales, antes que el principal (el primero de red.operadores)
  for (const op of Object.values(red.operadores).reverse()) {
    const n = op.letra.length;
    if (n && t.slice(0, n).toUpperCase() === op.letra.toUpperCase() && t.slice(n)) { operador = op.id; t = t.slice(n); break; }
  }
  const encontradas = [];
  red.linea_nombres.forEach((n, l) => {
    if (n.toLowerCase() === t.toLowerCase() && (operador === null || red.linea_operador[l] === operador)) encontradas.push(l);
  });
  if (operador === null) {
    const principal = encontradas.filter((l) => !esAdicional(red, l));
    return principal.length ? principal : encontradas;
  }
  return encontradas;
}

/**
 * Igualdad por valor de 2 itinerarios (como la de las dataclasses de Python).
 * @param {Itinerario} a itinerario.
 * @param {Itinerario} b itinerario.
 * @returns {boolean}
 */
function iguales(a, b) {
  if (a.solo_andando !== b.solo_andando || a.linea_forzada !== b.linea_forzada || a.tramos.length !== b.tramos.length) return false;
  const campos = ["tipo", "desde", "hasta", "salida", "llegada", "ruta", "linea", "viaje", "dia", "pos_subida", "pos_bajada"];
  return a.tramos.every((t, i) => campos.every((k) => t[k] === b.tramos[i][k]));
}

/**
 * Texto con la parada de la línea más cercana a un lugar y su distancia.
 * Empate de distancia: gana el stop_id menor (como _mas_cercana de Python).
 * @param {object} red red.
 * @param {Iterable<number>} paradas paradas de la línea.
 * @param {object} lugar origen o destino.
 * @returns {string}
 */
function masCercana(red, paradas, lugar) {
  let mejor = -1, mejorD = Infinity;
  for (const s of paradas) {
    const d = haversineM(lugar.lat, lugar.lon, red.stop_lat[s], red.stop_lon[s]);
    if (d < mejorD || (d === mejorD && cmpTexto(red.stop_ids[s], red.stop_ids[mejor]) < 0)) { mejor = s; mejorD = d; }
  }
  if (mejor < 0) return "";
  return ` (su parada más cercana, ${red.stop_nombres[mejor]}, está a ${formatoSinDecimales(mejorD)} m en línea recta)`;
}

/**
 * Explica por qué una línea aparece o no en los resultados (como explicar_linea).
 * @param {object} red red.
 * @param {object} plan resultado de planificar().
 * @param {string} texto línea pedida.
 * @returns {string[]} líneas de texto.
 */
export function explicarLinea(red, plan, texto) {
  const lineas = buscarLineas(red, texto);
  if (!lineas.length) return [`No existe ninguna línea '${texto}'.`];
  const c = plan.consulta;
  const salidaTxt = [];
  const contiene = (it, l) => combinacion(it).includes(l);
  const nombreCombo = (it) => combinacion(it).map((x) => (x === "andando" ? "andando" : nombreLinea(red, x)));
  for (const l of lineas) {
    salidaTxt.push(`Línea ${nombreLinea(red, l)} (${red.linea_largos[l]}):`);
    const usan = [];
    plan.itinerarios.forEach((it, i) => { if (contiene(it, l)) usan.push(i + 1); });
    if (usan.length) salidaTxt.push(`  Aparece en las rutas ${usan.join(", ")}.`);
    const vistos = new Set();
    for (const d of plan.descartadas) {
      const clave = combinacion(d.itinerario).join(">");
      if (d.motivo === "duplicada" || !contiene(d.itinerario, l) || vistos.has(clave)) continue;
      vistos.add(clave);
      let ref = "";
      if (d.frente_a !== null) {
        const n = plan.itinerarios.findIndex((it) => iguales(it, d.frente_a)) + 1;
        const lineasRef = combinacion(d.frente_a).filter((x) => x !== "andando").map((x) => nombreLinea(red, x)).join(" > ") || "andando";
        ref = (n ? ` frente a la ruta ${n}` : " frente a") + ` (${lineasRef})`;
      }
      salidaTxt.push(`  Descartada ${nombreCombo(d.itinerario).join(" > ")} (sale ${hhmm(d.itinerario.salida)}, ` +
        `llega ${hhmm(d.itinerario.llegada)}): ${d.detalle}${ref}.`);
    }
    if (usan.length || vistos.size) continue;

    // No aparece en ninguna ruta encontrada: diagnóstico
    const rutasL = [];
    red.ruta_linea.forEach((x, r) => { if (x === l) rutasL.push(r); });
    if (!rutasL.some((r) => c.rutas_permitidas[r])) { salidaTxt.push("  Excluida por el filtro de operador."); continue; }
    const paradasL = new Set();
    for (const r of rutasL) for (let q = 0; q < red.ruta_n_paradas[r]; q++) paradasL.add(paradaDeRuta(red, r, q));
    const acc = new Set(c.accesos.filter(([, seg]) => seg <= c.max_tramo_andar).map(([s]) => s));
    const egr = new Set(c.egresos.filter(([, seg]) => seg <= c.max_tramo_andar).map(([s]) => s));
    const enOrigen = new Set([...paradasL].filter((s) => acc.has(s)));
    const enDestino = new Set([...paradasL].filter((s) => egr.has(s)));
    if (!enOrigen.size) salidaTxt.push("  No pasa por el radio de origen" + masCercana(red, paradasL, plan.origen) + ".");
    if (!enDestino.size) salidaTxt.push("  No pasa por el radio de destino" + masCercana(red, paradasL, plan.destino) + ".");
    let circula = false;
    for (const r of rutasL) {
      for (let d = 0; d < 3 && !circula; d++) {
        for (let v = red.ruta_viajes_ini[r]; v < red.ruta_viajes_ini[r] + red.ruta_n_viajes[r]; v++) {
          if (c.servicios_activos[d][red.viaje_servicio[v]]) { circula = true; break; }
        }
      }
    }
    if (!circula) { salidaTxt.push("  No circula ese día (ni la víspera ni el día siguiente)."); continue; }
    if (enOrigen.size && enDestino.size) {
      let enOrden = false;
      for (const r of rutasL) {
        const pos = [];
        for (let q = 0; q < red.ruta_n_paradas[r]; q++) pos.push(paradaDeRuta(red, r, q));
        const ia = [], ib = [];
        pos.forEach((s, q) => { if (enOrigen.has(s)) ia.push(q); if (enDestino.has(s)) ib.push(q); });
        if (ia.length && ib.length && Math.min(...ia) < Math.max(...ib)) enOrden = true;
      }
      if (!enOrden) { salidaTxt.push("  Pasa por el origen y por el destino, pero en sentido contrario."); continue; }
      c.linea_forzada = c.linea_forzada_final = l;
      let its;
      try { its = ejecutarRaptor(red, c); } finally { c.linea_forzada = c.linea_forzada_final = -1; }
      if (!its.length) {
        salidaTxt.push("  No hay ningún viaje que salga del origen en las próximas horas " +
          `(o algún tramo andando supera ${Math.floor(c.max_tramo_andar / 60)} min).`);
      } else {
        salidaTxt.push(`  Forzándola: sale ${hhmm(its[0].salida)}, llega ${hhmm(its[0].llegada)}; ` +
          "no entró en la búsqueda (modo 'por separado'): avísame, puede ser un fallo.");
      }
    } else if (!enOrigen.size && !enDestino.size) {
      salidaTxt.push("  Solo podría ser la guagua del medio de un trayecto de 3, y ninguna ruta encontrada la usa.");
    } else if (plan.modo === "por separado") {
      salidaTxt.push("  Con tantas líneas no se prueban todas las parejas: solo se forzó como 1ª o como última " +
        "guagua, y ninguna ruta con ella pasó los filtros.");
    } else {
      salidaTxt.push("  Se probó con todas las líneas del otro extremo y no hay ninguna combinación posible " +
        "a esa hora (o algún tramo andando supera el límite).");
    }
  }
  return salidaTxt;
}
