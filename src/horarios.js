// Horas de cada tarjeta de la lista: la salida anterior de su 1.ª guagua, la elegida y las 2
// siguientes, cada una con la ruta recalculada (llegada y trasbordos). Solo presentación: el
// router (y su paridad con Python) no cambia. Puro (sin DOM), para probarlo en Node.

import { esEstimada, salida, serviciosActivos, sumarDias } from "./paquete.js";
import { combinacion, usaAdicional } from "./planificador.js";
import { DIA, Itinerario, Tramo, ejecutarRaptor } from "./raptor.js";

const SIGUIENTES = 2;

/**
 * Salidas de una línea desde una parada, de todas sus variantes, en el día de la consulta y los
 * 2 de al lado (los viajes que pasan de las 24:00). Sin repetir hora y sin la última parada.
 * @param {object} red red.
 * @param {number} s parada.
 * @param {number} l línea.
 * @param {string} fecha fecha de la consulta (AAAA-MM-DD).
 * @returns {Array<{hora: number, estimada: boolean}>} ordenadas; hora en segundos del día de `fecha`.
 */
export function salidasDeLinea(red, s, l, fecha) {
  const horas = new Map();
  for (const d of [-1, 0, 1]) {
    let activos;
    try { activos = serviciosActivos(red, sumarDias(fecha, d)); } catch { continue; } // fuera de los datos
    for (let e = red.parada_rutas_ini[s]; e < red.parada_rutas_ini[s] + red.parada_rutas_n[s]; e++) {
      const r = red.parada_rutas_ruta[e], pos = red.parada_rutas_pos[e];
      if (red.ruta_linea[r] !== l || pos === red.ruta_n_paradas[r] - 1) continue;
      const estimada = esEstimada(red, r, pos);
      for (let v = red.ruta_viajes_ini[r]; v < red.ruta_viajes_ini[r] + red.ruta_n_viajes[r]; v++) {
        if (!activos[red.viaje_servicio[v]]) continue;
        const t = salida(red, v, pos) + d * DIA;
        horas.set(t, (horas.get(t) ?? false) || estimada);
      }
    }
  }
  return [...horas].sort((a, b) => a[0] - b[0]).map(([hora, estimada]) => ({ hora, estimada }));
}

/**
 * La misma ruta (mismas líneas y misma parada de subida) cogiendo la guagua que sale a `hora`.
 * @param {object} red red.
 * @param {object} plan resultado de planificar().
 * @param {Itinerario} it ruta.
 * @param {number} hora salida de la 1.ª guagua (s).
 * @returns {Itinerario|null} null si esa guagua no sirve (p. ej. una variante que no pasa por el destino).
 */
export function rutaALas(red, plan, it, hora) {
  const g = it.guaguas, s = g[0].desde, lineas = new Set(g.map((t) => t.linea));
  if (hora === g[0].salida) return it;
  const c = { ...plan.consulta, accesos: [[s, 0]], hora, max_rondas: g.length,
    rutas_permitidas: plan.consulta.rutas_permitidas.map((si, r) => si && lineas.has(red.ruta_linea[r])),
    linea_forzada: g[0].linea, linea_forzada_final: g[g.length - 1].linea };
  const clave = combinacion(it).join(">");
  const r = ejecutarRaptor(red, c).find((x) => combinacion(x).join(">") === clave && x.guaguas[0].salida === hora);
  if (!r) return null;
  const acceso = it.tramos[0].tipo === "andar" ? it.tramos[0].segundos : 0;
  return new Itinerario(acceso ? [new Tramo("andar", -1, s, hora - acceso, hora), ...r.tramos] : r.tramos);
}

/**
 * Línea de plan B de una ruta: con trasbordo, empieza por una línea que no sale directa y no usa
 * ninguna línea de la 1.ª opción. Las de la misma línea y parada van en 1 tarjeta.
 * @param {object} plan resultado de planificar().
 * @param {number} i posición de la ruta.
 * @returns {number} índice de la línea, o -1 si la ruta no es de plan B.
 */
export function lineaPlanB(plan, i) {
  const g = plan.itinerarios[i].guaguas;
  if (i === 0 || g.length < 2) return -1;
  const primera = new Set(plan.itinerarios[0].guaguas.map((t) => t.linea));
  const directa = plan.itinerarios.some((it) => it.guaguas.length === 1 && it.guaguas[0].linea === g[0].linea);
  return directa || g.some((t) => primera.has(t.linea)) ? -1 : g[0].linea;
}

/**
 * Horas de una tarjeta con una o varias rutas que empiezan por la misma línea y parada.
 * @param {object} red red.
 * @param {object} plan resultado de planificar().
 * @param {number[]} rutas posiciones en plan.itinerarios (con guaguas).
 * @param {object} p parámetros (parametrosDe).
 * @returns {Array<{hora: number, estimada: boolean, tipo: "anterior"|"elegida"|"siguiente",
 *   opciones: Array<{ruta: number, it: Itinerario}>}>} opciones: las rutas a esa hora, por llegada,
 *   hasta p.ventana_s después de la mejor (las que solo usan el operador principal, de la mejor de ellas).
 */
export function horasDeTarjeta(red, plan, rutas, p) {
  const its = rutas.map((i) => plan.itinerarios[i]), g = its[0].guaguas[0];
  const todas = salidasDeLinea(red, g.desde, g.linea, plan.fecha);
  const con = (x, tipo) => {
    const opciones = [];
    its.forEach((it, k) => { const r = rutaALas(red, plan, it, x.hora); if (r) opciones.push({ ruta: rutas[k], it: r }); });
    if (!opciones.length) return null;
    opciones.sort((a, b) => a.it.llegada - b.it.llegada || a.ruta - b.ruta);
    const mejorPrincipal = opciones.find((o) => !usaAdicional(red, o.it));
    return { ...x, tipo, opciones: opciones.filter((o) =>
      o.it.llegada <= (usaAdicional(red, o.it) ? opciones[0] : mejorPrincipal).it.llegada + p.ventana_s) };
  };
  // Con varios trasbordos se elige la 1.ª guagua que se alcanza andando; con una sola ruta, la del router
  const acceso = its[0].tramos[0].tipo === "andar" ? its[0].tramos[0].segundos : 0;
  const desde = rutas.length > 1 ? plan.hora + acceso : g.salida, horas = [];
  let k = todas.findIndex((x) => x.hora >= desde);
  if (k < 0) return [];
  const limite = todas[k].hora + p.horizonte_s;
  for (; k < todas.length && todas[k].hora <= limite && horas.length <= SIGUIENTES; k++) {
    const h = con(todas[k], horas.length ? "siguiente" : "elegida");
    if (h) horas.push(h);
  }
  if (!horas.length) return [];
  for (k = todas.findIndex((x) => x.hora === horas[0].hora) - 1; k >= 0 && todas[k].hora >= horas[0].hora - p.horizonte_s; k--) {
    const h = con(todas[k], "anterior");
    if (h) { horas.unshift(h); break; }
  }
  return horas;
}
