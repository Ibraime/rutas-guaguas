// Seguimiento en ruta en la pantalla del mapa: estado del viaje, paradas pasadas en la lista
// (con la hora real y la diferencia), desfase y llegada prevista, tarjeta flotante sobre el mapa
// con el aviso del momento (prepárate, timbre, trasbordo, llegada sin señal) y la llegada
// prevista, vibración y sonido de los avisos de bajada con "Avisarme" y pantalla encendida (Wake Lock).
// La lógica está en seguimiento.js (pura). Funciona con el GPS del mapa; sin GPS no hace nada.
// En la app nativa (nativo.js), "Avisarme" enciende además el GPS en segundo plano (servicio en
// primer plano con notificación fija), que sigue con la pantalla bloqueada, y los avisos de
// bajada salen también como notificación si la app no está delante.
// Las horas de paso son solo para la pantalla: no se guardan fuera del móvil ni sirven para
// medir horarios (eso sale de GPS Logger).

import { el, icono, textoHora } from "./dom.js";
import {
  avanzar, avisoActual, claveRuta, comprobarSilencio, cortarEn, estadoInicial, fechasDeRuta, guardarSeguimiento, leerSeguimiento,
  prepararRuta, puntoEnLinea, reanudar, textoMinutos, rutaActiva, segundosDelDia, UMBRALES, vistaSeguimiento,
} from "./seguimiento.js";
import { esNativo, notificar, PATRONES, pedirNotificaciones, seguirEnSegundoPlano, vibrar } from "./nativo.js";
import { fuenteSimulada } from "./ubicacion.js";

const CLAVE = "guaguas.seguimiento.v1";
const MANO_MS = 10000; // tras mover la lista a mano, no se desplaza sola durante este tiempo
const SILENCIO_MS = 5000; // cada cuánto se mira si se ha perdido la señal al final de un tramo
const MINUTOS_MS = 30000; // cada cuánto se actualizan los minutos hasta cada parada (y con cada posición)
const FASES = { a_parada: "Andando hasta la parada", esperando: "Esperando la guagua", en_guagua: "En la guagua",
  a_destino: "Andando al destino", llegado: "Has llegado" };
// Tarjeta del mapa: título y detalle de cada aviso (avisoActual de seguimiento.js)
const TARJETA = {
  preparate: { titulo: "Prepárate", detalle: (n) => `Te bajas en ${n}` },
  timbre: { titulo: "Toca el timbre", detalle: (n) => `La próxima es ${n}` },
  trasbordo: { titulo: "Puedes perder el trasbordo", detalle: () => "" },
  sin_senal: { titulo: "Llegada sin señal", detalle: (n) => n },
};

/**
 * Texto de un aviso de bajada (notificación de la app nativa).
 * @param {{tipo: "preparate"|"timbre", nombre: string}} a aviso de avanzar().
 * @returns {string}
 */
export function textoAviso(a) {
  return `${TARJETA[a.tipo].titulo}: ${TARJETA[a.tipo].detalle(a.nombre).replace(/^./, (c) => c.toLowerCase())}`;
}

/**
 * Fecha local de hoy (ISO).
 * @returns {string}
 */
function hoyISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Lee el seguimiento guardado (null si no hay o no se puede leer).
 * @returns {object|null}
 */
function leerGuardado() {
  try {
    const v = JSON.parse(localStorage.getItem(CLAVE) ?? "null");
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}

/**
 * Minutos con signo: "+2", "−1", "0".
 * @param {number} min minutos.
 * @returns {string}
 */
function conSigno(min) {
  return min > 0 ? `+${min}` : min < 0 ? `−${-min}` : "0";
}

/**
 * Desfase de un tramo en texto ("+2 min", "−2 min", "en hora").
 * @param {number} seg segundos.
 * @returns {string}
 */
export function textoDesfase(seg) {
  const m = Math.round(seg / 60);
  return m === 0 ? "en hora" : `${conSigno(m)} min`;
}

/**
 * Sonido corto (2 pitidos) con WebAudio; sin contexto activo, nada.
 * @param {AudioContext|null} ctx contexto creado al pulsar "Avisarme".
 */
function pitar(ctx) {
  if (!ctx) return;
  const t0 = ctx.currentTime;
  for (const ini of [0, 0.25]) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = 880;
    g.gain.setValueAtTime(0.0001, t0 + ini);
    g.gain.exponentialRampToValueAtTime(0.4, t0 + ini + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + ini + 0.2);
    o.connect(g).connect(ctx.destination);
    o.start(t0 + ini);
    o.stop(t0 + ini + 0.22);
  }
}

