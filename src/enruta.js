// Seguimiento en ruta en la pantalla del mapa: estado del viaje, paradas pasadas en la lista
// (con la hora real y la diferencia), desfase y llegada prevista, tarjeta flotante sobre el mapa
// con el aviso del momento (prepárate, timbre, trasbordo, llegada sin señal) y la llegada
// prevista, vibración y sonido de los avisos de bajada con "Avisarme" y pantalla encendida (Wake Lock).
// La lógica está en seguimiento.js (pura). Funciona con el GPS del mapa; sin GPS no hace nada.
// En la app nativa (nativo.js), "Avisarme" enciende además el GPS en segundo plano (servicio en
// primer plano con notificación fija), que sigue con la pantalla bloqueada, y los avisos de
// bajada salen siempre como notificación (con la vibración y el sonido de su canal), esté la app
// delante o detrás: así no dependen de que la WebView sepa si se ve.
// En la app nativa, los avisos se encienden solos cuando el seguimiento ve que se hace la ruta (en
// la parada de subida o ya en la guagua; haciendoRuta), salvo si se han apagado a mano en esta
// ruta. En la web no: con la pantalla bloqueada no hay GPS, y solo dejaría la pantalla encendida.
// Registro del último viaje con avisos (sin coordenadas): registro_viaje.js.
// Las horas de paso son solo para la pantalla: no se guardan fuera del móvil ni sirven para
// medir horarios (eso sale de GPS Logger).

import { el, icono, textoHora } from "./dom.js";
import {
  avanzar, avisoActual, claveRuta, comprobarSilencio, conCaminoPie, cortarEn, desvioAPie, estadoInicial, fechaISO, finDelViaje, guardarSeguimiento,
  haciendoRuta, horasMetas,
  leerSeguimiento, prepararRuta, puntoEnLinea, reanudar, textoMinutos, rutaActiva, segundosDelDia, sumarDias, UMBRALES, vistaSeguimiento,
} from "./seguimiento.js";
import { appVisible, esNativo, notificar, PATRONES, pedirNotificaciones, seguirEnSegundoPlano, vibrar } from "./nativo.js";
import { fuenteSimulada } from "./ubicacion.js";
import { anotarAviso, anotarError, anotarFase, anotarPosicion, guardarRegistro, nuevoRegistro } from "./registro_viaje.js";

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
 * Empieza el seguimiento de una ruta (solo si hoy es el día de salida o el de llegada del viaje, o si
 * se ha pasado de medianoche con la guagua tarde: rutaActiva).
 * @param {object} o
 * @param {object} o.ruta resultado de rutaMapa().
 * @param {string} o.fecha fecha de la consulta (ISO).
 * @param {HTMLElement} o.lista lista del trayecto (se le añade el bloque de estado arriba).
 * @param {HTMLElement} o.tarjetaEn contenedor de la pantalla del mapa (se le añade la tarjeta flotante).
 * @param {HTMLElement} o.botonEn fila de botones del mapa, abajo a la izquierda (se le añade "Avisarme").
 * @param {Object<string, HTMLElement>} o.paradas botón de cada parada, por "tramo:parada"
 *   (tramo = índice en ruta.tramos).
 * @param {Object<number, HTMLElement>} o.cabeceras cabecera de cada tramo en guagua, por índice.
 * @param {function(object|null, Set<string>, object|null): void} o.alProgreso redibuja el mapa con el
 *   corte (lo recorrido), las paradas pasadas y, si se ha recalculado un camino a pie, la ruta con
 *   él (conCaminoPie; null: la original).
 * @param {function({punto: number[], alto: number}): void} [o.alAviso] sale "Prepárate" o "Toca el
 *   timbre": la parada de bajada ([lat, lon]) y hasta dónde llega la tarjeta desde arriba (px), para
 *   que el mapa las encuadre por debajo de ella.
 * @param {function(object): Promise<{puntos: Array<[number, number]>, segundos: number}|null>} [o.caminoPie]
 *   camino a pie desde una posición ({lat, lon, parada: stop_id} o {lat, lon, hasta: [lat, lon]};
 *   mensaje camino_pie del Worker), para recalcularlo al salirse del dibujado (desvioAPie).
 * @param {function(boolean): void} [o.alActivo] el viaje pasa a estar "en curso" (true: se pulsa
 *   "Avisarme") o deja de estarlo (false: se cancela, se llega o acaba el viaje: finDelViaje). Un
 *   viaje en curso sigue aunque se salga de la pantalla de la ruta (ver adjuntar()).
 * @returns {{posicion: function(object): void, pausar: function(): void, parar: function(): void,
 *   adjuntar: function(object): void, activo: function(): boolean, linea: function(): string,
 *   clave: string, fecha: string}|null} null si la ruta no es de hoy (no hay nada que seguir).
 */
