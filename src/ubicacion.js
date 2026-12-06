// Posición del móvil (GPS). Solo se usa dentro de la app: no se guarda, no va en la URL y no se
// envía a ningún sitio. Necesita HTTPS (o 127.0.0.1) y el permiso del usuario.

import { rumboDeAlpha, rumboDelGps } from "./rumbo.js";

const OPCIONES = { enableHighAccuracy: true, timeout: 20000, maximumAge: 5000 };
// Fuente de posiciones en lugar del GPS: solo el modo de simulación de desarrollo
// (app/desarrollo/simulacion.js, que solo sirve `servir_app --desarrollo`)
let simulada = null;

/**
 * Usa otra fuente de posiciones en lugar del GPS (solo desarrollo).
 * @param {{fecha: string, velocidad: number, seguir: function(function(object): void): function(): void}} fuente
 *   fecha: la del trayecto simulado; seguir: como seguirPosicion, sin errores.
 */
export function usarFuenteSimulada(fuente) {
  simulada = fuente;
}

/**
 * Fuente simulada en uso, o null (uso normal).
 * @returns {{fecha: string, velocidad: number}|null}
 */
export function fuenteSimulada() {
  return simulada;
}

/**
 * Texto de un error de geolocalización.
 * @param {{code: number}|null} e error del navegador (null = no disponible).
 * @returns {string}
 */
export function textoError(e) {
  if (e?.code === 1) return "No hay permiso para usar la ubicación: actívalo en los ajustes de la app o del sitio.";
  if (e?.code === 3) return "El GPS no ha dado la posición a tiempo: prueba al aire libre.";
  return "La ubicación no está disponible (activa el GPS; la app tiene que abrirse por HTTPS).";
}

/**
 * Posición simplificada, con 5 decimales (1 m).
 * @param {GeolocationPosition} pos posición del navegador.
 * @returns {{lat: number, lon: number, precision: number, rumbo: number|null, velocidad: number|null, ms: number}}
 *   precision en metros; rumbo del GPS (solo si se va a más de 1 m/s, ver rumbo.js); velocidad
 *   en m/s (si el GPS la da); ms: hora de la posición (para el seguimiento en ruta).
 */
function simple(pos) {
  const c = pos.coords;
  return { lat: Number(c.latitude.toFixed(5)), lon: Number(c.longitude.toFixed(5)), precision: Math.round(c.accuracy),
    rumbo: rumboDelGps(c.heading, c.speed), velocidad: Number.isFinite(c.speed) ? c.speed : null, ms: pos.timestamp ?? Date.now() };
}

/**
 * True si el permiso de ubicación ya está concedido (sin pedirlo). Si el navegador no deja
 * consultarlo, false: entonces solo se enciende al tocar el botón.
 * @returns {Promise<boolean>}
 */
export async function permisoConcedido() {
  if (simulada) return true;
  try {
    const p = await globalThis.navigator?.permissions?.query({ name: "geolocation" });
    return p?.state === "granted";
  } catch {
    return false;
  }
}

/**
 * Sigue hacia dónde apunta la pantalla con el sensor absoluto (deviceorientationabsolute, de
 * Chrome Android), hasta que se llame a la función devuelta. Sin sensor no llama nunca.
 * @param {function(number|null): void} alCambiar recibe el rumbo (null si alpha es null).
 * @returns {function(): void} deja de seguirlo.
 */
export function seguirRumbo(alCambiar) {
  if (typeof globalThis.addEventListener !== "function") return () => {};
  const h = (ev) => alCambiar(rumboDeAlpha(ev.alpha, globalThis.screen?.orientation?.angle ?? 0));
  globalThis.addEventListener("deviceorientationabsolute", h);
  return () => globalThis.removeEventListener("deviceorientationabsolute", h);
}

/**
 * Pide la posición una vez.
 * @returns {Promise<{lat: number, lon: number, precision: number}>}
 */
export function posicionActual() {
  return new Promise((ok, mal) => {
    if (!globalThis.navigator?.geolocation) { mal(new Error(textoError(null))); return; }
    navigator.geolocation.getCurrentPosition((p) => ok(simple(p)), (e) => mal(new Error(textoError(e))), OPCIONES);
  });
}

/**
 * Sigue la posición hasta que se llame a la función devuelta.
 * @param {function(object): void} alCambiar recibe {lat, lon, precision}.
 * @param {function(string): void} alFallar recibe el texto del error.
 * @returns {function(): void} deja de seguirla.
 */
export function seguirPosicion(alCambiar, alFallar) {
  if (simulada) return simulada.seguir(alCambiar);
  if (!globalThis.navigator?.geolocation) { alFallar(textoError(null)); return () => {}; }
  const id = navigator.geolocation.watchPosition((p) => alCambiar(simple(p)), (e) => alFallar(textoError(e)), OPCIONES);
  return () => navigator.geolocation.clearWatch(id);
}
