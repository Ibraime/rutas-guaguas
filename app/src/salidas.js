// Próximas salidas de una parada (tarjeta de parada del mapa): horas teóricas del horario, sin
// tiempo real. Puro (sin DOM), para probarlo en Node.

import { esEstimada, salida, serviciosActivos, sumarDias } from "./paquete.js";
import { lineaVista, lineasDeGrupo } from "./vista.js";

export const VENTANA_S = 2 * 3600;

/**
 * Salidas de una parada entre `hora` y `hora + ventana`, agrupadas por línea y destino. Con varias
 * paradas (las que el GTFS pone en el mismo punto y con el mismo nombre), las de todas juntas.
 * Mira también los viajes del día anterior (los que pasan de las 24:00) y del siguiente (si la
 * ventana cruza la medianoche). No cuenta la última parada de cada ruta: ahí no se sube nadie.
 * @param {object} red red.
 * @param {number[]} paradas índices de parada (la primera da el nombre).
 * @param {string} fecha fecha de la consulta (AAAA-MM-DD).
 * @param {number} hora segundos del día de `fecha`.
 * @param {number} [ventana] segundos hacia delante.
 * @returns {{ids: string[], nombre: string, lineas: object[], sin_datos: boolean,
 *   grupos: Array<{linea: object, destino: string, salidas: Array<{hora: number, estimada: boolean}>}>}}
 *   las horas, en segundos del día de `fecha` (más de 86400 si son del día siguiente).
 */
export function proximasSalidas(red, paradas, fecha, hora, ventana = VENTANA_S) {
  const grupos = new Map();
  let sinDatos = false;
  // Con una ventana que pasa de las 24:00 de mañana, también los de pasado mañana
  for (const d of hora + ventana > 2 * 86400 ? [-1, 0, 1, 2] : [-1, 0, 1]) {
    let activos;
    try {
      activos = serviciosActivos(red, sumarDias(fecha, d));
    } catch {
      if (d === 0) sinDatos = true; // fecha fuera de los datos: la tarjeta lo dice
      continue;
    }
    for (const s of paradas) for (let e = red.parada_rutas_ini[s]; e < red.parada_rutas_ini[s] + red.parada_rutas_n[s]; e++) {
      const r = red.parada_rutas_ruta[e], pos = red.parada_rutas_pos[e];
      if (pos === red.ruta_n_paradas[r] - 1) continue;
      const estimada = esEstimada(red, r, pos), l = red.ruta_linea[r];
      for (let v = red.ruta_viajes_ini[r]; v < red.ruta_viajes_ini[r] + red.ruta_n_viajes[r]; v++) {
        if (!activos[red.viaje_servicio[v]]) continue;
        const t = salida(red, v, pos) + d * 86400;
        if (t < hora || t >= hora + ventana) continue;
        const destino = red.viaje_destino[v], clave = `${l}|${destino}`;
        if (!grupos.has(clave)) grupos.set(clave, { l, destino, horas: new Map() });
        // La misma hora por 2 rutas de la misma línea y destino cuenta una vez (estimada si lo es en alguna)
        const h = grupos.get(clave).horas;
        h.set(t, (h.get(t) ?? false) || estimada);
      }
    }
  }
  const lista = [...grupos.values()].map((g) => ({
    linea: lineaVista(red, g.l),
    destino: g.destino,
    salidas: [...g.horas].sort((a, b) => a[0] - b[0]).map(([t, estimada]) => ({ hora: t, estimada })),
  }));
  lista.sort((a, b) => a.salidas[0].hora - b.salidas[0].hora || a.linea.nombre.localeCompare(b.linea.nombre, "es"));
  return { ids: paradas.map((s) => red.stop_ids[s]), nombre: red.stop_nombres[paradas[0]], lineas: lineasDeGrupo(red, paradas), sin_datos: sinDatos, grupos: lista };
}

/**
 * Paradas de la red como GeoJSON (puntos) para la capa de paradas del mapa.
 * @param {object} red red.
 * @returns {object} FeatureCollection con {id, nombre} en cada parada.
 */
export function paradasGeojson(red) {
  const features = [];
  for (let s = 0; s < red.stop_ids.length; s++) {
    // Paradas sin ninguna ruta (no deberían quedar en el paquete): no se pintan
    if (!red.parada_rutas_n[s]) continue;
    features.push({ type: "Feature", geometry: { type: "Point", coordinates: [red.stop_lon[s], red.stop_lat[s]] },
      properties: { id: red.stop_ids[s], nombre: red.stop_nombres[s] } });
  }
  return { type: "FeatureCollection", features };
}

/** Hora a la que acaba el día de las guaguas (segundos): las 4:00. Las de antes son de la noche anterior. */
export const FIN_DEL_DIA_S = 4 * 3600;

/**
 * Hasta cuándo cuenta "otra guagua hoy" para una que sale a `salida`: las primeras 4:00 que vienen
 * después. De día o de noche, las 4:00 del día siguiente; de madrugada (de 0:00 a 4:00), las de ese
 * mismo día: las guaguas de la mañana ya no son "otra" para quien pierde la última de la noche.
 * @param {number} salida segundos del día de la consulta (más de 86400 si sale al día siguiente).
 * @returns {number} segundos del día de la consulta.
 */
export function finDelDia(salida) {
  return FIN_DEL_DIA_S + 86400 * (Math.floor((salida - FIN_DEL_DIA_S) / 86400) + 1);
}

/**
 * Guaguas de un itinerario que son la última de su línea y destino desde su parada de subida en
 * lo que queda del día (hasta finDelDia(), y como poco la hora siguiente): si se pierden, no hay otra.
 * @param {object} red red.
 * @param {object} it itinerario del planificador (tramos con desde, salida, linea y viaje).
 * @param {string} fecha fecha de la consulta (AAAA-MM-DD).
 * @returns {object[]} líneas (lineaVista) de esas guaguas, en orden.
 */
export function ultimasDelDia(red, it, fecha) {
  const ultimas = [];
  for (const t of it.tramos) {
    if (t.tipo !== "guagua") continue;
    const destino = red.viaje_destino[t.viaje];
    const r = proximasSalidas(red, [t.desde], fecha, t.salida + 1, Math.max(finDelDia(t.salida) - t.salida, 3600));
    if (!r.grupos.some((g) => g.linea.indice === t.linea && g.destino === destino)) ultimas.push(lineaVista(red, t.linea));
  }
  return ultimas;
}