/**
 * Empieza el seguimiento de una ruta (solo si hoy es el día de salida o el de llegada del viaje).
 * @param {object} o
 * @param {object} o.ruta resultado de rutaMapa().
 * @param {string} o.fecha fecha de la consulta (ISO).
 * @param {HTMLElement} o.lista lista del trayecto (se le añade el bloque de estado arriba).
 * @param {HTMLElement} o.tarjetaEn contenedor de la pantalla del mapa (se le añade la tarjeta flotante).
 * @param {HTMLElement} o.botonEn fila de botones del mapa, abajo a la izquierda (se le añade "Avisarme").
 * @param {Object<string, HTMLElement>} o.paradas botón de cada parada, por "tramo:parada"
 *   (tramo = índice en ruta.tramos).
 * @param {Object<number, HTMLElement>} o.cabeceras cabecera de cada tramo en guagua, por índice.
 * @param {function(object|null, Set<string>): void} o.alProgreso redibuja el mapa con el corte
 *   (lo recorrido) y las paradas pasadas.
 * @param {function({punto: number[], alto: number}): void} [o.alAviso] sale "Prepárate" o "Toca el
 *   timbre": la parada de bajada ([lat, lon]) y hasta dónde llega la tarjeta desde arriba (px), para
 *   que el mapa las encuadre por debajo de ella.
 * @param {function(boolean): void} [o.alActivo] el viaje pasa a estar "en curso" (true: se pulsa
 *   "Avisarme") o deja de estarlo (false: se cancela, se llega o acaba el día de llegada). Un
 *   viaje en curso sigue aunque se salga de la pantalla de la ruta (ver adjuntar()).
 * @returns {{posicion: function(object): void, pausar: function(): void, parar: function(): void,
 *   adjuntar: function(object): void, activo: function(): boolean, linea: function(): string,
 *   clave: string, fecha: string}|null} null si la ruta no es de hoy (no hay nada que seguir).
 */
