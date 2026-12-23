// Registro del último viaje con avisos, para saber por qué no ha avisado: cuántas posiciones han
// llegado (del GPS del mapa y del de segundo plano), cuántas con la app detrás, el mayor retraso
// entre la lectura del GPS y su llegada a la web (si la web se queda congelada con el móvil
// bloqueado, las posiciones llegan de golpe al desbloquear, con minutos de retraso) y qué avisos
// han salido y por dónde. Además, para saber por qué el seguimiento no avanza: las posiciones
// descartadas por mala precisión, cuándo cambia de fase (andando, esperando, en la guagua), cuántas
// veces se recalcula el camino a pie y el último error. Solo contadores, horas y nombres de
// línea, nunca coordenadas; se guarda solo en el móvil y se ve en "Detalles técnicos"
// (pantalla "i").

export const CLAVE_REGISTRO = "guaguas.registro_viaje.v1";

/**
 * Registro vacío de un viaje.
 * @param {string} linea línea con la que empieza.
 * @param {number} ms hora de inicio (Date.now()).
 * @param {boolean} solo si los avisos se han encendido solos (si no, con el botón).
 * @returns {object}
 */
export function nuevoRegistro(linea, ms, solo) {
  return { linea, inicio: ms, solo, mapa: 0, fondo: 0, detras: 0, ultimaDetras: null, retrasoMax: 0, avisos: [], fin: null,
    malas: 0, fases: [], pie: 0, error: null };
}

/** Fases que se guardan como mucho (las primeras: un viaje normal tiene pocas). */
const MAX_FASES = 30;

/**
 * Anota la fase del seguimiento si ha cambiado (cambia r).
 * @param {object} r registro.
 * @param {string} fase texto corto ("andando", "esperando la 12", "en la 12", "llegada").
 * @param {number} ms hora.
 */
export function anotarFase(r, fase, ms) {
  r.fases ??= [];
  if (r.fases.at(-1)?.fase === fase || r.fases.length >= MAX_FASES) return;
  r.fases.push({ fase, ms });
}

/**
 * Anota un error del seguimiento (cambia r): se queda el último, con cuántos ha habido.
 * @param {object} r registro.
 * @param {unknown} err error capturado.
 * @param {number} ms hora.
 */
export function anotarError(r, err, ms) {
  r.error = { texto: String(err?.message ?? err).slice(0, 200), ms, veces: (r.error?.veces ?? 0) + 1 };
}

/**
 * Anota una posición recibida (cambia r).
 * @param {object} r registro.
 * @param {"mapa"|"fondo"} fuente de qué GPS viene.
 * @param {boolean} detras si la app no estaba a la vista.
 * @param {number} lecturaMs hora de la lectura del GPS.
 * @param {number} ahoraMs hora de llegada a la web.
 */
export function anotarPosicion(r, fuente, detras, lecturaMs, ahoraMs) {
  r[fuente === "fondo" ? "fondo" : "mapa"]++;
  if (detras) { r.detras++; r.ultimaDetras = ahoraMs; }
  r.retrasoMax = Math.max(r.retrasoMax, Math.round((ahoraMs - lecturaMs) / 1000));
}

/**
 * Anota un aviso de bajada (cambia r).
 * @param {object} r registro.
 * @param {"preparate"|"timbre"} tipo aviso.
 * @param {"notificacion"|"vibracion"} via cómo ha salido.
 * @param {boolean} detras si la app no estaba a la vista.
 * @param {number} ms hora.
 */
export function anotarAviso(r, tipo, via, detras, ms) {
  r.avisos.push({ tipo, via, detras, ms });
}

/**
 * Hora local "HH:MM" de un instante.
 * @param {number} ms instante (Date.now()).
 * @returns {string}
 */
function hhmm(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * Resumen en texto del registro, para "Detalles técnicos".
 * @param {object|null} r registro guardado.
 * @returns {string}
 */
export function textoRegistro(r) {
  if (!r) return "Aún no hay ningún viaje con avisos.";
  const nombres = { preparate: "Prepárate", timbre: "Toca el timbre" };
  const avisos = r.avisos.length
    ? r.avisos.map((a) => `${nombres[a.tipo] ?? a.tipo} a las ${hhmm(a.ms)} (${a.via === "notificacion" ? "notificación" : "vibración"}${a.detras ? ", app detrás" : ""})`).join("; ")
    : "ninguno";
  // Registros guardados antes de anotar fases, descartadas y errores: sin esas partes
  const fases = r.fases?.length ? ` Seguimiento: ${r.fases.map((f) => `${f.fase} ${hhmm(f.ms)}`).join(", ")}.` : "";
  const malas = r.malas ? ` Descartadas por mala precisión: ${r.malas}.` : "";
  const pie = r.pie ? ` Camino a pie recalculado: ${r.pie} ${r.pie === 1 ? "vez" : "veces"}.` : "";
  const error = r.error ? ` Error: ${r.error.texto} (a las ${hhmm(r.error.ms)}${r.error.veces > 1 ? `, ${r.error.veces} veces` : ""}).` : "";
  return `${r.linea}, desde las ${hhmm(r.inicio)}${r.solo ? " (avisos encendidos solos)" : ""}${r.fin ? ` hasta las ${hhmm(r.fin)}` : ""}. `
    + `Posiciones: ${r.mapa} del mapa y ${r.fondo} de segundo plano; ${r.detras} con la app detrás`
    + `${r.ultimaDetras ? ` (la última a las ${hhmm(r.ultimaDetras)})` : ""}.${malas} Mayor retraso de una posición: ${r.retrasoMax} s. Avisos: ${avisos}.`
    + `${fases}${pie}${error}`;
}

/**
 * Lee el registro guardado (null si no hay o no se puede leer).
 * @returns {object|null}
 */
export function leerRegistro() {
  try {
    const r = JSON.parse(localStorage.getItem(CLAVE_REGISTRO) ?? "null");
    return r && typeof r === "object" && Array.isArray(r.avisos) ? r : null;
  } catch {
    return null;
  }
}

/**
 * Guarda el registro (sin almacenamiento, nada).
 * @param {object} r registro.
 */
export function guardarRegistro(r) {
  try { localStorage.setItem(CLAVE_REGISTRO, JSON.stringify(r)); } catch { /* sin almacenamiento */ }
}
