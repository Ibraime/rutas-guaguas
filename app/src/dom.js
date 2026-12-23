// Utilidades de interfaz: creación de elementos (SIEMPRE con textContent, nunca HTML:
// los nombres de parada vienen de webs externas), iconos SVG y formatos de hora.

const SVG = "http://www.w3.org/2000/svg";

// Iconos de Material Symbols (Apache 2.0), dibujados como rutas SVG.
const ICONOS = {
  capas: "M11.99 18.54l-7.37-5.73L3 14.07l9 7 9-7-1.63-1.27-7.38 5.74zM12 16l7.36-5.73L21 9l-9-7-9 7 1.63 1.27L12 16z",
  reloj: "M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67z",
  andar: "M13.5 5.5c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zM9.8 8.9 7 23h2.1l1.8-8 2.1 2v6h2v-7.5l-2.1-2 .6-3C14.8 12 16.8 13 19 13v-2c-1.9 0-3.5-1-4.3-2.4l-1-1.6c-.4-.6-1-1-1.7-1-.3 0-.5.1-.8.1L6 8.3V13h2V9.6l1.8-.7",
  guagua: "M4 16c0 .88.39 1.67 1 2.22V20c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1h8v1c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1.78c.61-.55 1-1.34 1-2.22V6c0-3.5-3.58-4-8-4s-8 .5-8 4v10zm3.5 1c-.83 0-1.5-.67-1.5-1.5S6.67 14 7.5 14s1.5.67 1.5 1.5S8.33 17 7.5 17zm9 0c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zm1.5-6H6V6h12v5z",
  siguiente: "M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z",
  atras: "M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z",
  info: "M11 7h2v2h-2zm0 4h2v6h-2zm1-9C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8z",
  intercambiar: "M16 17.01V10h-2v7.01h-3L15 21l4-3.99h-3zM9 3 5 6.99h3V14h2V6.99h3L9 3z",
  mapa: "M20.5 3l-.16.03L15 5.1 9 3 3.36 4.9c-.21.07-.36.25-.36.48V20.5c0 .28.22.5.5.5l.16-.03L9 18.9l6 2.1 5.64-1.9c.21-.07.36-.25.36-.48V3.5c0-.28-.22-.5-.5-.5zM15 19l-6-2.11V5l6 2.11V19z",
  casa: "M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8z",
  casa_borde: "M12 5.69l5 4.5V18h-2v-6H9v6H7v-7.81l5-4.5M12 3 2 12h3v8h6v-6h2v6h6v-8h3L12 3z",
  hecho: "M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z",
  recalcular: "M9.78 11.16l-1.42 1.42c-.68-.69-1.34-1.58-1.79-2.94l1.94-.49c.32.89.77 1.5 1.27 2.01zM11 6 7 2 3 6h3.02c.02.81.08 1.54.19 2.17l1.94-.49C8.08 7.2 8.03 6.63 8.02 6H11zm10 0-4-4-4 4h2.99c-.1 3.68-1.28 4.75-2.54 5.88-.5.44-1.01.92-1.45 1.55-.34-.49-.73-.88-1.13-1.24L9.46 13.6c.93.85 1.54 1.54 1.54 3.4v5h2v-5c0-2.02.71-2.66 1.79-3.63 1.38-1.24 3.08-2.78 3.2-7.37H21z",
  ir: "M21.71 11.29l-9-9a.996.996 0 0 0-1.41 0l-9 9a.996.996 0 0 0 0 1.41l9 9c.39.39 1.02.39 1.41 0l9-9a.996.996 0 0 0 0-1.41zM14 14.5V12h-4v3H8v-4c0-.55.45-1 1-1h5V7.5l3.5 3.5-3.5 3.5z",
  bandera: "M14.4 6 14 4H5v17h2v-7h5.6l.4 2h7V6z",
  ubicacion: "M12 8c-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4-1.79-4-4-4zm8.94 3A8.994 8.994 0 0 0 13 3.06V1h-2v2.06A8.994 8.994 0 0 0 3.06 11H1v2h2.06A8.994 8.994 0 0 0 11 20.94V23h2v-2.06A8.994 8.994 0 0 0 20.94 13H23v-2h-2.06zM12 19c-3.87 0-7-3.13-7-7s3.13-7 7-7 7 3.13 7 7-3.13 7-7 7z",
  cruz: "M19 3H5c-1.1 0-1.99.9-1.99 2L3 19c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm-1 11h-4v4h-4v-4H6v-4h4V6h4v4h4v4z",
  bolsa: "M19 6h-2c0-2.76-2.24-5-5-5S7 3.24 7 6H5c-1.1 0-1.99.9-1.99 2L3 20c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2zm-7-3c1.66 0 3 1.34 3 3H9c0-1.66 1.34-3 3-3zm0 10c-2.76 0-5-2.24-5-5h2c0 1.66 1.34 3 3 3s3-1.34 3-3h2c0 2.76-2.24 5-5 5z",
  cama: "M7 13c1.66 0 3-1.34 3-3S8.66 7 7 7s-3 1.34-3 3 1.34 3 3 3zm12-6h-8v7H3V5H1v15h2v-3h18v3h2v-9c0-2.21-1.79-4-4-4z",
  buscar: "M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z",
  sol: "M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM2 13h2a1 1 0 0 0 0-2H2a1 1 0 0 0 0 2zm18 0h2a1 1 0 0 0 0-2h-2a1 1 0 0 0 0 2zM11 2v2a1 1 0 0 0 2 0V2a1 1 0 0 0-2 0zm0 18v2a1 1 0 0 0 2 0v-2a1 1 0 0 0-2 0zM5.99 4.58a1 1 0 0 0-1.41 1.41l1.06 1.06a1 1 0 0 0 1.41-1.41L5.99 4.58zm12.37 12.37a1 1 0 0 0-1.41 1.41l1.06 1.06a1 1 0 0 0 1.41-1.41l-1.06-1.06zm1.06-10.96a1 1 0 0 0-1.41-1.41l-1.06 1.06a1 1 0 0 0 1.41 1.41l1.06-1.06zM7.05 18.36a1 1 0 0 0-1.41-1.41l-1.06 1.06a1 1 0 0 0 1.41 1.41l1.06-1.06z",
  luna: "M12 3a9 9 0 1 0 9 9c0-.46-.04-.92-.1-1.36a5.39 5.39 0 0 1-4.4 2.26 5.4 5.4 0 0 1-3.14-9.8c-.44-.06-.9-.1-1.36-.1z",
  estrella: "M12 17.27 18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z",
  estrella_borde: "M22 9.24l-7.19-.62L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21 12 17.27 18.18 21l-1.63-7.03L22 9.24zM12 15.4l-3.76 2.27 1-4.28-3.32-2.88 4.38-.38L12 6.1l1.71 4.04 4.38.38-3.32 2.88 1 4.28L12 15.4z",
  arriba: "M4 12l1.41 1.41L11 7.83V20h2V7.83l5.58 5.59L20 12l-8-8-8 8z",
  abajo: "M20 12l-1.41-1.41L13 16.17V4h-2v12.17l-5.58-5.59L4 12l8 8 8-8z",
  borrar: "M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z",
  editar: "M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z",
  avion: "M21 16v-2l-8-5V3.5c0-.83-.67-1.5-1.5-1.5S10 2.67 10 3.5V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z",
  barco: "M20 21c-1.39 0-2.78-.47-4-1.32-2.44 1.71-5.56 1.71-8 0C6.78 20.53 5.39 21 4 21H2v2h2c1.38 0 2.74-.35 4-.99 2.52 1.29 5.48 1.29 8 0 1.26.65 2.62.99 4 .99h2v-2h-2zM3.95 19H4c1.6 0 3.02-.88 4-2 .98 1.12 2.4 2 4 2s3.02-.88 4-2c.98 1.12 2.4 2 4 2h.05l1.89-6.68c.08-.26.06-.54-.06-.78s-.34-.42-.6-.5L20 10.62V6c0-1.1-.9-2-2-2h-3V1H9v3H6c-1.1 0-2 .9-2 2v4.62l-1.29.42c-.26.08-.48.26-.6.5s-.15.52-.06.78L3.95 19zM6 6h12v3.97L12 8 6 9.97V6z",
  playa: "M13.13 14.56l1.43-1.43 6.44 6.44L19.57 21zm4.29-5.73 2.86-2.86c-3.95-3.95-10.35-3.96-14.3-.02 3.93-1.3 8.31-.25 11.44 2.88zM5.95 5.98c-1.3 3.93-.25 8.31 2.88 11.44l2.86-2.86C8.73 11.6 7.16 7.37 5.95 5.98zm.02-.02-.01.01c-.38 3.01 1.17 6.88 4.3 10.02l5.73-5.73c-3.13-3.13-7.01-4.68-10.02-4.3z",
  museo: "M22 11V9L12 2 2 9v2h2v9H2v2h20v-2h-2v-9h2zm-6 7h-2v-4l-2 3-2-3v4H8v-7h2l2 3 2-3h2v7z",
  tienda: "M20 4H4v2h16V4zm1 10v-2l-1-5H4l-1 5v2h1v6h10v-6h4v6h2v-6h1zm-9 4H6v-4h6v4z",
  edificio: "M4 10v7h3v-7H4zm6 0v7h3v-7h-3zM2 22h19v-3H2v3zm14-12v7h3v-7h-3zm-4.5-9L2 6v2h19V6l-9.5-5z",
  brujula: "M12 2 4.5 20.29l.71.71L12 18l6.79 3 .71-.71z",
  arbol: "M17 12h2L12 2 5.05 12H7l-3.9 6h6.92v4h3.96v-4H21z",
  birrete: "M5 13.18v4L12 21l7-3.82v-4L12 17l-7-3.82zM12 3 1 9l11 6 9-4.91V17h2V9L12 3z",
  deporte: "M20.57 14.86 22 13.43 20.57 12 17 15.57 8.43 7 12 3.43 10.57 2 9.14 3.43 7.71 2 5.57 4.14 4.14 2.71 2.71 4.14l1.43 1.43L2 7.71l1.43 1.43L2 10.57 3.43 12 7 8.43 15.57 17 12 20.57 13.43 22l1.43-1.43L16.29 22l2.14-2.14 1.43 1.43 1.43-1.43-1.43-1.43L22 16.29z",
  entrada: "M20 12c0-1.1.9-2 2-2V6c0-1.1-.9-2-2-2H4c-1.1 0-1.99.9-1.99 2v4c1.1 0 1.99.9 1.99 2s-.89 2-2 2v4c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2v-4c-1.1 0-2-.9-2-2zm-4.42 4.8L12 14.5l-3.58 2.3 1.08-4.12-3.29-2.69 4.24-.25L12 5.8l1.54 3.95 4.24.25-3.29 2.69 1.09 4.11z",
  // Material Icons (Apache 2.0): pets, local_library, mail y backpack; "plaza", propio (marco con un círculo)
  huella: "M4.5 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zm4.5-4a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zm6 0a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zm4.5 4a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zm-2.16 2.86c-.87-1.02-1.6-1.89-2.48-2.91-.46-.54-1.05-1.08-1.75-1.32-.11-.04-.22-.07-.33-.09-.25-.04-.52-.04-.78-.04s-.53 0-.79.05c-.11.02-.22.05-.33.09-.7.24-1.28.78-1.75 1.32-.87 1.02-1.6 1.89-2.48 2.91-1.31 1.31-2.92 2.76-2.62 4.79.29 1.02 1.02 2.03 2.33 2.32.73.15 3.06-.44 5.54-.44h.18c2.48 0 4.81.58 5.54.44 1.31-.29 2.04-1.31 2.33-2.32.31-2.04-1.3-3.49-2.61-4.8z",
  libro: "M12 11.55C9.64 9.35 6.48 8 3 8v11c3.48 0 6.64 1.35 9 3.55 2.36-2.19 5.52-3.55 9-3.55V8c-3.48 0-6.64 1.35-9 3.55zM12 8c1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3 1.34 3 3 3z",
  sobre: "M20 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 4-8 5-8-5V6l8 5 8-5v2z",
  camara: "M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4zM9 2 7.17 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2h-3.17L15 2H9zm3 15c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5z",
  mochila: "M20 8v12c0 1.1-.9 2-2 2H6c-1.1 0-2-.9-2-2V8c0-1.86 1.28-3.41 3-3.86V2h3v2h4V2h3v2.14c1.72.45 3 2 3 3.86zM6 12v2h10v2h2v-4H6z",
  plaza: "M3 3h18v18H3zm2 2v14h14V5zm7 3a4 4 0 1 1 0 8 4 4 0 0 1 0-8z",
  cerrar: "M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z",
};

