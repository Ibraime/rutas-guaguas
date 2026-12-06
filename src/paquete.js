// Carga del paquete de datos generado por pipeline/exportar_app.py (red.json + red.bin).
// La Red resultante tiene los mismos campos que la Red de Python (raptor_ref/datos.py).

export const FORMATO = 1;
const TIPOS = { Uint8Array, Uint16Array, Int16Array, Int32Array, Uint32Array, Float64Array };
const DIA_MS = 86400000;

/**
 * Vistas tipadas (sin copiar) sobre un binario, según el directorio de su manifiesto.
 * @param {object} manifiesto {formato, bytes_bin, arrays}.
 * @param {ArrayBuffer} binario contenido descomprimido.
 * @returns {object} nombre -> array tipado.
 */
export function leerArrays(manifiesto, binario) {
  if (manifiesto.formato !== FORMATO) {
    throw new Error(`Formato de paquete ${manifiesto.formato} no soportado (se espera ${FORMATO})`);
  }
  if (binario.byteLength !== manifiesto.bytes_bin) {
    throw new Error("El tamaño del binario no coincide con su manifiesto");
  }
  const a = {};
  for (const d of manifiesto.arrays) {
    const Tipo = TIPOS[d.tipo];
    if (!Tipo) throw new Error(`Tipo de array desconocido: ${d.tipo}`);
    a[d.nombre] = new Tipo(binario, d.desplazamiento, d.longitud);
  }
  return a;
}

/**
 * Crea la Red a partir del manifiesto y del binario ya descomprimido.
 * Los arrays son vistas sobre el mismo ArrayBuffer (sin copiar), salvo las salidas, que
 * se reconstruyen como llegada + diferencia. Comprobar el SHA-256 es cosa de quien
 * descarga el paquete (el Service Worker, paso 6), no de esta función.
 * @param {object} manifiesto contenido de red.json.
 * @param {ArrayBuffer} binario contenido de red.bin.
 * @returns {object} red.
 */
export function crearRed(manifiesto, binario) {
  const a = leerArrays(manifiesto, binario);
  const salidas = new Int32Array(a.llegadas.length);
  for (let i = 0; i < salidas.length; i++) salidas[i] = a.llegadas[i] + a.salida_menos_llegada[i];
  return {
    manifiesto,
    stop_ids: manifiesto.paradas.ids,
    stop_nombres: manifiesto.paradas.nombres,
    stop_normalizados: manifiesto.paradas.normalizados,
    stop_lat: a.stop_lat,
    stop_lon: a.stop_lon,
    linea_ids: manifiesto.lineas.ids,
    linea_nombres: manifiesto.lineas.nombres,
    linea_largos: manifiesto.lineas.largos,
    linea_colores: manifiesto.lineas.colores ?? [],
    linea_colores_texto: manifiesto.lineas.colores_texto ?? [],
    linea_operador: Array.from(a.linea_operador, (i) => manifiesto.operadores[i]),
    ruta_linea: a.ruta_linea,
    ruta_paradas_ini: a.ruta_paradas_ini,
    ruta_n_paradas: a.ruta_n_paradas,
    ruta_paradas: a.ruta_paradas,
    ruta_estimada: a.ruta_estimada,
    ruta_min_cabecera: a.ruta_min_cabecera,
    ruta_margen: a.ruta_margen,
    ruta_margen_llegada: a.ruta_margen_llegada,
    ruta_viajes_ini: a.ruta_viajes_ini,
    ruta_n_viajes: a.ruta_n_viajes,
    viaje_servicio: a.viaje_servicio,
    viaje_destino: Array.from(a.viaje_destino, (i) => manifiesto.destinos[i]),
    viaje_horas_ini: a.viaje_horas_ini,
    llegadas: a.llegadas,
    salidas,
    parada_rutas_ini: a.parada_rutas_ini,
    parada_rutas_n: a.parada_rutas_n,
    parada_rutas_ruta: a.parada_rutas_ruta,
    parada_rutas_pos: a.parada_rutas_pos,
    transb_ini: a.transb_ini,
    transb_n: a.transb_n,
    transb_destino: a.transb_destino,
    transb_seg: a.transb_seg,
    acc_ini: a.acc_ini,
    acc_n: a.acc_n,
    acc_destino: a.acc_destino,
    acc_seg: a.acc_seg,
    acc_real: a.acc_real,
    lugar_vecinos_ini: a.lugar_vecinos_ini,
    lugar_vecinos_n: a.lugar_vecinos_n,
    lugar_vecinos: a.lugar_vecinos,
    servicios_por_dia: a.servicios_por_dia,
    avisos_fecha: a.avisos_fecha,
    n_servicios: manifiesto.calendario.service_ids.length,
  };
}