export function crearEnRuta({ ruta, fecha, lista: lista0, paradas: paradas0, cabeceras: cabeceras0, alProgreso: alProgreso0,
  tarjetaEn, botonEn, alAviso: alAviso0 = () => {}, alActivo = () => {} }) {
  // Pantalla en la que se pinta (cambia con adjuntar() al volver a abrir la ruta)
  let lista = lista0, paradas = paradas0, cabeceras = cabeceras0, alProgreso = alProgreso0, alAviso = alAviso0, enPantalla = true;
  // Último aviso que ya se ha encuadrado en el mapa (uno por aviso, no con cada posición)
  let encuadrado = null;
  const sim = fuenteSimulada();
  // Demostración (demo.js): sin viaje en curso, sin guardar horas de paso, sin GPS en segundo
  // plano y sin notificaciones; los avisos (tarjeta, vibración y sonido) sí, como en un viaje real
  const demo = !!sim?.demo;
  if (demo) alActivo = () => {};
  // Simulación (solo desarrollo): el trayecto se traslada a la fecha de la consulta
  sim?.aFecha(fecha);
  const hoy = sim?.fecha ?? hoyISO();
  // Cuenta la fecha real del viaje: una ruta de 23:50 a 00:20 se sigue también pasada la medianoche
  if (!rutaActiva(ruta, fecha, hoy)) return null;
  const geo = prepararRuta(ruta), clave = claveRuta(ruta), { llegada: hasta } = fechasDeRuta(ruta, fecha);
  // Reloj del seguimiento: la hora de la última posición más lo que ha pasado desde entonces (en
  // la simulación, que va acelerada, multiplicado por su ritmo)
  const ritmo = sim?.velocidad ?? 1;
  let ultimaT = null, ultimaMs = 0;
  let estado = estadoInicial(demo ? null : leerSeguimiento(leerGuardado(), fecha, clave)), primera = true, guardadoJson = "";
  let avisos = false, audio = null, bloqueo = null, scrollPropio = 0, aMano = -Infinity;
  // Hora (ms) de la última posición tratada: la misma lectura puede llegar por el GPS del mapa y
  // por el de segundo plano (app nativa); solo cuenta una vez
  let ultimaPosMs = -Infinity;
  // App nativa: GPS en segundo plano (función para apagarlo) y línea de su notificación
  const nativo = esNativo() && !demo;
  let apagarFondo = null, lineaFondo = null, arrancando = false;

  // Bloque de estado, arriba de la lista
  const fase = el("p", { clase: "seg-fase" }), llegada = el("p", { clase: "seg-llegada" });
  // "Avisos" con una ✕ (apagados) o una ✓ (activos); aria-pressed dice lo mismo a los lectores de pantalla
  const boton = el("button", { clase: "seg-avisarme", attrs: { type: "button", "aria-pressed": "false" } });
  const pintarBoton = () => boton.replaceChildren(el("span", { texto: "Avisos" }), icono(avisos ? "hecho" : "cerrar"));
  pintarBoton();
  // En la app nativa el GPS sigue con la pantalla bloqueada: la nota solo va en la web
  const nota = nativo ? null : el("p", { clase: "nota seg-nota", texto: "Con la pantalla bloqueada no hay avisos: el navegador no recibe el GPS." });
  const bloque = el("div", { clase: "seguimiento" }, [fase, llegada, nota].filter(Boolean));
  lista.prepend(bloque);
  // Tarjeta flotante sobre el mapa, arriba: se ve aunque la lista se desplace
  // Como mucho 3 líneas: título y llegada en la 1.ª, y el detalle (la parada) en 2 como mucho
  const tTitulo = el("span", { clase: "seg-tarjeta-titulo" }), tLlegada = el("span", { clase: "seg-tarjeta-llegada" });
  const tDetalle = el("p", { clase: "seg-tarjeta-detalle" });
  const tarjeta = el("div", { clase: "seg-tarjeta", attrs: { role: "alert", hidden: "" } },
    [el("p", { clase: "seg-tarjeta-cabecera" }, [tTitulo, tLlegada]), tDetalle]);
  tarjetaEn.append(tarjeta);
  // "Avisarme", flotando sobre el mapa: se ve aunque la lista se desplace
  botonEn.append(boton);

  /**
   * Línea de la guagua actual o de la siguiente (la de la notificación fija).
   * @returns {string}
   */
  const lineaActual = () => {
    const k = vistaSeguimiento(geo, estado).progreso.k;
    const t = ruta.tramos.slice(k).find((x) => x.tipo === "guagua") ?? ruta.tramos.findLast((x) => x.tipo === "guagua");
    return t?.linea.nombre ?? "";
  };
  /** Apaga el GPS en segundo plano (app nativa). */
  const pararFondo = () => {
    const f = apagarFondo;
    apagarFondo = null;
    lineaFondo = null;
    f?.();
  };
  /**
   * Enciende (o, si ha cambiado de guagua, vuelve a encender con la línea nueva) el GPS en
   * segundo plano. Solo en la app nativa, con "Avisarme" y antes de llegar.
   */
  const asegurarFondo = async () => {
    if (!nativo || !avisos || arrancando) return;
    const linea = lineaActual();
    if (apagarFondo && linea === lineaFondo) return;
    arrancando = true;
    try {
      pararFondo();
      apagarFondo = await seguirEnSegundoPlano(linea, (p) => recibir(p), (texto) => console.warn("GPS en segundo plano:", texto));
      lineaFondo = linea;
      // Si mientras arrancaba se ha cancelado, se apaga
      if (!avisos) pararFondo();
    } catch (e) {
      console.warn("GPS en segundo plano no disponible:", e);
    } finally {
      arrancando = false;
    }
  };

  /** Pide (o vuelve a pedir) que la pantalla no se apague. */
  let pidiendo = false;
  const pedirBloqueo = async () => {
    if (pidiendo || bloqueo) return;
    pidiendo = true;
    try {
      bloqueo = await navigator.wakeLock?.request("screen") ?? null;
      // El sistema la suelta al ocultar la app
      bloqueo?.addEventListener("release", () => { bloqueo = null; });
    } catch {
      bloqueo = null;
    } finally {
      pidiendo = false;
    }
  };
  /** Al volver a la app, la pantalla encendida se pierde: se pide otra vez. */
  const alVolver = () => { if (avisos && document.visibilityState === "visible") pedirBloqueo(); };
  document.addEventListener("visibilitychange", alVolver);

  /**
   * Pone "Avisarme" en marcha o lo quita (y con él, el viaje en curso).
   * @param {boolean} si activar.
   */
  const ponerAvisos = (si) => {
    avisos = si;
    boton.setAttribute("aria-pressed", String(avisos));
    pintarBoton();
  };
  /** Fin del viaje en curso (llegada o fin del día de llegada): apaga avisos, pantalla y GPS de fondo. */
  const terminar = () => {
    pararFondo();
    if (!avisos) return;
    ponerAvisos(false);
    bloqueo?.release().catch(() => {});
    bloqueo = null;
    alActivo(false);
  };

  boton.addEventListener("click", () => {
    ponerAvisos(!avisos);
    alActivo(avisos);
    if (avisos) {
      // Este toque es el gesto que Chrome exige para vibrar y sonar
      try {
        audio ??= new AudioContext();
        audio.resume();
      } catch {
        audio = null;
      }
      vibrar([0, 50]);
      pedirBloqueo();
      if (nativo) pedirNotificaciones().finally(asegurarFondo);
    } else {
      bloqueo?.release().catch(() => {});
      bloqueo = null;
      pararFondo();
    }
  });

  /** La lista movida a mano no se desplaza sola durante un rato. */
  const alDesplazar = () => { if (performance.now() > scrollPropio) aMano = performance.now(); };
  lista.addEventListener("scroll", alDesplazar);

  /**
   * Vibración y sonido de un aviso de bajada, con "Avisarme" (el texto va en la tarjeta). En la
   * app nativa sin la app delante, notificación en el canal del aviso, que ya vibra y suena.
   * @param {{tipo: "preparate"|"timbre", nombre: string}} a aviso de avanzar().
   */
  const avisarBajada = (a) => {
    if (!avisos) return;
    if (nativo && document.visibilityState !== "visible") {
      notificar(1, textoAviso(a), a.tipo);
      return;
    }
    vibrar(PATRONES[a.tipo]);
    if (a.tipo === "timbre") pitar(audio);
  };

  /**
   * Hora actual en segundos del día de la consulta: la de la última posición más lo que ha
   * pasado desde entonces (en la simulación, a su ritmo); sin posiciones, la del reloj.
   * @returns {number}
   */
  const ahora = () => (ultimaT !== null ? ultimaT + ((performance.now() - ultimaMs) / 1000) * ritmo : segundosDelDia(fecha, Date.now()));

  /** Pinta el estado en la lista y en el mapa. */
  const pintar = () => {
    const v = vistaSeguimiento(geo, estado), t = ahora();
    fase.textContent = FASES[v.fase];
    llegada.textContent = v.llegada === null ? "" : `Llegada al destino: ${textoHora(v.llegada, false)}`
      + (v.desfase_llegada ? ` (${textoDesfase(v.desfase_llegada)})` : "");
    // Tarjeta: el aviso del momento y la llegada prevista con el desfase
    const a = avisoActual(geo, estado, v);
    tarjeta.hidden = !a;
    if (a) {
      tarjeta.dataset.tipo = a.tipo;
      tTitulo.textContent = TARJETA[a.tipo].titulo;
      tDetalle.textContent = TARJETA[a.tipo].detalle(a.nombre);
      tDetalle.hidden = !tDetalle.textContent;
      tLlegada.textContent = v.fase === "llegado" || v.llegada === null ? ""
        : `llega ${textoHora(v.llegada, false)}` + (v.desfase_llegada ? ` (${textoDesfase(v.desfase_llegada).replace(" min", "")})` : "");
      tLlegada.hidden = !tLlegada.textContent;
    }
    // Al salir un aviso de bajada, el mapa encuadra la posición y la parada por debajo de la tarjeta
    if (a && a.tipo !== encuadrado && (a.tipo === "preparate" || a.tipo === "timbre") && enPantalla) {
      encuadrado = a.tipo;
      const t = ruta.tramos[estado.k], p = t?.tipo === "guagua" ? t.paradas.at(-1) : null;
      if (p) alAviso({ punto: [p.lat, p.lon], alto: tarjeta.offsetTop + tarjeta.offsetHeight });
    } else if (!a) {
      encuadrado = null;
    }
    let siguiente = null;
    for (const [c, b] of Object.entries(paradas)) {
      const p = v.paradas[c];
      if (!p) continue;
      b.classList.toggle("pasada", p.pasada);
      const hora = b.querySelector(".seg-hora") ?? b.appendChild(el("span", { clase: "seg-hora" }));
      hora.textContent = p.sin_senal ? " llegada sin señal"
        : p.pasada ? (p.real === null ? "" : ` ${textoHora(p.real, false)} (${conSigno(p.dif)})`)
        : p.prevista === null ? "" : ` prevista ${textoHora(p.prevista, false)} · ${textoMinutos(p.prevista, t)}`;
      if (!p.pasada && !siguiente && Number(c.split(":")[0]) >= v.k) siguiente = b;
    }
    for (const [k, cab] of Object.entries(cabeceras)) {
      const d = v.desfase[k];
      const s = cab.querySelector(".seg-desfase") ?? cab.appendChild(el("span", { clase: "seg-desfase" }));
      s.textContent = d === undefined ? "" : ` · ${textoDesfase(d)}`;
    }
    // La lista se desplaza sola hasta la parada siguiente, salvo si se ha movido a mano hace poco
    if (siguiente && performance.now() - aMano > MANO_MS) {
      const arriba = siguiente.offsetTop - lista.offsetTop - lista.clientHeight / 3;
      if (Math.abs(lista.scrollTop - arriba) > 4) {
        scrollPropio = performance.now() + 500;
        lista.scrollTop = arriba;
      }
    }
    // Mapa: lo recorrido y las paradas pasadas
    const pasadas = new Set(Object.entries(v.paradas).filter(([, p]) => p.pasada).map(([c]) => c));
    const { k, s } = v.progreso;
    const corte = k >= ruta.tramos.length ? { k, i: 0, punto: [0, 0] }
      : s > 0 ? { k, ...cortarEn(ruta.tramos[k].puntos, geo.tramos[k].acum, s) } : { k, i: -1, punto: ruta.tramos[k].puntos[0] };
    alProgreso(corte, pasadas);
  };

  /** Guarda el seguimiento si ha cambiado (localStorage: por ruta y fecha). */
  const guardar = () => {
    if (demo) return;
    const nuevo = guardarSeguimiento(leerGuardado(), fecha, clave, estado, sim ? hoy : hoyISO(), hasta);
    const json = JSON.stringify(nuevo[fecha][clave]);
    if (json === guardadoJson) return;
    guardadoJson = json;
    try {
      localStorage.setItem(CLAVE, JSON.stringify(nuevo));
    } catch {
      // Sin almacenamiento: el seguimiento vale hasta cerrar la app
    }
  };

  // Minutos hasta cada parada: cada 30 s (con cada posición ya se repinta)
  const relojMinutos = setInterval(pintar, MINUTOS_MS);

  // Pérdida de señal al final de un tramo (p. ej. la estación subterránea de Santa Catalina): sin
  // posiciones nuevas no hay otra forma de enterarse
  const reloj = setInterval(() => {
    // El viaje en curso acaba con el día de llegada
    if (!sim && hoyISO() > hasta) terminar();
    if (ultimaT === null) return;
    const nuevo = comprobarSilencio(geo, estado, ultimaT + ((performance.now() - ultimaMs) / 1000) * ritmo);
    if (nuevo === estado) return;
    estado = nuevo;
    guardar();
    pintar();
    // Llegada sin señal al destino: también acaba el viaje en curso
    if (vistaSeguimiento(geo, estado).fase === "llegado") terminar();
  }, SILENCIO_MS / ritmo); // en la simulación acelerada, más a menudo (en la app real, ritmo 1)

  /**
   * Posición nueva (del GPS del mapa o del de segundo plano).
   * @param {{lat: number, lon: number, precision: number, velocidad: number|null, ms: number}} p
   */
  function recibir(p) {
    const ms = p.ms ?? Date.now();
    if (ms <= ultimaPosMs) return; // ya tratada (llega por las 2 vías) o desordenada
    ultimaPosMs = ms;
    const pos = { lat: p.lat, lon: p.lon, precision: p.precision, velocidad: p.velocidad ?? null, t: segundosDelDia(fecha, ms) };
    if (primera) {
      estado = reanudar(geo, estado, pos);
      primera = false;
    }
    if (pos.precision <= UMBRALES.precision_m) { ultimaT = pos.t; ultimaMs = performance.now(); }
    const r = avanzar(geo, estado, pos);
    estado = r.estado;
    for (const a of r.avisos) avisarBajada(a);
    if (avisos && enPantalla && !bloqueo) pedirBloqueo();
    guardar();
    pintar();
    // Al llegar acaba el viaje en curso; si se ha cambiado de guagua, notificación nueva
    if (vistaSeguimiento(geo, estado).fase === "llegado") terminar();
    else if (apagarFondo) asegurarFondo();
  }

  pintar();
  return {
    /**
     * Posición nueva del GPS del mapa.
     * @param {{lat: number, lon: number, precision: number, velocidad: number|null, ms: number}} p
     */
    posicion(p) {
      recibir(p);
    },
    /** Fuera de la pantalla de la ruta: suelta la pantalla encendida; el viaje y los avisos siguen. */
    pausar() {
      enPantalla = false;
      bloqueo?.release().catch(() => {});
      bloqueo = null;
    },
    /**
     * Vuelve a pintar el seguimiento en una pantalla nueva de la misma ruta (al reabrirla).
     * @param {{lista: HTMLElement, paradas: Object<string, HTMLElement>, cabeceras: Object<number, HTMLElement>,
     *   alProgreso: function(object|null, Set<string>): void, tarjetaEn: HTMLElement, botonEn: HTMLElement}} v
     */
    adjuntar(v) {
      lista.removeEventListener("scroll", alDesplazar);
      ({ lista, paradas, cabeceras, alProgreso } = v);
      alAviso = v.alAviso ?? (() => {});
      encuadrado = null; // al volver a la ruta, se encuadra otra vez el aviso que haya
      lista.prepend(bloque);
      v.tarjetaEn.append(tarjeta);
      v.botonEn.append(boton);
      lista.addEventListener("scroll", alDesplazar);
      enPantalla = true;
      aMano = -Infinity;
      if (avisos) pedirBloqueo();
      pintar();
    },
    /**
     * Dónde pintar la posición en el mapa: pegada a la línea del tramo actual si está cerca
     * (puntoEnLinea) o, si no, la real. Con la misma precisión (el círculo se mantiene).
     * @param {{lat: number, lon: number, precision: number}} p posición del GPS (ya tratada).
     * @returns {object} la misma posición, con lat y lon cambiadas si se pega.
     */
    ajustar(p) {
      const q = puntoEnLinea(geo, estado, p);
      return q ? { ...p, lat: q.lat, lon: q.lon } : p;
    },
    /** @returns {boolean} si el viaje está en curso ("Avisarme" activado). */
    activo: () => avisos,
    linea: () => lineaActual(),
    clave,
    fecha,
    /** Deja de seguir: suelta la pantalla encendida y quita la tarjeta y el botón. */
    parar() {
      clearInterval(reloj);
      clearInterval(relojMinutos);
      tarjeta.remove();
      boton.remove();
      document.removeEventListener("visibilitychange", alVolver);
      bloqueo?.release().catch(() => {});
      bloqueo = null;
      avisos = false;
      pararFondo();
    },
  };
}