/**
 * Crea un elemento con clase, texto (como textContent) y atributos.
 * @param {string} etiqueta nombre de la etiqueta.
 * @param {object} [opc] {clase, texto, attrs: {nombre: valor}}.
 * @param {Array<Node|string|null>} [hijos] nodos o textos (los textos van como nodos de texto).
 * @returns {HTMLElement}
 */
export function el(etiqueta, opc = {}, hijos = []) {
  const e = document.createElement(etiqueta);
  if (opc.clase) e.className = opc.clase;
  if (opc.texto !== undefined) e.textContent = opc.texto;
  for (const [k, v] of Object.entries(opc.attrs ?? {})) e.setAttribute(k, v);
  for (const h of hijos) if (h !== null && h !== undefined) e.append(h); // append(string) crea un nodo de texto
  return e;
}

/**
 * Trazado SVG de un icono (24 x 24), para dibujarlo en un lienzo.
 * @param {string} nombre clave de ICONOS.
 * @returns {string}
 */
export function trazoIcono(nombre) {
  return ICONOS[nombre];
}

/**
 * Icono SVG (decorativo: aria-hidden).
 * @param {string} nombre clave de ICONOS.
 * @returns {SVGElement}
 */
export function icono(nombre) {
  const s = document.createElementNS(SVG, "svg");
  s.setAttribute("viewBox", "0 0 24 24");
  s.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(SVG, "path");
  p.setAttribute("d", ICONOS[nombre]);
  s.append(p);
  return s;
}

