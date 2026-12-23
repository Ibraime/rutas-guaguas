// Selector de hora propio (esfera de 24 h y esfera de minutos), sin librerías. Sustituye al
// nativo de Chrome Android, que corta sus botones cuando el sistema tiene la letra grande.
//
// - Esfera de horas: 12, 1..11 en el anillo exterior y 00, 13..23 en el interior.
// - Esfera de minutos: un toque ajusta de 5 en 5; arrastrando (o con las flechas del
//   teclado) se ajusta al minuto.
// - La esfera es un SVG que se encoge; la fila de botones no (ver .reloj en estilos.css).
// - CSP: sin estilos en línea; la geometría va en atributos SVG y los colores en clases.

import { el } from "./dom.js";

const SVG = "http://www.w3.org/2000/svg";
const CENTRO = 100;             // viewBox 0 0 200 200
const R_EXTERIOR = 82;
const R_INTERIOR = 54;
const R_LIMITE = (R_EXTERIOR + R_INTERIOR) / 2; // más cerca del centro = anillo interior
const R_MUERTO = 12;            // toques casi en el centro: sin dirección clara, se ignoran
const ARRASTRE_MIN = 5;         // unidades del viewBox a partir de las que es un arrastre

const pad = (n) => String(n).padStart(2, "0");

// ------------------------------------------------------------------ geometría (sin DOM)

/**
 * Ángulo en grados desde las 12, en el sentido de las agujas (0-360).
 * @param {number} dx desplazamiento horizontal desde el centro.
 * @param {number} dy desplazamiento vertical desde el centro (hacia abajo positivo).
 * @returns {number}
 */
