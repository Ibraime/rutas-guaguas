// Color de cada guagua de una ruta en el mapa: el de su línea y, si se repite o se parece al
// de una guagua ANTERIOR de la ruta, uno alternativo. Sin DOM: se prueba en Node.

const ALTERNATIVOS = ["D81B60", "F9A825", "7CB342", "00BCD4", "6A1B9A"];
const PARECIDOS = 120; // distancia RGB por debajo de la que 2 colores se confunden en el mapa

/**
 * Componentes RGB de un color hexadecimal de 6 cifras.
 * @param {string} hex color sin "#".
 * @returns {number[]}
 */
function rgb(hex) {
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

/**
 * True si 2 colores se confunden.
 * @param {string} a color hex sin "#".
 * @param {string} b color hex sin "#".
 * @returns {boolean}
 */
export function seParecen(a, b) {
  const x = rgb(a), y = rgb(b);
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) < PARECIDOS;
}

/**
 * Color de texto legible (negro o blanco) sobre un fondo, por luminancia.
 * @param {string} hex color de fondo sin "#".
 * @returns {string} color hex sin "#".
 */
export function textoSobre(hex) {
  const [r, g, b] = rgb(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? "000000" : "FFFFFF";
}

/**
 * Colores para las guaguas de una ruta, en orden.
 * @param {string[]} lineas color de cada línea (hex sin "#").
 * @returns {string[]}
 */
export function coloresDeRuta(lineas) {
  const usados = [];
  for (const c of lineas) {
    const libre = (x) => !usados.some((u) => seParecen(u, x));
    const valido = /^[0-9A-Fa-f]{6}$/.test(c) ? c : "5F6368";
    usados.push(libre(valido) ? valido : ALTERNATIVOS.find(libre) ?? valido);
  }
  return usados;
}
