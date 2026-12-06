// Convierte un plan del router en datos simples para la interfaz (se pueden enviar con
// postMessage: sin clases ni getters). Equivale a lo que muestra la CLI de Python.

import { haversineM } from "./geo.js";
import { avisosFecha, esEstimada, paradaDeRuta } from "./paquete.js";
import { combinacion, nombreLinea, salidaConMargen, textoSalida } from "./planificador.js";

// Global no publica colores de línea: todas sus etiquetas van en este azul.
const COLOR_GLOBAL = ["1D5C8C", "FFFFFF"];
const COLOR_SIN_DATO = ["5F6368", "FFFFFF"];

/**
 * Línea para mostrar: nombre (con "G" en Global), operador y colores (hex sin "#").
 * @param {object} red red.
 * @param {number} l índice de línea.
 * @returns {{indice: number, nombre: string, largo: string, operador: string, color: string, texto: string}}
 */
export function lineaVista(red, l) {
  const operador = red.linea_operador[l];
  let [color, texto] = [red.linea_colores[l] || "", red.linea_colores_texto[l] || ""];
  if (!color) [color, texto] = operador === "global" ? COLOR_GLOBAL : COLOR_SIN_DATO;
  return { indice: l, nombre: nombreLinea(red, l), largo: red.linea_largos[l], operador, color, texto: texto || "FFFFFF" };
}

/**
 * Todas las líneas para el selector "por línea": Municipales y luego Global, por número.
 * @param {object} red red.
 * @returns {object[]}
 */
export function listaLineas(red) {
  const con = new Set(red.ruta_linea);
  const num = new Intl.Collator("es", { numeric: true });
  return [...con].map((l) => lineaVista(red, l))
    .sort((a, b) => (a.operador === b.operador ? num.compare(a.nombre, b.nombre) : a.operador === "municipales" ? -1 : 1));
}

/**
 * Recorridos distintos de una línea (para elegir una parada de la lista).
 * Las rutas con la misma secuencia de paradas (FIFO) se juntan.
 * @param {object} red red.
 * @param {number} l índice de línea.
 * @returns {Array<{destino: string, paradas: Array<{indice: number, id: string, nombre: string}>}>}
 */
export function recorridosLinea(red, l) {
  const vistos = new Map();
  red.ruta_linea.forEach((x, r) => {
    if (x !== l) return;
    const paradas = [];
    for (let q = 0; q < red.ruta_n_paradas[r]; q++) paradas.push(paradaDeRuta(red, r, q));
    const clave = paradas.join(",");
    if (!vistos.has(clave)) {
      vistos.set(clave, { destino: red.viaje_destino[red.ruta_viajes_ini[r]],
        paradas: paradas.map((s) => ({ indice: s, id: red.stop_ids[s], nombre: red.stop_nombres[s] })) });
    }
  });
  return [...vistos.values()];
}

/**
 * Líneas (para mostrar) que pasan por unas paradas, ordenadas como en listaLineas.
 * @param {object} red red.
 * @param {number[]} paradas paradas.
 * @returns {object[]}
 */
export function lineasDeGrupo(red, paradas) {
  const ls = new Set();
  for (const s of paradas) {
    for (let e = red.parada_rutas_ini[s]; e < red.parada_rutas_ini[s] + red.parada_rutas_n[s]; e++) {
      ls.add(red.ruta_linea[red.parada_rutas_ruta[e]]);
    }
  }
  const num = new Intl.Collator("es", { numeric: true });
  return [...ls].map((l) => lineaVista(red, l))
    .sort((a, b) => (a.operador === b.operador ? num.compare(a.nombre, b.nombre) : a.operador === "municipales" ? -1 : 1));
}

/**
 * Parada para mostrar (o null si es el origen/destino).
 * @param {object} red red.
 * @param {number} s índice de parada (-1 = origen/destino).
 * @returns {{id: string, nombre: string}|null}
 */
function parada(red, s) {
  return s < 0 ? null : { id: red.stop_ids[s], nombre: red.stop_nombres[s] };
}

/**
 * Metros de un tramo en guagua, sumando la recta entre paradas consecutivas (para desempatar
 * la guagua más larga al agrupar rutas: basta con una medida aproximada).
 * @param {object} red red.
 * @param {object} t tramo del router (ruta, pos_subida, pos_bajada).
 * @returns {number}
 */
function metrosTramo(red, t) {
  let m = 0;
  for (let q = t.pos_subida; q < t.pos_bajada; q++) {
    const a = paradaDeRuta(red, t.ruta, q), b = paradaDeRuta(red, t.ruta, q + 1);
    m += haversineM(red.stop_lat[a], red.stop_lon[a], red.stop_lat[b], red.stop_lon[b]);
  }
  return Math.round(m);
}