function angulo(dx, dy) {
  return (Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360;
}

/** Minutos que puede llevar puesta la hora automática antes de ponerla otra vez al volver a la app. */
export const HORA_VIEJA_MIN = 5;

/**
 * True si hay que volver a poner la fecha y la hora de ahora en el buscador: las puso la app (no
 * el usuario, ni la URL) y ya son viejas.
 * @param {number|null} puestaMs cuándo las puso la app (epoch ms), o null si las eligió el usuario.
 * @param {number} ahoraMs ahora.
 * @param {number} [margenMin] minutos que se dan por buenas (0 = ninguno).
 * @returns {boolean}
 */
export function horaVieja(puestaMs, ahoraMs, margenMin = HORA_VIEJA_MIN) {
  // Valor absoluto: si el reloj del móvil va hacia atrás, la hora puesta tampoco vale
  return puestaMs !== null && Math.abs(ahoraMs - puestaMs) >= margenMin * 60000;
}

/**
 * Hora (0-23) del punto tocado, o null si está demasiado cerca del centro.
 * @param {number} dx desplazamiento horizontal desde el centro (unidades del viewBox).
 * @param {number} dy desplazamiento vertical desde el centro.
 * @returns {number|null}
 */
export function horaDesdePunto(dx, dy) {
  const r = Math.hypot(dx, dy);
  if (r < R_MUERTO) return null;
  const i = Math.round(angulo(dx, dy) / 30) % 12;
  if (r < R_LIMITE) return i === 0 ? 0 : i + 12; // interior: 00, 13..23
  return i === 0 ? 12 : i;                       // exterior: 12, 1..11
}

/**
 * Minuto (0-59) del punto tocado, o null si está demasiado cerca del centro.
 * @param {number} dx desplazamiento horizontal desde el centro.
 * @param {number} dy desplazamiento vertical desde el centro.
 * @param {number} paso 5 (toque) o 1 (arrastre).
 * @returns {number|null}
 */
export function minutoDesdePunto(dx, dy, paso) {
  if (Math.hypot(dx, dy) < R_MUERTO) return null;
  const n = 60 / paso;
  return (Math.round(angulo(dx, dy) / (6 * paso)) % n) * paso;
}

/**
 * Posición en el viewBox de una hora de la esfera.
 * @param {number} h hora (0-23).
 * @returns {{x: number, y: number}}
 */
export function posicionHora(h) {
  const r = h === 0 || h > 12 ? R_INTERIOR : R_EXTERIOR;
  return punto((h % 12) * 30, r);
}

/**
 * Posición en el viewBox de un minuto de la esfera.
 * @param {number} m minuto (0-59).
 * @returns {{x: number, y: number}}
 */
export function posicionMinuto(m) {
  return punto(m * 6, R_EXTERIOR);
}

/**
 * Punto del viewBox a un ángulo y un radio.
 * @param {number} grados ángulo desde las 12.
 * @param {number} r radio.
 * @returns {{x: number, y: number}}
 */
function punto(grados, r) {
  const a = grados * Math.PI / 180;
  return { x: CENTRO + r * Math.sin(a), y: CENTRO - r * Math.cos(a) };
}

/**
 * Separa una hora "HH:MM" válida; null si no lo es (p. ej. una URL manipulada).
 * @param {string|null} texto hora.
 * @returns {{h: number, m: number}|null}
 */
export function leerHora(texto) {
  const r = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(texto ?? "");
  return r ? { h: Number(r[1]), m: Number(r[2]) } : null;
}

// ------------------------------------------------------------------ diálogo

/**
 * Elemento SVG con atributos (y texto opcional).
 * @param {string} etiqueta nombre.
 * @param {object} attrs atributos.
 * @param {string} [texto] contenido de texto.
 * @returns {SVGElement}
 */
function svg(etiqueta, attrs, texto) {
  const e = document.createElementNS(SVG, etiqueta);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (texto !== undefined) e.textContent = texto;
  return e;
}

/**
 * Crea el selector de hora y lo añade al documento.
 * @param {function(string): void} alAceptar recibe la hora elegida "HH:MM".
 * @returns {{abrir: function(string): void}}
 */
export function crearReloj(alAceptar) {
  let h = 0, m = 0, fase = "hora";

  const boton = (texto, clase, accion) => {
    const b = el("button", { clase, texto, attrs: { type: "button" } });
    b.addEventListener("click", accion);
    return b;
  };
  const bHora = boton("", "reloj-cifra", () => cambiarFase("hora"));
  const bMin = boton("", "reloj-cifra", () => cambiarFase("minuto"));
  const bAhora = boton("Ahora", "reloj-ahora", () => {
    const d = new Date();
    h = d.getHours();
    m = d.getMinutes();
    pintar();
  });
  const esfera = svg("svg", { viewBox: "0 0 200 200", class: "reloj-esfera", role: "slider", tabindex: "0" });
  const dialogo = el("dialog", { clase: "reloj", attrs: { id: "dlg-reloj", "aria-label": "Hora de salida" } }, [
    el("div", { clase: "reloj-cabecera" }, [bHora, el("span", { clase: "reloj-puntos", texto: ":" }), bMin, bAhora]),
    esfera,
    el("div", { clase: "reloj-botones" }, [
      boton("Cancelar", "reloj-accion", () => dialogo.close()),
      boton("Aceptar", "reloj-accion", aceptar),
    ]),
  ]);
  document.body.append(dialogo);

  /** Cierra y entrega la hora elegida. */
  function aceptar() {
    dialogo.close();
    alAceptar(`${pad(h)}:${pad(m)}`);
  }

  /**
   * Cambia entre la esfera de horas y la de minutos.
   * @param {string} f "hora" | "minuto".
   */
  function cambiarFase(f) {
    fase = f;
    pintar();
  }

  /** Pinta las cifras y la esfera de la fase actual. */
  function pintar() {
    const esHora = fase === "hora";
    bHora.textContent = pad(h);
    bMin.textContent = pad(m);
    bHora.setAttribute("aria-pressed", String(esHora));
    bMin.setAttribute("aria-pressed", String(!esHora));
    esfera.setAttribute("aria-label", esHora ? "Hora" : "Minutos");
    esfera.setAttribute("aria-valuemin", "0");
    esfera.setAttribute("aria-valuemax", esHora ? "23" : "59");
    esfera.setAttribute("aria-valuenow", String(esHora ? h : m));

    const p = esHora ? posicionHora(h) : posicionMinuto(m);
    const nodos = [
      svg("circle", { cx: CENTRO, cy: CENTRO, r: 98, class: "reloj-fondo" }),
      svg("line", { x1: CENTRO, y1: CENTRO, x2: p.x, y2: p.y, class: "reloj-aguja" }),
      svg("circle", { cx: CENTRO, cy: CENTRO, r: 3, class: "reloj-centro" }),
      svg("circle", { cx: p.x, cy: p.y, r: 14, class: "reloj-centro" }),
    ];
    const valores = esHora ? Array.from({ length: 24 }, (_, i) => i) : Array.from({ length: 12 }, (_, i) => i * 5);
    for (const v of valores) {
      const q = esHora ? posicionHora(v) : posicionMinuto(v);
      const clases = ["reloj-numero"];
      if (v === (esHora ? h : m)) clases.push("activo");
      if (esHora && (v === 0 || v > 12)) clases.push("interior");
      nodos.push(svg("text", { x: q.x, y: q.y, class: clases.join(" ") }, esHora && v > 0 ? String(v) : pad(v)));
    }
    // Minuto que no es múltiplo de 5: punto claro para ver dónde cae la aguja
    if (!esHora && m % 5 !== 0) nodos.push(svg("circle", { cx: p.x, cy: p.y, r: 2.5, class: "reloj-punto" }));
    esfera.replaceChildren(...nodos);
  }

  /**
   * Desplazamiento del toque respecto al centro, en unidades del viewBox.
   * @param {PointerEvent} ev evento.
   * @returns {{dx: number, dy: number}}
   */
  function desplazamiento(ev) {
    const p = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(esfera.getScreenCTM().inverse());
    return { dx: p.x - CENTRO, dy: p.y - CENTRO };
  }

  let inicio = null, arrastrando = false;

  /**
   * Aplica el punto tocado a la hora o al minuto.
   * @param {{dx: number, dy: number}} d desplazamiento.
   * @returns {boolean} true si el punto era válido.
   */
  function aplicar(d) {
    const v = fase === "hora" ? horaDesdePunto(d.dx, d.dy) : minutoDesdePunto(d.dx, d.dy, arrastrando ? 1 : 5);
    if (v === null) return false;
    if (fase === "hora") h = v;
    else m = v;
    pintar();
    return true;
  }

  let valido = false;
  esfera.addEventListener("pointerdown", (ev) => {
    ev.preventDefault();
    esfera.setPointerCapture(ev.pointerId);
    inicio = desplazamiento(ev);
    arrastrando = false;
    valido = aplicar(inicio);
  });
  esfera.addEventListener("pointermove", (ev) => {
    if (!inicio) return;
    const d = desplazamiento(ev);
    // Un dedo nunca está quieto del todo: hasta ARRASTRE_MIN sigue siendo un toque
    if (!arrastrando && Math.hypot(d.dx - inicio.dx, d.dy - inicio.dy) < ARRASTRE_MIN) return;
    arrastrando = true;
    valido = aplicar(d) || valido;
  });
  esfera.addEventListener("pointerup", () => {
    if (inicio && valido && fase === "hora") cambiarFase("minuto"); // como el nativo
    inicio = null;
  });
  esfera.addEventListener("pointercancel", () => { inicio = null; });
  esfera.addEventListener("keydown", (ev) => {
    const paso = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[ev.key];
    if (paso) {
      if (fase === "hora") h = (h + paso + 24) % 24;
      else m = (m + paso + 60) % 60;
      pintar();
    } else if (ev.key === "Enter") {
      if (fase === "hora") cambiarFase("minuto");
      else aceptar();
    } else {
      return;
    }
    ev.preventDefault();
  });

  return {
    /**
     * Abre el selector con una hora inicial.
     * @param {string} hhmm "HH:MM" (si no es válida, 00:00).
     */
    abrir(hhmm) {
      const v = leerHora(hhmm) ?? { h: 0, m: 0 };
      h = v.h;
      m = v.m;
      inicio = null;
      cambiarFase("hora");
      dialogo.showModal();
    },
  };
}