/**
 * Color hexadecimal seguro para CSS ("#RRGGBB"); si no lo es, el de reserva.
 * @param {string} hex color sin "#".
 * @param {string} reserva color con "#".
 * @returns {string}
 */
export function colorSeguro(hex, reserva) {
  return /^[0-9A-Fa-f]{6}$/.test(hex) ? `#${hex}` : reserva;
}

/**
 * Etiqueta de color de una línea (span, o button si se pasa `alPulsar`).
 * Los colores se asignan por CSSOM (permitido por la CSP; no son estilos en línea del HTML).
 * @param {object} l línea {nombre, largo, color, texto}.
 * @param {function} [alPulsar] acción al tocarla.
 * @returns {HTMLElement}
 */
export function chipLinea(l, alPulsar) {
  const e = el(alPulsar ? "button" : "span", { clase: "chip-linea", texto: l.nombre,
    attrs: { title: l.largo || l.nombre, ...(alPulsar ? { type: "button" } : {}) } });
  e.style.backgroundColor = colorSeguro(l.color, "#5f6368");
  e.style.color = colorSeguro(l.texto, "#ffffff");
  if (alPulsar) e.addEventListener("click", alPulsar);
  return e;
}

/**
 * Hora "HH:MM" de unos segundos desde las 00:00 de la fecha consultada, y el día relativo.
 * @param {number} seg segundos (puede ser < 0 o >= 86400).
 * @returns {{hhmm: string, dia: number}}
 */
