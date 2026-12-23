// Puente con la app nativa de Android (Capacitor, android_app/). En el navegador no hace nada:
// esNativo() es false y el resto de funciones no se llaman. Sin imports de npm: los plugins los
// inyecta el propio WebView en window.Capacitor.Plugins.
//   BackgroundGeolocation (@capacitor-community/background-geolocation): GPS con la pantalla
//     bloqueada (servicio en primer plano de tipo location, Fused Location de Google).
//   Nativo (android_app/android/.../Nativo.java): ajustes de batería e inicio automático,
//     permiso de notificaciones y avisos de bajada como notificación (un canal por aviso).
//   Haptics (@capacitor/haptics): vibración con la app delante.

/**
 * Vibración de cada aviso, en formato de Android (espera, vibra, pausa, vibra...; ms). Los
 * mismos números en los canales de Nativo.java (un test lo comprueba): si cambian, el canal
 * necesita un id nuevo (Android no deja cambiar la vibración de un canal ya creado).
 */
export const PATRONES = Object.freeze({
  preparate: Object.freeze([0, 500, 250, 500, 250, 500]), // 3 de medio segundo: no se confunde con un mensaje
  timbre: Object.freeze([0, 700, 250, 700, 250, 700, 800, 700, 250, 700, 250, 700]),
});

/**
 * Patrón de Android -> el de navigator.vibrate, que empieza vibrando (sin la espera inicial).
 * @param {number[]} p patrón de PATRONES.
 * @returns {number[]}
 */
export function patronWeb(p) {
  return p[0] === 0 ? p.slice(1) : [0, ...p];
}

/**
 * Patrón de Android -> vibraciones sueltas para Haptics (que solo vibra de un tirón).
 * @param {number[]} p patrón de PATRONES.
 * @returns {Array<{en: number, ms: number}>} cuándo empieza (ms desde ahora) y cuánto dura cada una.
 */
export function pasosVibracion(p) {
  const pasos = [];
  let t = 0;
  p.forEach((ms, i) => {
    if (i % 2 === 1 && ms > 0) pasos.push({ en: t, ms });
    t += ms;
  });
  return pasos;
}

/**
 * True si la página corre dentro de la app nativa.
 * @returns {boolean}
 */
export function esNativo() {
  return globalThis.Capacitor?.isNativePlatform?.() === true;
}

/**
 * Plugin nativo por su nombre (null fuera de la app nativa o si no está).
 * @param {string} nombre nombre del plugin.
 * @returns {object|null}
 */
function plugin(nombre) {
  return esNativo() ? globalThis.Capacitor.Plugins?.[nombre] ?? null : null;
}

/**
 * Posición del plugin -> la forma de ubicacion.js.
 * @param {{latitude: number, longitude: number, accuracy: number, speed: number|null, bearing: number|null, time: number|null}} l
 * @returns {{lat: number, lon: number, precision: number, velocidad: number|null, rumbo: number|null, ms: number}}
 */
export function posicionNativa(l) {
  return { lat: l.latitude, lon: l.longitude, precision: l.accuracy, velocidad: l.speed ?? null,
    rumbo: l.bearing ?? null, ms: l.time ?? Date.now() };
}

// Visibilidad real de la app (la de Nativo: con la web mantenida viva, document.visibilityState
// siempre dice "visible"); null hasta saberla
let visibleReal = null, oyendoVisibilidad = false;

/**
 * Si la app se ve de verdad: en la app nativa, lo que dice Nativo (WebViewViva); si no, la
 * visibilidad de la página.
 * @returns {boolean}
 */
export function appVisible() {
  return visibleReal ?? (document.visibilityState === "visible");
}

/**
 * GPS en segundo plano encendidos ahora. Al cambiar de guagua hay 2 un momento (enruta.js enciende el
 * nuevo antes de apagar el anterior): la web solo deja de mantenerse viva al apagar el último.
 */
const encendidos = new Set();

/**
 * Enciende el GPS en segundo plano con la notificación fija "Siguiendo tu viaje en la <línea>",
 * y mantiene viva la web mientras tanto (WebViewViva.java): con el móvil bloqueado, Chromium deja
 * de ejecutar el JS de una página oculta a los pocos minutos, y los avisos llegarían al desbloquear.
 * Con la app a la vista basta el permiso "mientras se usa la app".
 * @param {string} linea nombre de la línea, para la notificación.
 * @param {function(object): void} alCambiar recibe cada posición (forma de posicionNativa).
 * @param {function(string): void} alFallar recibe el motivo si no se puede.
 * @returns {Promise<function(): Promise<void>>} función para apagarlo (llamarla otra vez no hace nada).
 */
export async function seguirEnSegundoPlano(linea, alCambiar, alFallar) {
  const bg = plugin("BackgroundGeolocation");
  if (!bg) throw new Error("Sin seguimiento en segundo plano");
  const id = await bg.addWatcher({ backgroundTitle: "Guaguas", backgroundMessage: `Siguiendo tu viaje en la ${linea}`,
    requestPermissions: true, stale: false, distanceFilter: 0 }, (l, e) => {
    if (e) alFallar(e.code === "NOT_AUTHORIZED" ? "Sin permiso de ubicación." : e.message ?? String(e));
    else if (l) alCambiar(posicionNativa(l));
  });
  encendidos.add(id);
  const n = plugin("Nativo");
  if (n?.mantenerViva) {
    if (!oyendoVisibilidad && n.addListener) {
      oyendoVisibilidad = true;
      // Evento "visibilidad-real" en document: app.js apaga el GPS del mapa y la brújula si no se ve
      n.addListener("visibilidad", (r) => { visibleReal = r.visible === true; document.dispatchEvent(new Event("visibilidad-real")); });
      n.visibilidad?.().then((r) => { visibleReal = r.visible === true; }).catch(() => {});
    }
    await n.mantenerViva({ si: true }).catch(() => {});
  }
  return async () => {
    if (!encendidos.delete(id)) return;
    if (!encendidos.size) n?.mantenerViva?.({ si: false }).catch(() => {});
    await bg.removeWatcher({ id }).catch(() => {});
  };
}

