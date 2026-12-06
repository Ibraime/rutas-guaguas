// Tema de la app: Claro u Oscuro. La primera vez se toma el del sistema y se guarda; desde ahí,
// siempre el último elegido (localStorage), aunque el sistema cambie. Al arrancar lo aplica
// src/tema-inicio.js antes de pintar; aquí se cambia y se consulta. El tema es el atributo
// data-tema de <html> ("claro" | "oscuro"): estilos.css elige los colores con él y el mapa su
// estilo (temaOscuro()).

export const CLAVE = "guaguas.tema.v1";
export const TEMAS = { claro: "Claro", oscuro: "Oscuro" };

/**
 * Tema del sistema (solo para la primera vez, sin tema guardado).
 * @param {function(string): {matches: boolean}} [consulta] matchMedia.
 * @returns {"claro"|"oscuro"}
 */
export function temaDelSistema(consulta = globalThis.matchMedia) {
  return consulta?.("(prefers-color-scheme: dark)").matches ? "oscuro" : "claro";
}

/**
 * Tema que se ve ahora mismo (el de <html>; sin él, el del sistema).
 * @param {Document} [doc] documento.
 * @param {function(string): {matches: boolean}} [consulta] matchMedia.
 * @returns {"claro"|"oscuro"}
 */
export function temaElegido(doc = document, consulta = globalThis.matchMedia) {
  const t = doc.documentElement.dataset.tema;
  return t === "claro" || t === "oscuro" ? t : temaDelSistema(consulta);
}

/**
 * Aplica un tema a la página (sin guardarlo). Un valor raro no cambia nada.
 * @param {"claro"|"oscuro"} tema tema.
 * @param {Document} [doc] documento.
 */
export function aplicarTema(tema, doc = document) {
  if (tema === "claro" || tema === "oscuro") doc.documentElement.dataset.tema = tema;
}

/**
 * Guarda el tema en el móvil.
 * @param {"claro"|"oscuro"} tema tema.
 * @param {Storage} [s] almacenamiento (por defecto localStorage).
 * @returns {boolean} false si no se ha podido guardar (almacenamiento bloqueado o lleno) o el valor es raro.
 */
export function guardarTema(tema, s) {
  if (tema !== "claro" && tema !== "oscuro") return false;
  try {
    (s ?? globalThis.localStorage).setItem(CLAVE, tema);
    return true;
  } catch {
    return false;
  }
}

/**
 * True si la página se ve en oscuro.
 * @param {Document} [doc] documento.
 * @param {function(string): {matches: boolean}} [consulta] matchMedia.
 * @returns {boolean}
 */
export function temaOscuro(doc = document, consulta = globalThis.matchMedia) {
  return temaElegido(doc, consulta) === "oscuro";
}