export function crearEnRuta({ ruta, fecha, lista: lista0, paradas: paradas0, cabeceras: cabeceras0, alProgreso: alProgreso0,
  tarjetaEn, botonEn, alAviso: alAviso0 = () => {}, alActivo = () => {}, caminoPie = null }) {
  // Pantalla en la que se pinta (cambia con adjuntar() al volver a abrir la ruta)
  let lista = lista0, paradas = paradas0, cabeceras = cabeceras0, alProgreso = alProgreso0, alAviso = alAviso0, enPantalla = true;
  // Último aviso que ya se ha encuadrado en el mapa (uno por aviso, no con cada posición)
  let encuadrado = null;
  const sim = fuenteSimulada();
  // Demostración (demo.js): sin viaje en curso, sin guardar horas de paso, sin GPS en segundo
  // plano y sin notificaciones; los avisos (tarjeta, vibración y sonido) sí, como en un viaje real
  const demo = !!sim?.demo;
  if (demo) { alActivo = () => {}; caminoPie = null; } // sus posiciones van siempre por el camino
  // Simulación (solo desarrollo): el trayecto se traslada a la fecha de la consulta
  sim?.aFecha(fecha);
  const hoy = sim?.fecha ?? fechaISO();
  // Cuenta la fecha real del viaje: una ruta de 23:50 a 00:20 se sigue también pasada la medianoche
  if (!rutaActiva(ruta, fecha, hoy, sim ? null : segundosDelDia(fecha, Date.now()))) return null;
  // hasta: último día en que puede seguir el viaje; lo guardado se conserva hasta entonces
  const clave = claveRuta(ruta), fin = finDelViaje(ruta), hasta = sumarDias(fecha, Math.ceil(fin / 86400) - 1);
  // Ruta que se sigue y dibuja: la original, o con el camino a pie del tramo actual recalculado
  // desde la posición (recalcularPie); geo, su geometría para el seguimiento
  let rutaViva = ruta, geo = prepararRuta(ruta), ultimoPieT = -Infinity, pidiendoPie = false, parado = false;
  // Reloj del seguimiento: la hora de la última posición más lo que ha pasado desde entonces (en
  // la simulación, que va acelerada, multiplicado por su ritmo)
  const ritmo = sim?.velocidad ?? 1;
  let ultimaT = null, ultimaMs = 0;
  let estado = estadoInicial(demo ? null : leerSeguimiento(leerGuardado(), fecha, clave)), guardadoJson = "";
  // Retomar el viaje al abrir la ruta (reanudar): con las posiciones de los primeros reanudar_s
  // (desde la primera buena), mientras el seguimiento no haya empezado solo; null: aún no hay
  const k0 = estado.k, subido0 = estado.subido;
  let reanudarHasta = null;
  let avisos = false, audio = null, bloqueo = null, scrollPropio = 0, aMano = -Infinity;
  // Hora (ms) de la última posición tratada: la misma lectura puede llegar por el GPS del mapa y
  // por el de segundo plano (app nativa); solo cuenta una vez
  let ultimaPosMs = -Infinity;
  // App nativa: GPS en segundo plano (función para apagarlo) y línea de su notificación
  const nativo = esNativo() && !demo;
  let apagarFondo = null, lineaFondo = null, arrancando = false;
  // Avisos apagados a mano en esta ruta: ya no se encienden solos. Registro del viaje (sin la demo)
  let apagadosAMano = false, registro = null;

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
  // Cuadros de horas, a la derecha de los botones: por meta (próximo trasbordo y destino), la
  // llegada prevista ahora (gris) y la fija, la prevista al pasar la primera parada (en color)
  const horas = el("div", { clase: "seg-horas", attrs: { hidden: "" } });
  botonEn.append(horas);
  let horasJson = "";
  /** Pinta los cuadros de horas (solo si cambian). */
  const pintarHoras = () => {
    const metas = horasMetas(geo, estado), j = JSON.stringify(metas);
    if (j === horasJson) return;
    horasJson = j;
    horas.hidden = !metas.length;
    horas.replaceChildren(...metas.map((m) => {
      const prevista = textoHora(m.prevista, false), fija = textoHora(m.fija, false);
      const nombre = m.tipo === "trasbordo" ? "Llegada al trasbordo" : "Llegada al destino";
      return el("div", { clase: "seg-meta", attrs: { "data-tipo": m.tipo, role: "group", "aria-label": `${nombre}: prevista ${prevista}; al empezar el viaje, ${fija}` } }, [
        el("span", { clase: "seg-hora-prevista", texto: prevista }),
        el("span", { clase: "seg-hora-fija", texto: fija }),
      ]);
    }));
  };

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
   * El nuevo se enciende antes de apagar el anterior: el servicio de Android no sale del primer
   * plano, y con el móvil bloqueado podría no volver a entrar. Las posiciones que lleguen por los 2
   * cuentan una vez (tratarPosicion). Si el nuevo falla, sigue el anterior: el GPS no se pierde y
   * solo queda la línea de antes en la notificación (no se reintenta hasta la guagua siguiente).
   */
  const asegurarFondo = async () => {
    if (!nativo || !avisos || arrancando) return;
    const linea = lineaActual();
    if (apagarFondo && linea === lineaFondo) return;
    arrancando = true;
    let fallo = false;
    try {
      const apagarNuevo = await seguirEnSegundoPlano(linea, (p) => recibir(p, "fondo"),
        (texto) => { fallo = true; console.warn("GPS en segundo plano:", texto); });
      // Si mientras arrancaba se ha cancelado, se apaga (el anterior ya lo apagó pararFondo)
      if (!avisos) { apagarNuevo(); return; }
      lineaFondo = linea;
      if (fallo && apagarFondo) { apagarNuevo(); return; }
      const apagarAnterior = apagarFondo;
      apagarFondo = apagarNuevo;
      apagarAnterior?.();
    } catch (e) {
      if (apagarFondo) lineaFondo = linea;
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
  /** Al volver a ver la app, se pinta lo que se ha saltado mientras no se veía. */
  const alVolverAVer = () => { if (sinPintar && appVisible()) pintar(); };
  document.addEventListener("visibilitychange", alVolverAVer);
  document.addEventListener("visibilidad-real", alVolverAVer);

  /**
   * Pone "Avisarme" en marcha o lo quita (y con él, el viaje en curso).
   * @param {boolean} si activar.
   */
  const ponerAvisos = (si) => {
    avisos = si;
    boton.setAttribute("aria-pressed", String(avisos));
    pintarBoton();
  };
  /** Fin del viaje en curso (llegada o finDelViaje): apaga avisos, pantalla y GPS de fondo. */
  const terminar = () => {
    pararFondo();
    if (!avisos) return;
    ponerAvisos(false);
    bloqueo?.release().catch(() => {});
    bloqueo = null;
    alActivo(false);
    if (registro) { registro.fin = Date.now(); guardarRegistro(registro); }
  };

  /**
   * Enciende los avisos (y con ellos el viaje en curso y, en la app nativa, el GPS de fondo).
   * @param {boolean} solo true si se encienden solos (solo en la app nativa): sin la vibración
   *   corta de confirmación ni el sonido de la web, que Chrome solo deja tras un toque.
   */
  const encenderAvisos = (solo) => {
    ponerAvisos(true);
    alActivo(true);
    if (!demo) { registro = nuevoRegistro(lineaActual(), Date.now(), solo); anotarFase(registro, faseRegistro(), Date.now()); guardarRegistro(registro); }
    // Pitido de la web: este toque es el gesto que Chrome exige para sonar. En la app nativa
    // no: suena la notificación, y un AudioContext abierto mantiene el audio de Chromium en
    // marcha todo el viaje (medido: miles de despertares cada 10 s con el móvil bloqueado)
    if (!solo && !nativo) {
      try {
        audio ??= new AudioContext();
        audio.resume();
      } catch {
        audio = null;
      }
    }
    if (!solo) vibrar([0, 50]);
    pedirBloqueo();
    if (nativo) pedirNotificaciones().finally(asegurarFondo);
  };

  boton.addEventListener("click", () => {
    if (!avisos) { encenderAvisos(false); return; }
    apagadosAMano = true;
    ponerAvisos(false);
    alActivo(false);
    bloqueo?.release().catch(() => {});
    bloqueo = null;
    pararFondo();
    if (registro) { registro.fin = Date.now(); guardarRegistro(registro); }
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
    const detras = !appVisible();
    if (registro) { anotarAviso(registro, a.tipo, nativo ? "notificacion" : "vibracion", detras, Date.now()); guardarRegistro(registro); }
    if (nativo) {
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

  // Sin la app a la vista (móvil bloqueado, otra app delante) no se pinta nada: el seguimiento y
  // los avisos siguen (recibir, avisarBajada) y al volver se pinta todo de una vez (alVolverAVer)
  let sinPintar = false;
  /** Pinta el estado en la lista y en el mapa. */
  const pintar = () => {
    if (!appVisible()) { sinPintar = true; return; }
    sinPintar = false;
    const v = vistaSeguimiento(geo, estado), t = ahora();
    pintarHoras();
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
      // Con el trasbordo en peligro, la salida de la guagua que se puede perder (la llegada al
      // destino supone cogerla); en el resto, la llegada prevista con el desfase
      tLlegada.textContent = a.tipo === "trasbordo" && v.sale ? `la ${v.sale.linea} sale ${textoHora(v.sale.hora, false)}`
        : v.fase === "llegado" || v.llegada === null ? ""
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
      : s > 0 ? { k, ...cortarEn(rutaViva.tramos[k].puntos, geo.tramos[k].acum, s) } : { k, i: -1, punto: rutaViva.tramos[k].puntos[0] };
    alProgreso(corte, pasadas, rutaViva === ruta ? null : rutaViva);
  };

  /** Guarda el seguimiento si ha cambiado (localStorage: por ruta y fecha). */
  const guardar = () => {
    if (demo) return;
    // Con el camino a pie recalculado, lo andado es sobre el nuevo, que no se guarda: al reabrir
    // la app se sigue sobre el original desde el principio de ese tramo
    const recalculado = rutaViva.tramos[estado.k] && rutaViva.tramos[estado.k] !== ruta.tramos[estado.k];
    const nuevo = guardarSeguimiento(leerGuardado(), fecha, clave, recalculado ? { ...estado, s: 0 } : estado, sim ? hoy : fechaISO(), hasta);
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
    // El viaje en curso acaba con el día de llegada (o algo después, si se llega de noche: finDelViaje)
    if (!sim && segundosDelDia(fecha, Date.now()) >= fin) terminar();
    if (ultimaT === null) return;
    const nuevo = comprobarSilencio(geo, estado, ultimaT + ((performance.now() - ultimaMs) / 1000) * ritmo);
    if (nuevo === estado) return;
    estado = nuevo;
    if (registro && avisos) { anotarFase(registro, faseRegistro(), Date.now()); guardarRegistro(registro); }
    guardar();
    pintar();
    // Llegada sin señal al destino: también acaba el viaje en curso
    if (vistaSeguimiento(geo, estado).fase === "llegado") terminar();
  }, SILENCIO_MS / ritmo); // en la simulación acelerada, más a menudo (en la app real, ritmo 1)

  /**
   * Fase del seguimiento para el registro del viaje: "andando", "esperando la 12", "en la 12" o
   * "llegada".
   * @returns {string}
   */
  function faseRegistro() {
    if (estado.fin) return "llegada";
    const t = ruta.tramos[estado.k];
    if (!t) return "llegada";
    if (t.tipo !== "guagua") return "andando";
    return `${estado.subido ? "en" : "esperando"} la ${t.linea?.nombre ?? ""}`;
  }

  /**
   * Posición nueva (del GPS del mapa o del de segundo plano). Un error al tratarla queda en el
   * registro del viaje (si no, se perdería en silencio dentro del aviso del GPS) y no la para.
   * @param {{lat: number, lon: number, precision: number, velocidad: number|null, ms: number}} p
   * @param {"mapa"|"fondo"} [fuente] de qué GPS viene (para el registro del viaje).
   */
  function recibir(p, fuente = "mapa") {
    try {
      tratarPosicion(p, fuente);
    } catch (err) {
      console.error(err);
      if (registro) { anotarError(registro, err, Date.now()); guardarRegistro(registro); }
    }
  }

  /**
   * Trata una posición nueva (ver recibir).
   * @param {{lat: number, lon: number, precision: number, velocidad: number|null, ms: number}} p
   * @param {"mapa"|"fondo"} fuente de qué GPS viene.
   */
  function tratarPosicion(p, fuente) {
    const ms = p.ms ?? Date.now();
    if (ms <= ultimaPosMs) return; // ya tratada (llega por las 2 vías) o desordenada
    ultimaPosMs = ms;
    const pos = { lat: p.lat, lon: p.lon, precision: p.precision, velocidad: p.velocidad ?? null, t: segundosDelDia(fecha, ms) };
    if (registro && avisos) {
      anotarPosicion(registro, fuente, !appVisible(), ms, Date.now());
      if (!(pos.precision <= UMBRALES.precision_m)) registro.malas = (registro.malas ?? 0) + 1;
    }
    // Para encender los avisos solos: solo cuenta el paso a "haciendo la ruta" con esta posición
    const antes = haciendoRuta(geo, estado);
    if (reanudarHasta === null && pos.precision <= UMBRALES.precision_m) reanudarHasta = pos.t + UMBRALES.reanudar_s;
    if (reanudarHasta !== null && pos.t <= reanudarHasta && estado.k === k0 && estado.subido === subido0 && !estado.cerca_subida) {
      const re = reanudar(geo, estado, pos);
      if (re !== estado) { estado = re; reanudarHasta = -Infinity; }
    }
    if (pos.precision <= UMBRALES.precision_m) { ultimaT = pos.t; ultimaMs = performance.now(); }
    const r = avanzar(geo, estado, pos);
    estado = r.estado;
    if (nativo && !avisos && !apagadosAMano && !antes && haciendoRuta(geo, estado)) encenderAvisos(true);
    if (registro && avisos) { anotarFase(registro, faseRegistro(), Date.now()); guardarRegistro(registro); }
    for (const a of r.avisos) avisarBajada(a);
    if (avisos && enPantalla && !bloqueo) pedirBloqueo();
    guardar();
    pintar();
    // Al llegar acaba el viaje en curso; si se ha cambiado de guagua, notificación nueva
    if (vistaSeguimiento(geo, estado).fase === "llegado") terminar();
    else if (apagarFondo) asegurarFondo();
    if (caminoPie && !pidiendoPie && desvioAPie(geo, estado, pos, ultimoPieT)) recalcularPie(pos);
  }

  /**
   * Andando, fuera del camino dibujado: pide uno nuevo desde la posición hasta la parada de la
   * guagua siguiente (o el final del tramo) y lo pone en lugar del de ese tramo, para el
   * seguimiento y para el mapa. Sin camino (lejos, a más de corte_m, o sin grafo), sigue el que había.
   * @param {{lat: number, lon: number, t: number}} pos posición que se ha salido.
   */
  async function recalcularPie(pos) {
    const k = estado.k, sig = ruta.tramos[k + 1];
    pidiendoPie = true;
    ultimoPieT = pos.t;
    try {
      const r = await caminoPie(sig ? { lat: pos.lat, lon: pos.lon, parada: sig.paradas[0].id }
        : { lat: pos.lat, lon: pos.lon, hasta: ruta.tramos[k].puntos.at(-1) });
      // Sin camino (lejos o fuera del grafo a pie): no se vuelve a preguntar en un rato; desvioAPie
      // deja pasar desvio_pie_s desde ultimoPieT, así que se adelanta lo que falta
      if (!r || r.puntos.length < 2) { ultimoPieT = pos.t + UMBRALES.sin_camino_pie_s - UMBRALES.desvio_pie_s; return; }
      // Mientras se calculaba puede haberse pasado de tramo, llegado o parado el seguimiento
      if (estado.k !== k || estado.fin || parado) return;
      rutaViva = conCaminoPie(rutaViva, k, r.puntos, r.segundos);
      if (registro && avisos) { registro.pie = (registro.pie ?? 0) + 1; guardarRegistro(registro); }
      geo = prepararRuta(rutaViva);
      estado = { ...estado, s: 0 };
      pintar();
    } catch {
      // Sin respuesta del Worker: sigue el camino que había
    } finally {
      pidiendoPie = false;
    }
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
      v.botonEn.append(boton, horas);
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
      parado = true;
      clearInterval(reloj);
      clearInterval(relojMinutos);
      tarjeta.remove();
      boton.remove();
      document.removeEventListener("visibilitychange", alVolver);
      document.removeEventListener("visibilitychange", alVolverAVer);
      document.removeEventListener("visibilidad-real", alVolverAVer);
      bloqueo?.release().catch(() => {});
      bloqueo = null;
      avisos = false;
      pararFondo();
    },
  };
}
