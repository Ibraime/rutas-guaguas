// Comparación de lugares (origen y destino). Sin DOM: se prueba en Node.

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
