// Sitios favoritos guardados SOLO en el móvil (localStorage), nunca en el código ni en el
// repositorio: paradas (o grupos de paradas) y sitios del mapa o del buscador (con sus
// coordenadas). Uno puede estar marcado como casa. Sin búsquedas guardadas (decisión del
// 03/12/2026: solo sitios).
// - Sustituye a la "casa" de la fase 4 (casa.js): la que haya guardada pasa sola a favorito
//   marcado como casa, sin perder nada.
// - Esquema con número de versión (VERSION) para migrar lo guardado: v1 (03/12/2026) traía
//   también búsquedas; v2 solo lugares.
// - Exportar e importar a un fichero .json: si se borran los datos de Chrome o se reinstala la
//   app, se pierde localStorage. El fichero es un dato NO fiable: se valida todo.
// localStorage puede fallar (incógnito, lleno o bloqueado): todo va en try/catch y la app
// funciona igual sin favoritos. Sin DOM: se prueba en Node.

import { CLAVE as CLAVE_CASA, leerCasa } from "./casa.js";
import { normalizar } from "./geo.js";
import { coincidencia } from "./sitios.js";

// La clave no cambia entre versiones del esquema: la versión va dentro ({version, favoritos})
export const CLAVE = "guaguas.favoritos.v1";
export const VERSION = 2;
export const MAX_FAVORITOS = 500;
export const MAX_FICHERO = 1_000_000;    // caracteres del fichero importado (1 MB)
export const MAX_SUGERENCIAS = 5;
const MAX_NOMBRE = 200, MAX_PARADAS = 100, MAX_ID = 64;
// Claves que, al juntar objetos, podrían cambiar prototipos (contaminación de prototipos)
const CLAVES_PELIGROSAS = new Set(["__proto__", "constructor", "prototype"]);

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
 * True si el valor (o algo dentro de él) tiene una clave propia __proto__, constructor o
 * prototype. JSON.parse crea "__proto__" como clave propia normal: no contamina por sí solo,
 * pero sí si luego se copia con Object.assign o similar; por eso se rechaza.
 * @param {any} v valor ya parseado.
 * @param {number} [nivel] profundidad (corta estructuras absurdamente anidadas).
 * @returns {boolean}
 */
export function tieneClavePeligrosa(v, nivel = 0) {
  if (!v || typeof v !== "object") return false;
  if (nivel > 20) return true;
  return Object.keys(v).some((k) => CLAVES_PELIGROSAS.has(k) || tieneClavePeligrosa(v[k], nivel + 1));
}

/**
 * True si es un nombre válido.
 * @param {any} v valor.
 * @returns {boolean}
 */
const esNombre = (v) => typeof v === "string" && v.trim().length > 0 && v.length <= MAX_NOMBRE;

/**
 * Lugar guardado válido: paradas (ids) o un punto [lat, lon] en rango, con nombre.
 * @param {any} l valor.
 * @returns {boolean}
 */
export function esLugarValido(l) {
  if (!l || typeof l !== "object" || Array.isArray(l) || !esNombre(l.nombre)) return false;
  if (l.punto !== undefined) {
    return Array.isArray(l.punto) && l.punto.length === 2 && l.punto.every((x) => typeof x === "number" && Number.isFinite(x))
      && Math.abs(l.punto[0]) <= 90 && Math.abs(l.punto[1]) <= 180 && l.ids === undefined;
  }
  return Array.isArray(l.ids) && l.ids.length > 0 && l.ids.length <= MAX_PARADAS
    && l.ids.every((id) => typeof id === "string" && id.length > 0 && id.length <= MAX_ID);
}

/**
 * Favorito válido (lo guardado puede estar corrupto, venir de otra versión o de un fichero).
 * Los campos desconocidos no lo invalidan: se ignoran al copiarlo (limpio()).
 * @param {any} f valor.
 * @returns {boolean}
 */
export function esFavoritoValido(f) {
  return !!f && typeof f === "object" && !Array.isArray(f) && f.tipo === "lugar" && esNombre(f.nombre)
    && esLugarValido(f.lugar) && (f.casa === undefined || typeof f.casa === "boolean") && !tieneClavePeligrosa(f);
}

/**
 * Copia limpia de un favorito: objetos nuevos con solo los campos conocidos (nunca índices de
 * paradas, que cambian al reexportar los datos; los stop_id no cambian).
 * @param {object} f favorito válido.
 * @returns {object}
 */
function limpio(f) {
  const l = f.lugar;
  const lugar = l.punto ? { nombre: l.nombre, punto: [l.punto[0], l.punto[1]] } : { nombre: l.nombre, ids: [...l.ids] };
  return { tipo: "lugar", nombre: f.nombre.trim(), lugar, ...(f.casa ? { casa: true } : {}) };
}

/**
 * Lista válida y limpia, con una casa como mucho (la primera) y como mucho MAX_FAVORITOS.
 * @param {any[]} lista favoritos sin validar.
 * @returns {object[]}
 */
