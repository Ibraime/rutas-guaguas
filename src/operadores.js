// Operadores de los datos: el principal (Guaguas Municipales) y los adicionales, si los hay. Nombre,
// prefijo de sus líneas, color y avisos vienen del manifiesto del paquete ("operadores_info", de
// pipeline/operadores.py): aquí no se nombra ninguno adicional. Con uno solo, nada habla de otros.

const ID_PRINCIPAL = "municipales";

/**
 * Identidad de un operador en un paquete generado antes de que existiera "operadores_info": el
 * nombre sale del id y el prefijo es su inicial.
 * @param {string} id id del operador.
 * @returns {object} como los de "operadores_info".
 */
function porDefecto(id) {
  const principal = id === ID_PRINCIPAL, corto = id.charAt(0).toUpperCase() + id.slice(1), letra = corto.charAt(0);
  return { nombre: principal ? `Guaguas ${corto}` : corto, corto, letra, prefijo: principal ? "" : letra, color: "", color_texto: "",
    principal, textos: {} };
}

/**
 * Operadores de un paquete, el principal primero.
 * @param {object} manifiesto red.json.
 * @returns {Object<string, object>} id -> {id, nombre, corto, letra, prefijo, color, color_texto, principal, textos}.
 */
export function operadoresDe(manifiesto) {
  const info = manifiesto.operadores_info ?? Object.fromEntries([ID_PRINCIPAL, ...(manifiesto.operadores ?? []).filter((id) => id !== ID_PRINCIPAL)]
    .map((id) => [id, porDefecto(id)]));
  const lista = Object.entries(info).map(([id, o]) => [id, { id, ...o, textos: o.textos ?? {} }]);
  return Object.fromEntries([...lista.filter(([, o]) => o.principal), ...lista.filter(([, o]) => !o.principal)]);
}

/**
 * True si la línea es de un operador adicional.
 * @param {object} red red.
 * @param {number} l índice de línea.
 * @returns {boolean}
 */
export function esAdicional(red, l) {
  return !red.operadores[red.linea_operador[l]].principal;
}

/**
 * Orden de líneas en pantalla: por operador (el principal primero) y por número.
 * @param {object} red red.
 * @returns {function(object, object): number} comparador de lineaVista().
 */
export function comparadorLineas(red) {
  const num = new Intl.Collator("es", { numeric: true }), orden = Object.keys(red.operadores);
  return (a, b) => orden.indexOf(a.operador) - orden.indexOf(b.operador) || num.compare(a.nombre, b.nombre);
}

/**
 * Opciones del filtro de operador. Con un solo operador no hay nada que elegir.
 * @param {object[]} operadores los que tienen líneas en los datos (info() del Worker), el principal primero.
 * @returns {Array<[string, string]>} [valor, texto]; el valor va en los enlaces guardados ("ambos" = todos).
 */
export function opcionesOperador(operadores) {
  if (operadores.length < 2) return [];
  const cortos = operadores.map((o) => o.corto);
  return [["ambos", `${cortos.slice(0, -1).join(", ")} y ${cortos.at(-1)}`], ...operadores.map((o) => [o.id, `Solo ${o.nombre}`])];
}

/**
 * Explicación de las horas con ≈, sin punto final.
 * @param {object[]} operadores operadores de los datos.
 * @returns {string}
 */
export function textoEstimada(operadores) {
  const motivos = operadores.map((o) => o.textos.estimada).filter(Boolean);
  return `≈ hora estimada${motivos.length ? `: ${motivos.join("; ")}` : ""}`;
}

/**
 * De dónde sale el recorrido de las líneas de cada operador (pantalla de fuentes).
 * @param {object[]} operadores operadores de los datos.
 * @returns {string}
 */
export function textoRecorridos(operadores) {
  return operadores.filter((o) => o.principal || o.textos.recorridos)
    .map((o) => `${o.nombre}: ${o.principal ? "los de sus datos oficiales" : o.textos.recorridos}.`).join(" ");
}

/**
 * Ejemplo del campo "¿Por qué no sale la línea…?".
 * @param {object[]} operadores operadores de los datos.
 * @returns {string}
 */
export function textoEjemplo(operadores) {
  return `p. ej. ${["17", ...operadores.map((o) => o.textos.ejemplo).filter(Boolean)].join(" o ")}`;
}

/**
 * Reparte las rutas de una tarjeta de plan B por operador: las que tras la 1.ª guagua solo usan el
 * principal y, aparte, las que usan cada adicional.
 * @param {object[]} operadores operadores de los datos, el principal primero.
 * @param {object[]} opciones rutas ({it: itinerario de vista.js}), en orden.
 * @returns {Array<[string, object[]]>} [nombre corto, sus rutas] de los que tienen alguna.
 */
export function gruposPorOperador(operadores, opciones) {
  const de = (x) => operadores.find((o) => !o.principal && x.it.lineas.slice(1).some((l) => l.operador === o.id)) ?? operadores[0];
  return operadores.map((o) => [o.corto, opciones.filter((x) => de(x) === o)]).filter(([, lista]) => lista.length);
}