/**
 * Vibra con el patrón de un aviso: en la app nativa con Haptics (app delante), en la web con
 * navigator.vibrate. Sin ninguno de los 2, nada.
 * @param {number[]} p patrón de PATRONES (o uno corto, p. ej. [0, 50]).
 */
export function vibrar(p) {
  const h = plugin("Haptics");
  if (h) {
    for (const { en, ms } of pasosVibracion(p)) setTimeout(() => h.vibrate({ duration: ms }).catch(() => {}), en);
  } else {
    navigator.vibrate?.(patronWeb(p));
  }
}

/**
 * Notificación de un aviso de bajada (para cuando la app no está delante), en el canal de su
 * tipo, con su vibración y su sonido.
 * @param {number} id número del aviso (uno nuevo sustituye al anterior del mismo número).
 * @param {string} texto texto del aviso.
 * @param {"preparate"|"timbre"} tipo aviso (elige el canal).
 * @returns {Promise<void>}
 */
export async function notificar(id, texto, tipo) {
  await plugin("Nativo")?.aviso({ id, titulo: "Guaguas", texto, canal: tipo }).catch(() => {});
}

/**
 * Aviso de prueba: la notificación de "Toca el timbre" dentro de unos segundos (la espera va en
 * Java, no en la web), para bloquear el móvil y ver si suena y vibra.
 * @param {number} [segundos] espera (de 1 a 60).
 * @returns {Promise<void>}
 */
export async function avisoDePrueba(segundos = 10) {
  await plugin("Nativo")?.avisoDePrueba({ segundos }).catch(() => {});
}

/**
 * Importancia de un canal de notificaciones en texto (la de NotificationManager de Android).
 * @param {number|undefined} i importancia: 4 o más alta; 3 por defecto; 1-2 baja; 0 apagado; -1 o nada, sin canal.
 * @returns {string}
 */
export function textoCanal(i) {
  if (i === undefined || i === null || i < 0) return "sin crear";
  if (i >= 4) return "bien (suena, vibra y sale encima)";
  if (i === 3) return "suena, pero no sale encima";
  return i === 0 ? "desactivado" : "sin sonido";
}

/**
 * Estado de los ajustes del móvil.
 * @returns {Promise<{bateria: boolean, notificaciones: boolean, xiaomi: boolean, canalPreparate?: number, canalTimbre?: number}|null>}
 */
export async function estadoAjustes() {
  return (await plugin("Nativo")?.estado().catch(() => null)) ?? null;
}

/**
 * Pide el permiso de notificaciones (Android 13 o posterior).
 * @returns {Promise<boolean>} si está concedido.
 */
export async function pedirNotificaciones() {
  return (await plugin("Nativo")?.pedirNotificaciones().catch(() => null))?.concedido === true;
}

/**
 * "Guardar como" de Android para un fichero de texto (la WebView de la app no hace descargas).
 * @param {string} nombre nombre propuesto.
 * @param {string} texto contenido.
 * @returns {Promise<boolean>} true si se ha guardado; false si se ha cancelado.
 * @throws {Error} si no se ha podido escribir.
 */
export async function guardarFichero(nombre, texto) {
  return (await plugin("Nativo").guardarFichero({ nombre, texto, tipo: "application/json" })).guardado === true;
}

/**
 * Selector de documentos de Android: el texto del fichero elegido.
 * @returns {Promise<string|null>} el texto, o null si se ha cancelado.
 * @throws {Error} si no se ha podido leer (o pasa de 1 MB).
 */
export async function abrirFichero() {
  const r = await plugin("Nativo").abrirFichero();
  return r.abierto ? r.texto : null;
}

/** Abre el ajuste de batería de la app ("Sin restricciones" en HyperOS). */
export function abrirBateria() {
  return plugin("Nativo")?.abrirBateria().catch(() => {});
}

/** Abre el ajuste de inicio automático (HyperOS/MIUI) o la ficha de la app. */
export function abrirInicioAutomatico() {
  return plugin("Nativo")?.abrirInicioAutomatico().catch(() => {});
}

/**
 * Acción pendiente de un atajo de Android ("casa" = "Ir a casa"), o null. Se atiende una sola vez:
 * la siguiente llamada devuelve null. Fuera de la app nativa, siempre null.
 * @returns {Promise<string|null>}
 */
export async function accionPendiente() {
  const n = plugin("Nativo");
  if (!n?.accionPendiente) return null;
  return (await n.accionPendiente())?.accion ?? null;
}

/**
 * Llama a `alLlegar` cada vez que se usa un atajo con la app ya abierta (después hay que
 * pedir la acción con accionPendiente). Fuera de la app nativa no hace nada.
 * @param {function(): void} alLlegar aviso.
 */
export function alUsarAtajo(alLlegar) {
  const n = plugin("Nativo");
  if (n?.addListener) n.addListener("accion", () => alLlegar());
}
