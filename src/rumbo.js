// Rumbo del móvil para el cono de la posición en el mapa (cálculo puro, sin DOM: se prueba en
// Node). Grados desde el norte en el sentido de las agujas del reloj, de 0 a 360.
// - Fuente principal: el evento deviceorientationabsolute (Chrome Android), referido al norte.
//   NO el deviceorientation normal: su alpha es relativo a como estaba el móvil al empezar.
// - Si no hay sensor (o alpha es null): el rumbo del GPS, solo si existe y se va a más de 1 m/s
//   (parado, el GPS da rumbos al azar). Si tampoco hay, sin cono.

export const VELOCIDAD_MIN_MS = 1;
export const CAMBIO_MIN_GRADOS = 2;
export const INTERVALO_MIN_MS = 100;   // como mucho 10 redibujos por segundo
export const SUAVIZADO = 0.3;          // peso de la lectura nueva
export const SENSOR_CADUCA_MS = 2000;  // sin lecturas del sensor en este tiempo, se usa el GPS
export const QUIETO_MS = 500;          // sin lecturas en este tiempo, se dibuja el último rumbo

/**
 * Ángulo entre 0 (incluido) y 360 (excluido).
 * @param {number} g grados.
 * @returns {number}
 */
export function normalizarGrados(g) {
  const r = g % 360;
  return r < 0 ? r + 360 : r;
}

/**
 * Rumbo hacia el que apunta la parte de arriba de la PANTALLA, desde el alpha del sensor.
 * alpha gira en sentido contrario a las agujas (alpha 90 = la parte de arriba del móvil mira al
 * oeste), así que el rumbo del móvil es 360 - alpha. Con la pantalla girada (apaisada), la parte
 * de arriba de lo que se ve es otro borde del móvil: se suma el ángulo de la pantalla.
 * @param {number|null} alpha alpha de deviceorientationabsolute (null = sin dato).
 * @param {number} [anguloPantalla] screen.orientation.angle (0, 90, 180 o 270).
 * @returns {number|null}
 */
export function rumboDeAlpha(alpha, anguloPantalla = 0) {
  if (alpha === null || alpha === undefined || !Number.isFinite(alpha)) return null;
  return normalizarGrados(360 - alpha + (Number.isFinite(anguloPantalla) ? anguloPantalla : 0));
}

/**
 * Rumbo del GPS si sirve: solo con rumbo y yendo a más de VELOCIDAD_MIN_MS.
 * @param {number|null} heading coords.heading (grados; null o NaN si no hay).
 * @param {number|null} velocidad coords.speed (m/s; null si no hay).
 * @returns {number|null}
 */
export function rumboDelGps(heading, velocidad) {
  if (heading === null || heading === undefined || !Number.isFinite(heading)) return null;
  if (velocidad === null || velocidad === undefined || !(velocidad > VELOCIDAD_MIN_MS)) return null;
  return normalizarGrados(heading);
}

/**
 * Diferencia más corta de a hasta b (de -180 a 180): de 359 a 1 son +2, no -358.
 * @param {number} a grados.
 * @param {number} b grados.
 * @returns {number}
 */
export function diferencia(a, b) {
  const d = normalizarGrados(b - a);
  return d > 180 ? d - 360 : d;
}

/**
 * Suaviza el rumbo (media exponencial por el camino más corto: cruza bien de 359 a 0).
 * @param {number|null} anterior rumbo suavizado anterior (null = primera lectura).
 * @param {number} nuevo lectura nueva.
 * @param {number} [peso] peso de la lectura nueva (0-1).
 * @returns {number}
 */
export function suavizar(anterior, nuevo, peso = SUAVIZADO) {
  if (anterior === null || anterior === undefined) return normalizarGrados(nuevo);
  return normalizarGrados(anterior + peso * diferencia(anterior, nuevo));
}

/**
 * True si hay que redibujar el cono: ha cambiado al menos CAMBIO_MIN_GRADOS y han pasado al
 * menos INTERVALO_MIN_MS desde el último dibujo. Aparecer o desaparecer se dibuja siempre.
 * @param {number|null} dibujado rumbo dibujado (null = sin cono).
 * @param {number|null} actual rumbo actual (null = sin cono).
 * @param {number} ms milisegundos desde el último dibujo.
 * @returns {boolean}
 */
export function hayQueRedibujar(dibujado, actual, ms) {
  if ((dibujado === null) !== (actual === null)) return true;
  if (actual === null) return false;
  return ms >= INTERVALO_MIN_MS && Math.abs(diferencia(dibujado, actual)) >= CAMBIO_MIN_GRADOS;
}

/**
 * Cierre del rumbo: si deja de haber lecturas durante QUIETO_MS, llama a `dibujar` con el último
 * rumbo, aunque no llegue al umbral de CAMBIO_MIN_GRADOS (si no, el último giro pequeño no se
 * vería nunca). Cada lectura nueva vuelve a contar desde 0.
 * @param {function(number): void} dibujar recibe el último rumbo.
 * @param {function(Function, number): any} [programar] como setTimeout (los tests ponen el suyo).
 * @param {function(any): void} [cancelar] como clearTimeout.
 * @returns {{lectura: function(number|null): void, parar: function(): void}}
 */
export function crearCierreRumbo(dibujar, programar = setTimeout, cancelar = clearTimeout) {
  let t = null;
  const parar = () => { if (t !== null) cancelar(t); t = null; };
  return {
    lectura(rumbo) {
      parar();
      if (rumbo !== null) t = programar(() => { t = null; dibujar(rumbo); }, QUIETO_MS);
    },
    parar,
  };
}

/**
 * Rumbo que se muestra: el del sensor si hay una lectura reciente; si no, el del GPS.
 * @param {{rumbo: number|null, ms: number}|null} sensor última lectura del sensor y su hora.
 * @param {number|null} gps rumbo válido del GPS (rumboDelGps) o null.
 * @param {number} ahora hora actual (ms).
 * @returns {number|null}
 */
export function rumboAMostrar(sensor, gps, ahora) {
  if (sensor && sensor.rumbo !== null && ahora - sensor.ms <= SENSOR_CADUCA_MS) return sensor.rumbo;
  return gps;
}
