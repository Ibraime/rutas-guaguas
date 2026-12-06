// "Casa": parada guardada SOLO en el móvil (localStorage), nunca en el código ni en el
// repositorio. Se guardan los stop_id (estables entre exportaciones) y el nombre.
// localStorage puede fallar (modo incógnito, almacenamiento lleno o bloqueado): todas las
// lecturas y escrituras van en try/catch y la app funciona igual sin casa.

export const CLAVE = "guaguas.casa.v1";
const MAX_PARADAS = 100;
const MAX_NOMBRE = 200;

/**
 * Almacenamiento por defecto (localStorage), o null si el navegador no deja usarlo.
 * @returns {Storage|null}
 */
function almacen() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null; // acceder a localStorage puede lanzar SecurityError
  }
}

/**
 * Comprueba que un valor leído tiene la forma de una casa válida.
 * Lo guardado puede estar corrupto o haberlo escrito otra versión de la app.
 * @param {any} v valor ya parseado.
 * @returns {boolean}
 */
function esValida(v) {
  return v !== null && typeof v === "object" && typeof v.nombre === "string" && v.nombre.length > 0
    && v.nombre.length <= MAX_NOMBRE && Array.isArray(v.ids) && v.ids.length > 0 && v.ids.length <= MAX_PARADAS
    && v.ids.every((id) => typeof id === "string" && id.length > 0 && id.length <= 64);
}

/**
 * Lee la casa guardada.
 * @param {Storage|null} [s] almacenamiento (para tests); por defecto, localStorage.
 * @returns {{ids: string[], nombre: string}|null} la casa, o null si no hay o no se puede leer.
 */
export function leerCasa(s = almacen()) {
  try {
    const texto = s?.getItem(CLAVE);
    if (!texto) return null;
    const v = JSON.parse(texto);
    return esValida(v) ? { ids: [...v.ids], nombre: v.nombre } : null;
  } catch {
    return null;
  }
}

/**
 * Guarda un lugar como casa.
 * @param {{ids: string[], nombre: string}} lugar lugar elegido (stop_id y nombre).
 * @param {Storage|null} [s] almacenamiento (para tests).
 * @returns {boolean} true si se ha guardado.
 */
export function guardarCasa(lugar, s = almacen()) {
  const v = { ids: lugar?.ids, nombre: lugar?.nombre };
  if (!esValida(v)) return false;
  try {
    if (!s) return false;
    s.setItem(CLAVE, JSON.stringify(v));
    return true;
  } catch {
    return false; // p. ej. QuotaExceededError
  }
}

/**
 * Borra la casa guardada.
 * @param {Storage|null} [s] almacenamiento (para tests).
 * @returns {boolean} true si se ha borrado (o no había).
 */
export function borrarCasa(s = almacen()) {
  try {
    s?.removeItem(CLAVE);
    return true;
  } catch {
    return false;
  }
}

/**
 * True si un lugar es la casa (mismas paradas, sin importar el orden).
 * @param {{ids: string[]}|null} lugar lugar.
 * @param {{ids: string[]}|null} casa casa.
 * @returns {boolean}
 */
export function esCasa(lugar, casa) {
  if (!lugar || !casa || lugar.ids.length !== casa.ids.length) return false;
  const a = new Set(lugar.ids);
  return casa.ids.every((id) => a.has(id));
}
