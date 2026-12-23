// Aviso para actualizar los datos de la app (puro, sin DOM): por antigüedad (discreto) y por el
// fin del rango de los horarios (fuerte). Los datos se actualizan en el PC con el móvil conectado
// por cable (actualizar_movil.bat). Los días salen de [app] de config.toml (manifiesto).
// En una web publicada para cualquiera (la demo), quien la abre no puede actualizar nada: solo se
// le dice que los horarios son viejos.

import { diasEntre } from "./paquete.js";
import { fechaCorta } from "./dom.js";

const POR_DEFECTO = { antiguos_dias: 30, fin_dias: 14 };
// Qué hacer: en la app nativa se actualizan por cable; en la web propia, al volver a lanzar
// servir_app en el PC; en una publicada, nada
const DEMO = "Esta demostración no se actualiza sola: mira los horarios oficiales antes de viajar.";
const CONSEJO = {
  nativa: { ya: ": actualiza los datos en el PC con el móvil conectado por cable (actualizar_movil.bat).",
    conviene: "conviene actualizarlos en el PC con el móvil conectado por cable (actualizar_movil.bat)." },
  web: { ya: ": actualiza los datos en el PC (actualizar_movil.bat) y vuelve a lanzar servir_app.",
    conviene: "conviene actualizarlos en el PC (actualizar_movil.bat) y vuelve a lanzar servir_app." },
  publica: { ya: `. ${DEMO}`, conviene: `los horarios pueden haber cambiado. ${DEMO}` },
};

/**
 * Cómo se está usando la app: "nativa", "web" (servida en el propio equipo o en su red de
 * Tailscale) o "publica" (en cualquier otra dirección, como la demo).
 * @param {boolean} nativa true en la app nativa.
 * @param {string} host location.hostname.
 * @returns {"nativa"|"web"|"publica"}
 */
export function formaDeUso(nativa, host) {
  if (nativa) return "nativa";
  return /^(127\.0\.0\.1|localhost|.+\.ts\.net)$/i.test(host) ? "web" : "publica";
}

/**
 * Aviso de los datos cargados para el día `hoy`, o null si no hace falta.
 * @param {{generado: string, rango: {desde: string, hasta: string}, aviso_datos?: object|null}} info
 *   info() del Worker.
 * @param {string} hoy fecha local de hoy (AAAA-MM-DD).
 * @param {"nativa"|"web"|"publica"} [uso] de formaDeUso(): cambia el consejo.
 * @returns {{texto: string, fuerte: boolean}|null}
 */
export function avisoDatos(info, hoy, uso = "nativa") {
  const { ya, conviene } = CONSEJO[uso];
  const o = { ...POR_DEFECTO, ...(info.aviso_datos ?? {}) };
  const quedan = diasEntre(hoy, info.rango.hasta);
  if (quedan < 0) return { fuerte: true, texto: `Los horarios cargados acabaron el ${fechaCorta(info.rango.hasta)}${ya}` };
  if (quedan <= o.fin_dias) {
    const cuando = quedan === 0 ? "hoy" : `en ${quedan} día${quedan === 1 ? "" : "s"}`;
    return { fuerte: true, texto: `Los horarios cargados acaban el ${fechaCorta(info.rango.hasta)} (${cuando})${ya}` };
  }
  // generado es la hora UTC de la exportación: su fecha basta para contar días
  const edad = diasEntre(info.generado.slice(0, 10), hoy);
  if (edad > o.antiguos_dias) return { fuerte: false, texto: `Datos de hace ${edad} días: ${conviene}` };
  return null;
}
