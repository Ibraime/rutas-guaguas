// Comparación de lugares (origen y destino) y límites de la isla. Sin DOM: se prueba en Node.

/** Caja de Gran Canaria: [oeste, sur], [este, norte] (grados). Es también la del fondo del mapa. */
export const LIMITES_ISLA = Object.freeze([Object.freeze([-15.90, 27.70]), Object.freeze([-15.33, 28.20])]);

/**
 * True si una posición está fuera de Gran Canaria (de su caja): desde ahí no hay ninguna ruta.
 * @param {{lat: number, lon: number}} p posición.
 * @returns {boolean} false si faltan las coordenadas.
 */
export function fueraDeGranCanaria(p) {
  const [[oeste, sur], [este, norte]] = LIMITES_ISLA;
  return p.lon < oeste || p.lon > este || p.lat < sur || p.lat > norte;
}

/**
 * True si 2 lugares son el mismo a efectos de una consulta: comparten alguna parada.
 * Así tampoco vale ir de un grupo ("San Telmo") a una de sus propias paradas. Las 2 aceras
 * de una calle tienen stop_id distintos y NO son el mismo lugar.
 * @param {{ids: string[]}|null} a lugar.
 * @param {{ids: string[]}|null} b lugar.
 * @returns {boolean}
 */
export function mismoLugar(a, b) {
  if (!a || !b) return false;
  const ids = new Set(a.ids);
  return b.ids.some((id) => ids.has(id));
}
