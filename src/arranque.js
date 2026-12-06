// Texto de los tiempos del arranque para la pantalla "i" (medidos en app.js, worker.js y mapa.js).

/**
 * Milisegundos como texto ("850 ms", "1,2 s").
 * @param {number} ms milisegundos.
 * @returns {string}
 */
function tiempo(ms) {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1).replace(".", ",")} s`;
}

/**
 * Texto del arranque: cuándo se puede buscar y, dentro de la carga de datos, cuándo acaba cada
 * paso; y, si ya se ha abierto el mapa, lo que tardó la primera vez.
 * @param {{modulos: number, listo: number, datos: object|null}|null} app ms desde que se abre la
 *   página hasta tener el JS cargado y hasta poder buscar, y los pasos del Worker (arranque de
 *   cargarDesde: ms desde que empieza a cargar).
 * @param {{librerias: number|null, estilo: number|null, fondo_leido: number|null, fondo: number|null}} mapa
 *   pasos de la primera apertura del mapa (arranqueMapa()).
 * @returns {string}
 */
export function textoArranque(app, mapa) {
  if (!app) return "Sin medir.";
  const partes = [`Buscar, listo a ${tiempo(app.listo)} de abrir la app (JS cargado a ${tiempo(app.modulos)}).`];
  const d = app.datos;
  if (d) {
    const pasos = [["red leída", d.leer_red], ["red", d.red], ["sitios", d.sitios], ["grafo peatonal", d.peatonal]]
      .filter(([, ms]) => ms !== null && ms !== undefined).map(([n, ms]) => `${n} ${tiempo(ms)}`);
    partes.push(`Datos: ${tiempo(d.total)} (${pasos.join(", ")}), empezando a ${tiempo(d.inicio)}.`);
  }
  if (mapa.librerias !== null) {
    const pasos = [["librerías", mapa.librerias], ["mapa", mapa.estilo], ["fondo leído", mapa.fondo_leido], ["fondo", mapa.fondo]]
      .filter(([, ms]) => ms !== null).map(([n, ms]) => `${n} ${tiempo(ms)}`);
    partes.push(`Mapa, la primera vez: ${pasos.join(", ")}.`);
  }
  return partes.join(" ");
}