export function partesHora(seg) {
  const dia = Math.floor(seg / 86400);
  const r = seg - dia * 86400;
  return { hhmm: `${String(Math.floor(r / 3600)).padStart(2, "0")}:${String(Math.floor(r % 3600 / 60)).padStart(2, "0")}`, dia };
}

/**
 * Nodo con la hora, "≈" si es estimada y "+1"/"-1" si es de otro día.
 * @param {number} seg segundos.
 * @param {boolean} estimada si se marca con ≈.
 * @returns {HTMLElement}
 */
export function nodoHora(seg, estimada) {
  const { hhmm, dia } = partesHora(seg);
  const e = el("span", { texto: (estimada ? "≈" : "") + hhmm });
  if (dia) e.append(el("span", { clase: "dia-sig", texto: dia > 0 ? `+${dia}` : `${dia}` }));
  return e;
}

/**
 * Hora en texto plano: "≈08:46", "00:10 (+1)".
 * @param {number} seg segundos.
 * @param {boolean} estimada si se marca con ≈.
 * @returns {string}
 */
export function textoHora(seg, estimada) {
  const { hhmm, dia } = partesHora(seg);
  return `${estimada ? "≈" : ""}${hhmm}${dia ? ` (${dia > 0 ? "+" : ""}${dia})` : ""}`;
}

/**
 * Duración legible entre 2 horas ("51 min", "1 h 25 min"). Es la resta de las horas tal como se
 * ven, sin segundos: de 11:13 a 11:55 siempre son 42 min.
 * @param {number} desde segundos de la primera hora.
 * @param {number} hasta segundos de la segunda.
 * @returns {string}
 */
export function duracion(desde, hasta) {
  const min = Math.floor(hasta / 60) - Math.floor(desde / 60);
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}`;
}

/**
 * Minutos andando legibles, redondeando hacia arriba ("1 min" como mínimo si hay algo).
 * @param {number} seg segundos.
 * @returns {string}
 */
export function minutosAndando(seg) {
  return `${Math.max(1, Math.ceil(seg / 60))} min`;
}

/**
 * Minutos andando con "≈" si el camino es una línea recta desde o hasta un punto.
 * @param {number} seg segundos.
 * @param {boolean} aprox si es aproximado.
 * @returns {string}
 */
export function minutosCaminando(seg, aprox) {
  return (aprox ? "≈" : "") + minutosAndando(seg);
}

/**
 * Fecha ISO -> "jueves, 3 de diciembre" (sin depender de la zona horaria).
 * @param {string} fecha "AAAA-MM-DD".
 * @returns {string}
 */
export function fechaLarga(fecha) {
  const [y, m, d] = fecha.split("-").map(Number);
  return new Intl.DateTimeFormat("es", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" })
    .format(new Date(Date.UTC(y, m - 1, d)));
}

/**
 * Fecha ISO -> "03/12/2026".
 * @param {string} fecha "AAAA-MM-DD" (o una fecha-hora ISO).
 * @returns {string}
 */
export function fechaCorta(fecha) {
  const [y, m, d] = fecha.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}
