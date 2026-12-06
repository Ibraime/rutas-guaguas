// Utilidades geográficas y de texto. Port de pipeline/raptor_ref/geo.py.
// Las operaciones siguen el mismo orden que en Python para dar los mismos decimales.

export const RADIO_TIERRA_M = 6371000.0;
const GRADOS_A_RADIANES = Math.PI / 180.0; // igual que math.radians de CPython

/**
 * Distancia ortodrómica en metros entre 2 puntos (fórmula de haversine).
 * @param {number} lat1 latitud del primer punto (grados).
 * @param {number} lon1 longitud del primer punto (grados).
 * @param {number} lat2 latitud del segundo punto (grados).
 * @param {number} lon2 longitud del segundo punto (grados).
 * @returns {number} metros.
 */
export function haversineM(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * GRADOS_A_RADIANES;
  const p2 = lat2 * GRADOS_A_RADIANES;
  const dp = p2 - p1;
  const dl = (lon2 - lon1) * GRADOS_A_RADIANES;
  const s1 = Math.sin(dp / 2);
  const s2 = Math.sin(dl / 2);
  const a = s1 * s1 + Math.cos(p1) * Math.cos(p2) * s2 * s2;
  return 2 * RADIO_TIERRA_M * Math.asin(Math.sqrt(a));
}

/**
 * Tiempo andando en segundos (redondeado hacia arriba) para una distancia en línea recta.
 * @param {number} distanciaM distancia en línea recta (m).
 * @param {number} velocidadKmh velocidad a pie.
 * @param {number} factor corrección de línea recta a recorrido real.
 * @returns {number} segundos.
 */
export function segundosAndando(distanciaM, velocidadKmh, factor) {
  return Math.ceil(distanciaM * factor / (velocidadKmh / 3.6));
}

/**
 * Minúsculas, sin tildes ni signos y con espacios simples (como normalizar() de Python).
 * @param {string} texto texto original.
 * @returns {string} texto normalizado.
 */
export function normalizar(texto) {
  const sinTildes = texto.normalize("NFD").replace(/\p{Mn}/gu, "");
  let limpio = "";
  for (const c of sinTildes.toLowerCase()) {
    limpio += /[\p{L}\p{N}]/u.test(c) ? c : " ";
  }
  return limpio.split(/\s+/).filter(Boolean).join(" ");
}

/**
 * Formatea un número sin decimales como "{:.0f}" de Python (empate exacto en .5: al par).
 * @param {number} x valor.
 * @returns {string} texto.
 */
export function formatoSinDecimales(x) {
  const abajo = Math.floor(x);
  const resto = x - abajo;
  let n;
  if (resto > 0.5) n = abajo + 1;
  else if (resto < 0.5) n = abajo;
  else n = abajo % 2 === 0 ? abajo : abajo + 1;
  return String(n === 0 ? 0 : n); // sin "-0"
}

/**
 * División entera hacia abajo y resto no negativo, como divmod() de Python.
 * @param {number} a dividendo (entero).
 * @param {number} b divisor (entero positivo).
 * @returns {[number, number]} [cociente, resto].
 */
export function divmod(a, b) {
  const q = Math.floor(a / b);
  return [q, a - q * b];
}

/**
 * Suma de números como sum() de CPython >= 3.12 con floats: el primero tal cual y el
 * resto con la suma compensada de Neumaier (si no, el último decimal puede diferir).
 * @param {number[]} valores sumandos (al menos 1).
 * @returns {number} suma.
 */
export function sumaPython(valores) {
  let f = valores[0], c = 0.0;
  for (let i = 1; i < valores.length; i++) {
    const x = valores[i];
    const t = f + x;
    if (Math.abs(f) >= Math.abs(x)) c += (f - t) + x;
    else c += (x - t) + f;
    f = t;
  }
  if (c && Number.isFinite(c)) f += c;
  return f;
}