/**
 * Hora de salida (s) del viaje en la posición `pos` de su ruta.
 * @param {object} red red.
 * @param {number} viaje índice de viaje.
 * @param {number} pos posición en la ruta.
 * @returns {number} segundos.
 */
export function salida(red, viaje, pos) {
  return red.salidas[red.viaje_horas_ini[viaje] + pos];
}

/**
 * Hora de llegada (s) del viaje en la posición `pos` de su ruta.
 * @param {object} red red.
 * @param {number} viaje índice de viaje.
 * @param {number} pos posición en la ruta.
 * @returns {number} segundos.
 */
export function llegada(red, viaje, pos) {
  return red.llegadas[red.viaje_horas_ini[viaje] + pos];
}

/**
 * Margen extra (s) de trasbordo al SUBIR en esa posición (Global con hora estimada).
 * @param {object} red red.
 * @param {number} ruta índice de ruta.
 * @param {number} pos posición en la ruta.
 * @returns {number} segundos.
 */
export function margenSubida(red, ruta, pos) {
  return red.ruta_margen[red.ruta_paradas_ini[ruta] + pos];
}

/**
 * Margen extra (s) para el trasbordo siguiente al BAJARSE en esa posición.
 * @param {object} red red.
 * @param {number} ruta índice de ruta.
 * @param {number} pos posición en la ruta.
 * @returns {number} segundos.
 */
export function margenLlegada(red, ruta, pos) {
  return red.ruta_margen_llegada[red.ruta_paradas_ini[ruta] + pos];
}

/**
 * True si la hora en esa posición de la ruta es estimada (se muestra con ≈).
 * @param {object} red red.
 * @param {number} ruta índice de ruta.
 * @param {number} pos posición en la ruta.
 * @returns {boolean}
 */
export function esEstimada(red, ruta, pos) {
  return red.ruta_estimada[red.ruta_paradas_ini[ruta] + pos] === 1;
}

/**
 * Índice de parada en la posición `pos` de la ruta.
 * @param {object} red red.
 * @param {number} ruta índice de ruta.
 * @param {number} pos posición en la ruta.
 * @returns {number} índice de parada.
 */
export function paradaDeRuta(red, ruta, pos) {
  return red.ruta_paradas[red.ruta_paradas_ini[ruta] + pos];
}

/**
 * Días entre 2 fechas "AAAA-MM-DD" (b - a), sin depender de la zona horaria.
 * @param {string} a fecha inicial.
 * @param {string} b fecha final.
 * @returns {number} días.
 */
export function diasEntre(a, b) {
  return Math.round((Date.UTC(...partes(b)) - Date.UTC(...partes(a))) / DIA_MS);
}

/**
 * [año, mes (0-11), día] de una fecha "AAAA-MM-DD".
 * @param {string} fecha fecha ISO.
 * @returns {number[]} partes para Date.UTC.
 */
function partes(fecha) {
  const [y, m, d] = fecha.split("-").map(Number);
  return [y, m - 1, d];
}

/**
 * Fecha "AAAA-MM-DD" desplazada `dias` días.
 * @param {string} fecha fecha ISO.
 * @param {number} dias días a sumar (puede ser negativo).
 * @returns {string} fecha ISO.
 */
export function sumarDias(fecha, dias) {
  return new Date(Date.UTC(...partes(fecha)) + dias * DIA_MS).toISOString().slice(0, 10);
}

/**
 * Servicios activos de un día de servicio (Uint8Array de 0/1 por servicio).
 * Lanza un error si la fecha está fuera del calendario exportado.
 * @param {object} red red.
 * @param {string} fecha fecha ISO del día de servicio.
 * @returns {Uint8Array} 1 si el servicio circula.
 */
export function serviciosActivos(red, fecha) {
  const c = red.manifiesto.calendario;
  const fila = diasEntre(c.primer_dia, fecha);
  if (fila < 0 || fila >= c.dias) throw new RangeError(`Fecha fuera del calendario de los datos: ${fecha}`);
  const activos = new Uint8Array(red.n_servicios);
  const base = fila * c.bytes_por_dia;
  for (let s = 0; s < red.n_servicios; s++) {
    activos[s] = (red.servicios_por_dia[base + (s >> 3)] >> (s & 7)) & 1;
  }
  return activos;
}

/**
 * Bits de aviso (AVISO_* de exportar_app.py) de una fecha, o null si está fuera del calendario.
 * @param {object} red red.
 * @param {string} fecha fecha ISO.
 * @returns {number|null} bits.
 */
export function avisosFecha(red, fecha) {
  const c = red.manifiesto.calendario;
  const fila = diasEntre(c.primer_dia, fecha);
  return fila < 0 || fila >= c.dias ? null : red.avisos_fecha[fila];
}