/**
 * Avisos de una fecha: bits y textos (de mayor a menor peso), o fuera de rango.
 * @param {object} red red.
 * @param {string} fecha fecha ISO.
 * @returns {{fuera_de_rango: boolean, bits: number, textos: string[]}}
 */
export function avisosDeFecha(red, fecha) {
  const bits = avisosFecha(red, fecha);
  const m = red.manifiesto;
  const fuera = fecha < m.rango.desde || fecha > m.rango.hasta || bits === null;
  const textos = [];
  if (!fuera) {
    for (const [bit, texto] of Object.entries(m.avisos_fecha)) if (bits & Number(bit)) textos.push(texto);
  }
  return { fuera_de_rango: fuera, bits: bits ?? 0, textos };
}

/**
 * Itinerario para mostrar: resumen (como la tabla de la CLI) y tramos con nombres.
 * Las horas estimadas se marcan como en la CLI: salida estimada si la 1ª guagua sube en
 * una parada con hora estimada; llegada, si la última baja en una.
 * @param {object} red red.
 * @param {object} it itinerario.
 * @param {object} [plan] plan: un tramo andando desde o hasta un punto del mapa es aproximado
 *   si va en línea recta (sin grafo peatonal, o una parada que no está en él).
 * @param {object} [p] parámetros (parametrosDe): con ellos y el plan, la hora de salir con margen.
 * @returns {object}
 */
export function itinerarioVista(red, it, plan, p) {
  const sal = plan && p ? salidaConMargen(red, it, plan.hora, p) : null;
  const g = it.guaguas;
  /** El tramo entre ese lugar y la parada s va en línea recta: un punto sin camino por el grafo. */
  const recta = (lugar, s) => !!lugar?.punto && !(lugar.pie && red.peatonal_nodo?.[s] >= 0);
  const aprox = (t) => t.tipo === "andar" && (it.solo_andando
    ? !!it.recta && !!(plan?.origen.punto || plan?.destino.punto)
    : (t.desde < 0 && recta(plan?.origen, t.hasta)) || (t.hasta < 0 && recta(plan?.destino, t.desde)));
  return {
    salida: it.salida, llegada: it.llegada, duracion: it.llegada - it.salida,
    trasbordos: it.trasbordos, andando_s: it.segundosAndando, andando_aprox: it.tramos.some(aprox), solo_andando: it.solo_andando,
    solo_andando_recta: it.solo_andando && it.recta !== false,
    lineas: g.map((t) => lineaVista(red, t.linea)),
    salida_estimada: g.length > 0 && esEstimada(red, g[0].ruta, g[0].pos_subida),
    llegada_estimada: g.length > 0 && esEstimada(red, g[g.length - 1].ruta, g[g.length - 1].pos_bajada),
    // "Sal a las HH:MM" (con el margen ya restado) o, si esa hora ya ha pasado, "Vas justo: sal ya"
    salir: sal && { texto: textoSalida(sal), justo: sal.justo, hora: sal.hora },
    tramos: it.tramos.map((t) => (t.tipo === "andar"
      ? { tipo: "andar", desde: parada(red, t.desde), hasta: parada(red, t.hasta), salida: t.salida,
          llegada: t.llegada, segundos: t.segundos, aprox: aprox(t) }
      : { tipo: "guagua", desde: parada(red, t.desde), hasta: parada(red, t.hasta), salida: t.salida,
          llegada: t.llegada, linea: lineaVista(red, t.linea),
          destino: red.viaje_destino[t.viaje], paradas: t.pos_bajada - t.pos_subida,
          viaje: t.viaje, dia: t.dia, metros: metrosTramo(red, t),
          salida_estimada: esEstimada(red, t.ruta, t.pos_subida),
          llegada_estimada: esEstimada(red, t.ruta, t.pos_bajada) })),
  };
}

/**
 * Plan completo para mostrar.
 * @param {object} red red.
 * @param {object} plan resultado de planificar().
 * @param {object} [p] parámetros (parametrosDe), para la hora de salir con margen.
 * @returns {object}
 */
export function planVista(red, plan, p) {
  const mostradas = new Set(plan.itinerarios.flatMap((it) => combinacion(it)));
  return {
    fecha: plan.fecha, hora: plan.hora, avisos: avisosDeFecha(red, plan.fecha),
    origen: { nombre: plan.origen.nombre, paradas: plan.origen.paradas_propias.length, sin_paradas: !plan.origen.lejos.length },
    destino: { nombre: plan.destino.nombre, paradas: plan.destino.paradas_propias.length, sin_paradas: !plan.destino.lejos.length },
    itinerarios: plan.itinerarios.map((it) => itinerarioVista(red, it, plan, p)),
    lineas_origen_sin_ruta: plan.lineas_origen.filter((l) => !mostradas.has(l)).map((l) => lineaVista(red, l)),
    modo: plan.modo, ejecuciones: plan.ejecuciones,
  };
}