function depurar(lista) {
  let hayCasa = false;
  return lista.filter(esFavoritoValido).slice(0, MAX_FAVORITOS).map((f) => {
    const c = limpio(f);
    if (c.casa && hayCasa) delete c.casa;
    hayCasa ||= !!c.casa;
    return c;
  });
}

/**
 * Favoritos de lo guardado en cualquier versión del esquema.
 * - v1: lugares y búsquedas: las búsquedas se descartan (ya no se guardan).
 * - v2: solo lugares.
 * Sin versión se trata como v1 (las versiones anteriores siempre la escribían).
 * @param {any} v contenido guardado ya parseado.
 * @returns {object[]}
 */
export function migrar(v) {
  const lista = Array.isArray(v?.favoritos) ? v.favoritos : [];
  return depurar(lista.filter((f) => f?.tipo === "lugar"));
}

/**
 * Lee los favoritos.
 * - Si no hay ninguno guardado y sí una casa de la fase 4, la convierte en favorito marcado como
 *   casa y la guarda (y entonces borra la antigua). Si no se puede guardar, se sigue leyendo de
 *   donde estaba: no se pierde.
 * - Si lo guardado es de una versión anterior del esquema, lo migra y lo vuelve a guardar.
 * @param {Storage|null} [s] almacenamiento (para tests); por defecto, localStorage.
 * @returns {object[]} favoritos válidos (los corruptos se ignoran).
 */
export function leerFavoritos(s = almacen()) {
  let texto = null;
  try {
    texto = s?.getItem(CLAVE) ?? null;
  } catch {
    return [];
  }
  if (texto === null) {
    const casa = leerCasa(s);
    if (!casa) return [];
    const migrada = [{ tipo: "lugar", nombre: casa.nombre, lugar: { nombre: casa.nombre, ids: casa.ids }, casa: true }];
    if (guardarFavoritos(migrada, s)) {
      try { s.removeItem(CLAVE_CASA); } catch { /* se queda también la antigua: no pasa nada */ }
    }
    return migrada;
  }
  let v;
  try {
    v = JSON.parse(texto);
  } catch {
    return [];
  }
  const lista = migrar(v);
  if ((Number.isInteger(v?.version) ? v.version : 1) < VERSION) guardarFavoritos(lista, s);
  return lista;
}

/**
 * Guarda la lista completa (con la versión del esquema).
 * @param {object[]} favoritos favoritos (se guardan solo los válidos).
 * @param {Storage|null} [s] almacenamiento (para tests).
 * @returns {boolean} true si se ha guardado.
 */
export function guardarFavoritos(favoritos, s = almacen()) {
  try {
    if (!s) return false;
    s.setItem(CLAVE, JSON.stringify({ version: VERSION, favoritos: depurar(favoritos) }));
    return true;
  } catch {
    return false; // p. ej. QuotaExceededError
  }
}

/**
 * Clave para comparar 2 lugares (mismas paradas sin importar el orden, o el mismo punto).
 * @param {object} l lugar.
 * @returns {string}
 */
function claveLugar(l) {
  return l.punto ? `@${l.punto[0].toFixed(5)},${l.punto[1].toFixed(5)}` : [...l.ids].sort().join(",");
}

/**
 * Clave de un favorito para no repetirlo (no cuenta el nombre).
 * @param {object} f favorito.
 * @returns {string}
 */
export function claveFavorito(f) {
  return claveLugar(f.lugar);
}

/**
 * Favorito que coincide con un lugar elegido (o undefined).
 * @param {object[]} favoritos lista.
 * @param {object} lugar lugar con ids o punto.
 * @returns {object|undefined}
 */
export function favoritoDeLugar(favoritos, lugar) {
  if (!lugar || (!lugar.punto && !lugar.ids?.length)) return undefined;
  const k = claveLugar(lugar);
  return favoritos.find((f) => claveFavorito(f) === k);
}

/**
 * Favorito marcado como casa (o undefined).
 * @param {object[]} favoritos lista.
 * @returns {object|undefined}
 */
export function casaDe(favoritos) {
  return favoritos.find((f) => f.casa);
}

/**
 * Lista con un favorito más (al final), si es válido y no estaba ya.
 * @param {object[]} favoritos lista.
 * @param {object} f nuevo.
 * @returns {{lista: object[], ok: boolean, motivo: string}}
 */
export function anadir(favoritos, f) {
  if (!esFavoritoValido(f)) return { lista: favoritos, ok: false, motivo: "no válido" };
  if (favoritos.some((x) => claveFavorito(x) === claveFavorito(f))) return { lista: favoritos, ok: false, motivo: "ya está guardado" };
  if (favoritos.length >= MAX_FAVORITOS) return { lista: favoritos, ok: false, motivo: `como mucho ${MAX_FAVORITOS}` };
  const nuevo = limpio(f);
  delete nuevo.casa; // la casa se marca aparte
  return { lista: [...favoritos, nuevo], ok: true, motivo: "" };
}

/**
 * Marca un favorito como casa (desmarca el anterior) o la quita.
 * @param {object[]} favoritos lista.
 * @param {number} i posición del favorito (-1 = ninguno es casa).
 * @returns {object[]}
 */
