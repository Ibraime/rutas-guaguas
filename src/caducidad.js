// Aviso para actualizar los datos de la app (puro, sin DOM): por antigüedad (discreto) y por el
// fin del rango de los horarios (fuerte). Los datos se actualizan en el PC con el móvil conectado
// por cable (actualizar_movil.bat). Los días salen de [app] de config.toml (manifiesto).

import { diasEntre } from "./paquete.js";
import { fechaCorta } from "./dom.js";

const POR_DEFECTO = { antiguos_dias: 30, fin_dias: 14 };
// Cómo se actualizan: la app nativa, por cable; la web, al volver a lanzar servir_app en el PC
const DONDE = { nativa: "en el PC con el móvil conectado por cable (actualizar_movil.bat)",
  web: "en el PC (actualizar_movil.bat) y vuelve a lanzar servir_app" };

/**
 * Aviso de los datos cargados para el día `hoy`, o null si no hace falta.
 * @param {{generado: string, rango: {desde: string, hasta: string}, aviso_datos?: object|null}} info
 *   info() del Worker.
 * @param {string} hoy fecha local de hoy (AAAA-MM-DD).
 * @param {boolean} [nativa] true en la app nativa (se actualiza por cable).
 * @returns {{texto: string, fuerte: boolean}|null}
 */
export function avisoDatos(info, hoy, nativa = true) {
  const donde = DONDE[nativa ? "nativa" : "web"];
  const o = { ...POR_DEFECTO, ...(info.aviso_datos ?? {}) };
  const quedan = diasEntre(hoy, info.rango.hasta);
  if (quedan < 0) return { fuerte: true, texto: `Los horarios cargados acabaron el ${fechaCorta(info.rango.hasta)}: actualiza los datos ${donde}.` };
  if (quedan <= o.fin_dias) {
    const cuando = quedan === 0 ? "hoy" : `en ${quedan} día${quedan === 1 ? "" : "s"}`;
    return { fuerte: true, texto: `Los horarios cargados acaban el ${fechaCorta(info.rango.hasta)} (${cuando}): actualiza los datos ${donde}.` };
  }
  // generado es la hora UTC de la exportación: su fecha basta para contar días
  const edad = diasEntre(info.generado.slice(0, 10), hoy);
  if (edad > o.antiguos_dias) return { fuerte: false, texto: `Datos de hace ${edad} días: conviene actualizarlos ${donde}.` };
  return null;
}