export function marcarCasa(favoritos, i) {
  return favoritos.map((f, k) => {
    const c = { ...f };
    delete c.casa;
    if (k === i) c.casa = true;
    return c;
  });
}

/**
 * Mueve un favorito una posición arriba (-1) o abajo (+1).
 * @param {object[]} favoritos lista.
 * @param {number} i posición.
 * @param {number} paso -1 | 1.
 * @returns {object[]}
 */
export function mover(favoritos, i, paso) {
  const j = i + paso;
  if (j < 0 || j >= favoritos.length) return favoritos;
  const l = [...favoritos];
  [l[i], l[j]] = [l[j], l[i]];
  return l;
}

/**
 * Favoritos para sugerir en el buscador, como mucho MAX_SUGERENCIAS y en el orden de la pantalla
 * de favoritos.
 * - Campo vacío: los primeros.
 * - Con texto: solo los que coinciden por su nombre de favorito o por el nombre original de la
 *   parada o sitio (sin mayúsculas ni tildes y por nombre parcial, como los sitios); si no
 *   coincide ninguno, ninguno.
 * La casa cuenta dentro de esos 5; los que se excluyan (p. ej. la casa ya elegida) no.
 * @param {object[]} favoritos lista.
 * @param {string} texto lo escrito.
 * @param {function(object): boolean} [excluir] true para no sugerir un favorito.
 * @returns {object[]}
 */
export function sugerirFavoritos(favoritos, texto, excluir = () => false) {
  const q = normalizar(texto ?? "");
  const vale = (f) => !q || [f.nombre, f.lugar.nombre].some((n) => coincidencia(normalizar(n), q) >= 0);
  return favoritos.filter((f) => !excluir(f) && vale(f)).slice(0, MAX_SUGERENCIAS);
}

/**
 * Texto del fichero de exportación.
 * @param {object[]} favoritos lista.
 * @param {string} fecha fecha ISO de hoy.
 * @returns {string}
 */
export function exportar(favoritos, fecha) {
  return JSON.stringify({ app: "guaguas", tipo: "favoritos", version: VERSION, exportado: fecha, favoritos: depurar(favoritos) }, null, 1);
}

/**
 * Junta los favoritos de un fichero exportado (dato no fiable) con los actuales: añade los que
 * no estén (al final, en su orden) y no toca los que ya hay.
 * - Casa: si este móvil no tiene y el fichero sí, se usa la del fichero; si ya tiene, se queda
 *   la de este móvil.
 * - Se validan esquema y tipos; los campos desconocidos se ignoran; los favoritos con claves
 *   __proto__, constructor o prototype se rechazan; como mucho MAX_FAVORITOS en total.
 * - Las búsquedas de los ficheros de la versión 1 se omiten.
 * @param {object[]} favoritos lista actual.
 * @param {string} texto contenido del fichero.
 * @returns {{lista: object[], anadidos: number, repetidos: number, invalidos: number, omitidos: number, sobran: number}}
 * @throws {Error} si el fichero no es una exportación de favoritos de esta app.
 */
export function importar(favoritos, texto) {
  if (typeof texto !== "string") throw new Error("El fichero no se ha podido leer.");
  if (texto.length > MAX_FICHERO) throw new Error("El fichero es demasiado grande para ser una copia de favoritos (máximo 1 MB).");
  let v;
  try {
    v = JSON.parse(texto);
  } catch {
    throw new Error("El fichero no es un JSON válido.");
  }
  if (!v || typeof v !== "object" || Array.isArray(v) || v.app !== "guaguas" || v.tipo !== "favoritos" || !Array.isArray(v.favoritos)) {
    throw new Error("El fichero no es una copia de favoritos de esta app.");
  }
  if (Object.keys(v).some((k) => CLAVES_PELIGROSAS.has(k))) throw new Error("El fichero no es una copia de favoritos de esta app: trae claves peligrosas.");
  if (!Number.isInteger(v.version) || v.version < 1) throw new Error("El fichero no es una copia de favoritos de esta app.");
  if (v.version > VERSION) throw new Error("El fichero es de una versión más nueva de la app: actualízala antes.");
  let lista = [...favoritos], anadidos = 0, repetidos = 0, invalidos = 0, omitidos = 0, sobran = 0;
  const hayCasa = !!casaDe(lista);
  let casaNueva = -1;
  for (const f of v.favoritos) {
    if (f?.tipo === "busqueda" && !tieneClavePeligrosa(f)) { omitidos++; continue; }
    if (!esFavoritoValido(f)) { invalidos++; continue; }
    const r = anadir(lista, f);
    if (r.ok) {
      lista = r.lista;
      anadidos++;
      if (f.casa && !hayCasa && casaNueva < 0) casaNueva = lista.length - 1;
    } else if (r.motivo === "ya está guardado") {
      repetidos++;
    } else {
      sobran++;
    }
  }
  if (casaNueva >= 0) lista = marcarCasa(lista, casaNueva);
  return { lista, anadidos, repetidos, invalidos, omitidos, sobran };
}
