// Interfaz de la app: formulario, sugerencias de paradas, resultados, detalle, explicación
// de líneas, avisos de fecha y fuentes. El cálculo va en el Web Worker (cliente.js).
// Todo texto que viene de los datos se pinta con textContent (ver dom.js): nunca HTML.

import { ClienteRouter } from "./cliente.js";
import {
  chipLinea, duracion, el, fechaCorta, fechaLarga, icono, minutosCaminando, nodoHora, textoHora,
} from "./dom.js";
import {
  anadir, casaDe, exportar, favoritoDeLugar, guardarFavoritos, importar, leerFavoritos, marcarCasa, mover, sugerirFavoritos,
} from "./favoritos.js";
import { fondoGuardado, infoFondo, obtenerFondo } from "./fondo.js";
import { agruparRutas } from "./grupos.js";
import { fueraDeGranCanaria, mismoLugar } from "./lugares.js";
import {
  alViaje, arranqueMapa, mostrarMapaLibre, mostrarRuta, mostrarUbicacion, olvidarMapa, pararUbicacion, pausarSeguimiento, viajeEnCurso,
} from "./mapa.js";
import { gruposPorOperador, opcionesOperador, textoEjemplo, textoEstimada, textoRecorridos } from "./operadores.js";
import { crearReloj, horaVieja, leerHora } from "./reloj.js";
import { TIPOS, primeroLosQueEmpiezan } from "./sitios.js";
import { aplicarTema, guardarTema, temaOscuro } from "./tema.js";
import {
  abrirBateria, abrirFichero, abrirInicioAutomatico, accionPendiente, alUsarAtajo, appVisible, avisoDePrueba, esNativo, estadoAjustes,
  guardarFichero, pedirNotificaciones, textoCanal,
} from "./nativo.js";
import { fuenteSimulada, posicionActual, usarFuenteSimulada } from "./ubicacion.js";
import { DEMO, crearFuenteDemo, fechasDemo, posicionesDemo } from "./demo.js";
import { avisoDatos, formaDeUso } from "./caducidad.js";
import { cuentaSalida, segundosDelDia } from "./seguimiento.js";
import { textoArranque } from "./arranque.js";
import { leerRegistro, textoRegistro } from "./registro_viaje.js";

const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, "0");
const cliente = new ClienteRouter(new URL("./worker.js", import.meta.url));

// Bits de aviso por fecha (exportar_app.py) y su peso visual:
// fuerte = banner destacado; medio = recuadro informativo; discreto = etiqueta pequeña.
const AVISOS = [
  { bit: 2, peso: "fuerte" },                                            // festivo deducido
  { bit: 1, peso: "medio" },                                             // festivo
  { bit: 4, peso: "discreto", corto: "Festivos locales sin confirmar" },
  { bit: 8, peso: "discreto", corto: "Vacaciones escolares provisionales" },
];

const estado = { info: null, origen: null, destino: null, plan: null, orden: "llegada", lineas: null, campoLinea: null,
  favoritos: leerFavoritos() };

// ------------------------------------------------------------------ utilidades

/**
 * Muestra un mensaje de estado bajo el formulario.
 * @param {string} texto mensaje ("" para borrarlo).
 * @param {boolean} [error] si es un error.
 */
function mensaje(texto, error = false) {
  $("estado").textContent = texto;
  $("estado").classList.toggle("error", error);
}

/**
 * Fecha local del dispositivo en formato ISO.
 * @param {Date} d fecha.
 * @returns {string}
 */
function fechaLocal(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Pone la hora de salida (el campo es un botón que abre el selector propio).
 * @param {string} hhmm hora "HH:MM".
 */
function ponerHora(hhmm) {
  $("hora").value = hhmm;
  $("hora").textContent = hhmm;
}

/** Cuándo puso la app la fecha y la hora del buscador (epoch ms), o null si las eligió el usuario o venían en la URL. */
let ahoraPuesta = null;

/** Pone la fecha y la hora actuales del móvil. */
function ponerAhora() {
  const d = new Date();
  ahoraPuesta = d.getTime();
  $("fecha").value = fechaLocal(d);
  ponerHora(`${pad(d.getHours())}:${pad(d.getMinutes())}`);
}

/**
 * Pone la hora de ahora si la del buscador la puso la app y ya es vieja (p. ej. la app sigue
 * abierta desde ayer). La fecha y la hora elegidas a mano no se tocan.
 * @param {number} [margenMin] minutos que se dan por buenas; por defecto, HORA_VIEJA_MIN.
 */
function refrescarAhora(margenMin) {
  if (horaVieja(ahoraPuesta, Date.now(), margenMin)) ponerAhora();
}

/**
 * Etiquetas de varias líneas (como máximo `max`, con "+N").
 * @param {object[]} lineas líneas para mostrar.
 * @param {number} max cuántas como máximo.
 * @returns {HTMLElement}
 */
function chipsLineas(lineas, max) {
  const c = el("div", { clase: "chips" });
  for (const l of lineas.slice(0, max)) c.append(chipLinea(l));
  if (lineas.length > max) c.append(el("span", { clase: "chip-mas", texto: `+${lineas.length - max}` }));
  return c;
}

// ------------------------------------------------------------------ origen y destino

/**
 * El otro campo.
 * @param {string} campo "origen" | "destino".
 * @returns {string}
 */
const otroCampo = (campo) => (campo === "origen" ? "destino" : "origen");

/**
 * Texto de aviso si un lugar ya está puesto en el otro campo ("" si no).
 * @param {string} campo campo en el que se quiere poner.
 * @param {{ids: string[]}} lugar lugar.
 * @returns {string}
 */
function yaElegido(campo, lugar) {
  return mismoLugar(estado[otroCampo(campo)], lugar) ? `ya es el ${otroCampo(campo)}` : "";
}

/**
 * Fija el origen o el destino elegido. No deja poner el mismo lugar en los 2 campos.
 * @param {string} campo "origen" | "destino".
 * @param {{paradas: number[], ids: string[], nombre: string, punto?: number[]}} lugar lugar elegido.
 * @returns {boolean} true si se ha fijado.
 */
function elegir(campo, lugar) {
  if (yaElegido(campo, lugar)) {
    mensaje(`«${lugar.nombre}» ${yaElegido(campo, lugar)}: el origen y el destino no pueden ser el mismo lugar.`, true);
    return false;
  }
  if ($("estado").classList.contains("error")) mensaje(""); // p. ej. el aviso de mismo lugar
  estado[campo] = lugar;
  $(campo).value = lugar.nombre;
  $(campo).classList.add("elegido");
  $(`sug-${campo}`).hidden = true;
  actualizarAcciones();
  return true;
}

// ------------------------------------------------------------------ favoritos (solo en el móvil)

/**
 * Lugar de la app (para comparar con mismoLugar) de un lugar guardado.
 * @param {{nombre: string, ids?: string[], punto?: number[]}} l lugar guardado.
 * @returns {object}
 */
function lugarApp(l) {
  return l.punto ? lugarPunto(l.punto[0], l.punto[1], l.nombre) : { paradas: [], ids: l.ids, nombre: l.nombre };
}

/**
 * Actualiza los botones de cada campo: "Casa" (si hay una marcada y no está ya en ningún campo)
 * y la estrella para guardar el lugar elegido (no "Mi ubicación": se vuelve a pedir al GPS).
 */
function actualizarAcciones() {
  const casa = casaDe(estado.favoritos), lc = casa && lugarApp(casa.lugar);
  // Buscador vacío: «Ir a casa» arriba y, de los chips «Casa», solo el de origen (el de destino haría
  // lo mismo que «Ir a casa»). Con algo elegido, «Ir a casa» se va y vuelven los 2 chips
  const vacio = !estado.origen && !estado.destino && !$("origen").value.trim() && !$("destino").value.trim();
  $("btn-ir-casa").hidden = !casa || !vacio;
  for (const campo of ["origen", "destino"]) {
    document.querySelector(`[data-casa="${campo}"]`).hidden = !casa || mismoLugar(estado.origen, lc) || mismoLugar(estado.destino, lc)
      || (vacio && campo === "destino");
    const b = document.querySelector(`[data-guardar="${campo}"]`), l = estado[campo];
    const fav = favoritoDeLugar(estado.favoritos, l);
    b.hidden = !l || !!l.gps;
    // Solo la estrella: vacía (guardar) o llena (ya es un favorito)
    b.replaceChildren(icono(fav ? "estrella" : "estrella_borde"));
    b.setAttribute("aria-label", fav ? `Guardado en favoritos como «${fav.nombre}»` : "Guardar en favoritos");
    b.setAttribute("aria-pressed", String(!!fav));
  }
}

/**
 * Guarda la lista de favoritos (avisa si no se puede) y actualiza los botones.
 * @param {object[]} lista lista completa.
 * @returns {boolean} true si se ha guardado.
 */
function guardarLista(lista) {
  if (!guardarFavoritos(lista)) {
    mensaje("No se pudo guardar en este móvil (almacenamiento bloqueado o lleno).", true);
    return false;
  }
  estado.favoritos = leerFavoritos();
  actualizarAcciones();
  return true;
}

/**
 * Pide un nombre en el diálogo propio.
 * @param {string} titulo título del diálogo.
 * @param {string} inicial nombre propuesto.
 * @param {string} [detalle] texto debajo del campo.
 * @returns {Promise<string|null>} el nombre, o null si se cancela.
 */
function pedirNombre(titulo, inicial, detalle = "") {
  const dlg = $("dlg-nombre"), inp = $("nombre-favorito");
  $("dlg-nombre-titulo").textContent = titulo;
  $("dlg-nombre-detalle").textContent = detalle;
  inp.value = inicial;
  return new Promise((ok) => {
    const fin = (v) => { dlg.removeEventListener("close", cancelar); $("form-nombre").onsubmit = null; $("btn-nombre-cancelar").onclick = null; ok(v); };
    const cancelar = () => fin(null);
    dlg.addEventListener("close", cancelar, { once: true });
    $("btn-nombre-cancelar").onclick = () => dlg.close();
    $("form-nombre").onsubmit = (ev) => {
      ev.preventDefault();
      const v = inp.value.trim();
      if (!v) { inp.focus(); return; }
      dlg.removeEventListener("close", cancelar);
      dlg.close();
      fin(v);
    };
    dlg.showModal();
    inp.select();
  });
}

/**
 * Guarda un lugar en favoritos pidiendo antes el nombre.
 * @param {{nombre: string, ids?: string[], punto?: number[]}} lugar lugar (paradas o punto).
 */
async function guardarLugar(lugar) {
  const ya = favoritoDeLugar(estado.favoritos, lugar);
  if (ya) { mensaje(`Ya está en tus favoritos como «${ya.nombre}». Gestiónalos en «Favoritos», abajo.`); return; }
  const nombre = await pedirNombre("Guardar en favoritos", lugar.nombre, "Solo se guarda en este móvil.");
  if (!nombre) return;
  const guardado = lugar.punto ? { nombre: lugar.nombre, punto: lugar.punto } : { nombre: lugar.nombre, ids: lugar.ids };
  const r = anadir(estado.favoritos, { tipo: "lugar", nombre, lugar: guardado });
  if (!r.ok) { mensaje(`No se ha guardado: ${r.motivo}.`, true); return; }
  if (guardarLista(r.lista)) mensaje(`Guardado en favoritos: ${nombre}. Solo queda guardado en este móvil.`);
}

/**
 * Lugar de la app desde uno guardado: las paradas, por su stop_id (no cambian al reexportar).
 * @param {{nombre: string, ids?: string[], punto?: number[]}} l lugar guardado.
 * @param {string} nombre nombre para mostrar.
 * @returns {Promise<object|null>} null (con el aviso puesto) si sus paradas ya no existen.
 */
async function lugarDeGuardado(l, nombre) {
  if (l.punto) return lugarPunto(l.punto[0], l.punto[1], nombre);
  let r;
  try {
    r = await cliente.llamar("lugar_ids", { ids: l.ids });
  } catch (e) {
    mensaje(`No se pudo usar «${nombre}»: ${e.message}`, true);
    return null;
  }
  if (!r.paradas.length) {
    mensaje(`Las paradas de «${nombre}» ya no existen en los datos: elígelas de nuevo y guárdalas.`, true);
    return null;
  }
  return { ...r, nombre };
}

/**
 * Pone la casa como origen o destino.
 * @param {string} campo "origen" | "destino".
 */
async function usarCasa(campo) {
  const casa = casaDe(estado.favoritos);
  if (!casa) return;
  const l = await lugarDeGuardado(casa.lugar, casa.nombre);
  if (l) elegir(campo, l);
}

/**
 * Pone un favorito en un campo (sus paradas, por stop_id, o su punto).
 * @param {string} campo "origen" | "destino".
 * @param {object} f favorito.
 * @returns {Promise<boolean>} true si se ha puesto.
 */
async function usarFavorito(campo, f) {
  const l = await lugarDeGuardado(f.lugar, f.nombre);
  return !!l && elegir(campo, l);
}

// ------------------------------------------------------------------ puntos (GPS y mapa)

/**
 * Lugar en unas coordenadas. Su "id" solo sirve para comparar lugares.
 * @param {number} lat latitud.
 * @param {number} lon longitud.
 * @param {string} nombre nombre para mostrar.
 * @param {boolean} [gps] si es la posición del móvil.
 * @returns {object}
 */
function lugarPunto(lat, lon, nombre, gps = false) {
  return { punto: [lat, lon], paradas: [], ids: [`@${lat},${lon}`], nombre, gps };
}

/** Aviso cuando la posición no sirve de origen porque el móvil no está en la isla. */
const FUERA = "Tu posición está fuera de Gran Canaria.";

/** Pone la posición del GPS como origen (fuera de la isla no: desde ahí no hay ninguna ruta). */
async function usarUbicacion() {
  const b = $("btn-ubicacion");
  b.disabled = true;
  mensaje("Buscando tu posición…");
  try {
    const p = await posicionActual();
    if (fueraDeGranCanaria(p)) { mensaje(`${FUERA} Elige el origen a mano.`, true); return; }
    const d = new Date();
    if (elegir("origen", lugarPunto(p.lat, p.lon, `Mi ubicación (${pad(d.getHours())}:${pad(d.getMinutes())})`, true))) {
      mensaje(`Posición con un margen de ±${p.precision} m.${p.precision > 200 ? " Es poco precisa: espera unos segundos y repite." : ""}`);
    }
  } catch (e) {
    mensaje(e.message, true);
  } finally {
    b.disabled = false;
  }
}

/**
 * Pone un sitio del mapa como origen o destino, vuelve al formulario y busca si están los 2.
 * @param {string} campo "origen" | "destino".
 * @param {{lat: number, lon: number, nombre: string}} sitio sitio tocado.
 */
async function elegirDelMapa(campo, sitio) {
  await volverAlInicio();
  mostrarVista("inicio", null);
  if (!elegir(campo, lugarPunto(sitio.lat, sitio.lon, sitio.nombre))) return;
  if (estado.origen && estado.destino) await buscar();
  else window.scrollTo(0, 0);
}

/**
 * "Salir desde aquí" / "Ir hasta aquí" de la tarjeta de una parada del mapa: esa parada sola.
 * @param {string} campo "origen" | "destino".
 * @param {{ids: string[], nombre: string}} parada stop_id (uno o varios en el mismo punto) y nombre.
 */
async function elegirParadaDelMapa(campo, parada) {
  const lugar = await lugarDeGuardado({ ids: parada.ids }, parada.nombre);
  if (!lugar) return;
  await volverAlInicio();
  mostrarVista("inicio", null);
  if (!elegir(campo, lugar)) return;
  if (estado.origen && estado.destino) await buscar();
  else window.scrollTo(0, 0);
}

const temporizadores = {};

/**
 * Pide sugerencias al Worker mientras se escribe (con 150 ms de espera).
 * @param {string} campo "origen" | "destino".
 */
function alEscribir(campo) {
  estado[campo] = null;
  $(campo).classList.remove("elegido");
  actualizarAcciones();
  clearTimeout(temporizadores[campo]);
  temporizadores[campo] = setTimeout(() => sugerir(campo), 150);
}

/**
 * Busca paradas y pinta las sugerencias.
 * @param {string} campo "origen" | "destino".
 */
async function sugerir(campo) {
  const texto = $(campo).value;
  const lista = $(`sug-${campo}`);
  // La casa ya puesta en el otro campo no se sugiere (ni como favorito ni como parada)
  const casa = casaDe(estado.favoritos), lc = casa && lugarApp(casa.lugar);
  const favs = sugerirFavoritos(estado.favoritos, texto, (f) => f.casa && yaElegido(campo, lc) !== "");
  if (!estado.info || (texto.trim().length < 2 && (!favs.length || texto.trim()))) { lista.hidden = true; return; }
  const r = texto.trim().length >= 2 ? await cliente.llamar("buscar", { texto }) : { grupos: [], sitios: [] };
  if ($(campo).value !== texto) return; // ha seguido escribiendo
  lista.replaceChildren();
  // Orden: favoritos (como mucho 5), paradas (primero las que empiezan por lo escrito) y sitios
  // por grupos (centros comerciales, hospitales, estaciones, puertos y aeropuerto; playas,
  // museos, mercados y oficinas; clínicas y farmacias; hoteles): sitios.js
  for (const f of favs) lista.append(el("li", {}, [sugerenciaFavorito(campo, f)]));
  const grupos = primeroLosQueEmpiezan(r.grupos.filter((g) => !(mismoLugar(g, lc) && yaElegido(campo, g))), texto);
  if (!grupos.length && !favs.length && !r.sitios.length) {
    lista.append(el("li", { clase: "sug-vacia", texto: r.grupos.length ? "Ninguna otra parada coincide." : "Ninguna parada ni sitio coincide." }));
  }
  for (const g of grupos) {
    const n = g.paradas.length;
    const aviso = yaElegido(campo, g);
    const btn = el("button", { attrs: { type: "button" } }, [
      el("div", { clase: "sug-nombre", texto: g.nombre }),
      el("div", { clase: "sug-detalle", texto: `${n} parada${n === 1 ? "" : "s"}${aviso ? ` · ${aviso}` : ""}` }),
      chipsLineas(g.lineas_vista, 12),
    ]);
    // Con nombres distintos (p. ej. los andenes de una estación) se muestra lo escrito
    const nombre = g.nombres_distintos === 1 ? g.nombre : `${texto.trim()} (${n} paradas)`;
    btn.disabled = aviso !== "";
    btn.addEventListener("click", () => elegir(campo, { paradas: g.paradas, ids: g.ids, nombre }));
    lista.append(el("li", {}, [btn]));
  }
  for (const s of r.sitios) lista.append(el("li", {}, [sugerenciaSitio(campo, s)]));
  lista.hidden = false;
}

/**
 * Sugerencia de un favorito (estrella, nombre y qué es).
 * @param {string} campo "origen" | "destino".
 * @param {object} f favorito.
 * @returns {HTMLElement}
 */
function sugerenciaFavorito(campo, f) {
  const aviso = yaElegido(campo, lugarApp(f.lugar));
  const que = `${f.casa ? "Casa · " : ""}${f.lugar.punto ? "Sitio" : "Parada"}${f.lugar.nombre !== f.nombre ? `: ${f.lugar.nombre}` : ""}`;
  const btn = el("button", { clase: "sug-con-icono", attrs: { type: "button" } }, [
    el("span", { clase: "sug-icono favorito" }, [icono(f.casa ? "casa" : "estrella")]),
    el("span", {}, [el("div", { clase: "sug-nombre", texto: f.nombre }), el("div", { clase: "sug-detalle", texto: aviso ? `${que} · ${aviso}` : que })]),
  ]);
  btn.disabled = aviso !== "";
  btn.addEventListener("click", () => usarFavorito(campo, f));
  return btn;
}

/**
 * Sugerencia de un sitio (icono y tipo, para distinguirlo de las paradas). Al elegirlo funciona
 * como "Salir desde aquí" / "Ir hasta aquí" en el mapa.
 * @param {string} campo "origen" | "destino".
 * @param {{tipo: string, tipo_nombre: string, lat: number, lon: number, nombre: string, como: string}} s sitio.
 * @returns {HTMLElement}
 */
function sugerenciaSitio(campo, s) {
  const lugar = lugarPunto(s.lat, s.lon, s.nombre), aviso = yaElegido(campo, lugar);
  const icon = el("span", { clase: `sug-icono sitio-${s.tipo}` }, [icono(TIPOS[s.tipo]?.icono ?? "mapa")]);
  const detalle = `${s.tipo_nombre}${s.como ? ` · también «${s.como}»` : ""}${aviso ? ` · ${aviso}` : ""}`;
  const btn = el("button", { clase: "sug-con-icono", attrs: { type: "button" } }, [
    icon, el("span", {}, [el("div", { clase: "sug-nombre", texto: s.nombre }), el("div", { clase: "sug-detalle", texto: detalle })]),
  ]);
  btn.disabled = aviso !== "";
  btn.addEventListener("click", () => elegir(campo, lugar));
  return btn;
}

/** Intercambia origen y destino. */
function intercambiar() {
  const [o, d] = [estado.origen, estado.destino];
  const [vo, vd] = [$("origen").value, $("destino").value];
  estado.origen = d; estado.destino = o;
  $("origen").value = vd; $("destino").value = vo;
  $("origen").classList.toggle("elegido", !!d);
  $("destino").classList.toggle("elegido", !!o);
  actualizarAcciones();
}

// ------------------------------------------------------------------ elegir por línea

/**
 * Abre el diálogo de líneas para elegir una parada de una línea.
 * @param {string} campo "origen" | "destino".
 */
async function abrirPorLinea(campo) {
  estado.campoLinea = campo;
  estado.lineas ??= await cliente.llamar("lineas");
  const cuerpo = $("dlg-lineas-cuerpo");
  cuerpo.replaceChildren();
  $("dlg-lineas-titulo").textContent = `Elige una línea (${campo})`;
  $("dlg-lineas-atras").hidden = true;
  for (const op of (estado.info ?? await cliente.llamar("info")).operadores) {
    const c = el("div", { clase: "chips" });
    for (const l of estado.lineas.filter((x) => x.operador === op.id)) c.append(chipLinea(l, () => mostrarRecorridos(l)));
    cuerpo.append(el("h3", { texto: op.nombre }), c);
  }
  if (!$("dlg-lineas").open) $("dlg-lineas").showModal();
}

/**
 * Muestra las paradas de cada recorrido de una línea.
 * @param {object} l línea.
 */
async function mostrarRecorridos(l) {
  const recorridos = await cliente.llamar("recorridos", { linea: l.indice });
  const cuerpo = $("dlg-lineas-cuerpo");
  cuerpo.replaceChildren();
  $("dlg-lineas-titulo").textContent = `Línea ${l.nombre}`;
  $("dlg-lineas-atras").hidden = false;
  cuerpo.append(el("p", { clase: "nota", texto: l.largo }));
  for (const rec of recorridos) {
    const ul = el("ul", { clase: "lista-paradas" });
    for (const p of rec.paradas) {
      const aviso = yaElegido(estado.campoLinea, { ids: [p.id] });
      const b = el("button", { texto: aviso ? `${p.nombre} (${aviso})` : p.nombre, attrs: { type: "button" } });
      b.disabled = aviso !== "";
      b.addEventListener("click", () => {
        elegir(estado.campoLinea, { paradas: [p.indice], ids: [p.id], nombre: p.nombre });
        $("dlg-lineas").close();
      });
      ul.append(el("li", {}, [b]));
    }
    cuerpo.append(el("h3", { texto: `Hacia ${rec.destino} (${rec.paradas.length} paradas)` }), ul);
  }
}

// ------------------------------------------------------------------ búsqueda de rutas

/**
 * Hora "HH:MM" -> segundos.
 * @param {string} hhmm hora.
 * @returns {number}
 */
function segundosDe(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 3600 + m * 60;
}

/**
 * Calcula las rutas con el formulario actual.
 * @param {Event} [ev] envío del formulario.
 * @param {number|null} [abrirRuta] índice de ruta cuyo detalle se abre al terminar.
 */
async function buscar(ev, abrirRuta = null) {
  ev?.preventDefault();
  if (!estado.origen || !estado.destino) {
    mensaje("Elige el origen y el destino de la lista de sugerencias o por línea.", true);
    return;
  }
  if (mismoLugar(estado.origen, estado.destino)) {
    mensaje("El origen y el destino no pueden ser el mismo lugar.", true);
    return;
  }
  const fecha = $("fecha").value, hora = $("hora").value;
  if (!fecha || !hora) { mensaje("Indica la fecha y la hora de salida.", true); return; }
  $("resultados").hidden = false;
  const r = estado.info.rango;
  if (fecha < r.desde || fecha > r.hasta) {
    pintarFueraDeRango(fecha);
    actualizarUrl();
    return;
  }
  mensaje("Calculando rutas…");
  $("btn-buscar").disabled = true;
  try {
    const t0 = performance.now();
    const plan = await cliente.llamar("planificar", {
      origen: { paradas: estado.origen.paradas, punto: estado.origen.punto, nombre: estado.origen.nombre },
      destino: { paradas: estado.destino.paradas, punto: estado.destino.punto, nombre: estado.destino.nombre },
      fecha, hora: segundosDe(hora),
      opciones: { orden: estado.orden, max_trasbordos: Number($("op-trasbordos").value),
        max_tramo_andar_min: Number($("op-andar").value), operador: $("op-operador").value },
    });
    plan.ms_total = performance.now() - t0;
    plan.lugarDestino = estado.destino; // para "Recalcular desde aquí" (el campo puede cambiar después)
    plan.fechaConsulta = fecha; // para la cuenta atrás de "Sal a las" (contarSalidas)
    estado.plan = plan;
    pintarResultados(plan);
    contarSalidas();
    actualizarAcciones();
    mensaje("");
    actualizarUrl();
    if (abrirRuta !== null && plan.itinerarios[abrirRuta]) abrirDetalle(abrirRuta);
  } catch (e) {
    mensaje(`No se pudo calcular: ${e.message}`, true);
  } finally {
    $("btn-buscar").disabled = false;
  }
}

/**
 * Pinta el aviso de fecha fuera del rango de los datos (sin calcular nada).
 * @param {string} fecha fecha pedida.
 */
function pintarFueraDeRango(fecha) {
  const r = estado.info.rango;
  $("avisos").replaceChildren(el("div", { clase: "aviso-fuerte peligro",
    texto: `El ${fechaCorta(fecha)} está fuera de los horarios cargados (del ${fechaCorta(r.desde)} al ` +
      `${fechaCorta(r.hasta)}). No se pueden calcular rutas para esa fecha.` }));
  $("lista-rutas").replaceChildren();
  $("resumen-resultados").textContent = "";
  document.querySelector(".orden").hidden = true; // ordenar no tiene sentido sin rutas
  $("sin-ruta").hidden = true;
  $("nota-estimadas").hidden = true;
  mensaje("");
}

/**
 * Pinta los avisos de la fecha con su peso visual.
 * @param {{bits: number}} av avisos del plan.
 */
function pintarAvisos(av) {
  const cont = $("avisos");
  cont.replaceChildren();
  const discretos = el("div", { clase: "etiquetas-avisos" });
  for (const a of AVISOS) {
    if (!(av.bits & a.bit)) continue;
    const texto = estado.info.avisos_fecha[String(a.bit)];
    if (a.peso === "fuerte") cont.append(el("div", { clase: "aviso-fuerte", texto }));
    else if (a.peso === "medio") cont.append(el("div", { clase: "aviso-medio", texto }));
    else discretos.append(el("details", { clase: "etiqueta-discreta" }, [el("summary", { texto: a.corto }), el("p", { texto })]));
  }
  if (discretos.childElementCount) cont.append(discretos);
}

/**
 * Cuenta atrás de "Sal a las ..." en la lista de resultados ("(en 12 min)"; "(ya pasó)" en color
 * de aviso), solo si la consulta es de hoy. Se llama al pintar la lista y cada 30 s.
 */
function contarSalidas() {
  const fecha = estado.plan?.fechaConsulta;
  const hoy = fecha && fecha === fechaLocal(new Date());
  for (const e of document.querySelectorAll(".ruta-salir[data-hora]")) {
    let cuenta = e.querySelector(".ruta-salir-cuenta");
    if (!hoy) { cuenta?.remove(); continue; }
    const { texto, paso } = cuentaSalida(Number(e.dataset.hora), segundosDelDia(fecha, Date.now()));
    if (!cuenta) { cuenta = el("span", { clase: "ruta-salir-cuenta" }); e.append(cuenta); }
    cuenta.textContent = ` (${texto})`;
    e.classList.toggle("justo", paso);
  }
}

/**
 * Pinta la lista de rutas.
 * @param {object} plan plan del Worker (vista.js).
 */
function pintarResultados(plan) {
  pintarAvisos(plan.avisos);
  document.querySelector(".orden").hidden = plan.itinerarios.length === 0;
  const n = plan.itinerarios.length;
  const agrupadas = agruparRutas(plan.itinerarios);
  const ng = agrupadas.grupos.length;
  const ordenes = { llegada: "por hora de llegada", trasbordos: "por menos trasbordos", andar: "por menos andar" };
  $("resumen-resultados").textContent = n
    ? `${n} ruta${n === 1 ? "" : "s"}${ng < n ? ` en ${ng} grupo${ng === 1 ? "" : "s"}` : ""} · ${fechaLarga(plan.fecha)} · ordenadas ${ordenes[estado.orden]} · ` +
      `calculadas en ${(plan.ms_total / 1000).toFixed(2).replace(".", ",")} s`
    : plan.origen.sin_paradas ? "No hay ninguna parada a menos de 800 m del origen."
      : plan.destino.sin_paradas ? "No hay ninguna parada a menos de 800 m del destino."
        : "No hay ninguna ruta con estos filtros.";
  pintarGrupos($("lista-rutas"), plan.itinerarios, agrupadas);
  $("nota-estimadas").hidden = !plan.itinerarios.some((it) => it.salida_estimada || it.llegada_estimada);

  const sin = plan.lineas_origen_sin_ruta;
  $("sin-ruta").hidden = sin.length === 0;
  const c = $("lineas-sin-ruta");
  c.replaceChildren();
  for (const l of sin) c.append(chipLinea(l, () => explicar(l.nombre)));
  $("resultados").scrollIntoView({ behavior: "smooth", block: "start" });
}

/**
 * Pinta la lista agrupada por la guagua más larga (grupos.js): la cabeza de cada grupo, las
 * rutas fijadas (llega antes, menos trasbordos o menos andar) y "y N formas más de cogerla",
 * que se despliega al tocarlo. Más allá de los grupos visibles, un botón "Ver más".
 * @param {HTMLElement} lista elemento ol.
 * @param {object[]} its itinerarios del plan.
 * @param {object} agrupadas resultado de agruparRutas().
 */
function pintarGrupos(lista, its, agrupadas) {
  lista.replaceChildren();
  const grupo = (g) => {
    const li = el("li", { clase: "grupo-rutas" }, [tarjetaRuta(its[g.cabeza], g.cabeza)]);
    for (const f of g.fijadas) li.append(tarjetaRuta(its[f.indice], f.indice, f.criterios));
    if (g.resto.length && !its[g.cabeza].plan_b) { // las de plan B ya van dentro de su tarjeta
      const n = g.resto.length;
      const ol = el("ol", { clase: "lista-rutas" });
      for (const i of g.resto) ol.append(el("li", {}, [tarjetaRuta(its[i], i)]));
      li.append(el("details", { clase: "mas-formas" }, [el("summary", { texto: `y ${n} forma${n === 1 ? "" : "s"} más de cogerla` }), ol]));
    }
    return li;
  };
  const { grupos, visibles } = agrupadas;
  for (const g of grupos.slice(0, visibles)) lista.append(grupo(g));
  if (grupos.length > visibles) {
    const resto = grupos.slice(visibles), n = resto.length;
    const b = el("button", { clase: "secundario ver-mas", texto: `Ver más (${n} grupo${n === 1 ? "" : "s"} más)`, attrs: { type: "button" } });
    const li = el("li", { clase: "li-ver-mas" }, [b]);
    b.addEventListener("click", () => { li.replaceWith(...resto.map(grupo)); });
    lista.append(li);
  }
}

/**
 * Elemento "andar N min" (icono + minutos).
 * @param {number} seg segundos andando.
 * @param {boolean} aprox si el camino es una línea recta.
 * @returns {HTMLElement}
 */
function chipAndar(seg, aprox) {
  return el("span", { clase: "chip-andar", attrs: { title: "Andar" } }, [icono("andar"), minutosCaminando(seg, aprox)]);
}

/**
 * "También: la 9 a las 11:13 (misma 44)": otras primeras guaguas que llevan a la misma conexión
 * (vista.alternativasDe), o "" si no hay.
 * @param {object} it itinerario (vista.js).
 * @returns {string}
 */
function textoTambien(it) {
  if (!it.tambien?.length) return "";
  const otras = it.tambien.map((a) => `la ${a.linea.nombre} a las ${textoHora(a.hora, a.estimada)}${a.parada ? ` desde ${a.parada}` : ""}`);
  const siguiente = it.tramos.filter((t) => t.tipo === "guagua")[1]?.linea.nombre;
  return `También: ${otras.join(" o ")} (misma ${siguiente})`;
}

/**
 * Tarjeta de una ruta en la lista: la ruta (al tocarla se abre el detalle), las horas de su 1.ª
 * guagua (la anterior, la elegida y las 2 siguientes) y, en las de plan B, sus trasbordos. Al
 * tocar una hora o un trasbordo se pinta otra vez con esa ruta, que es la que abren el detalle y
 * el mapa.
 * @param {object} it itinerario (vista.js).
 * @param {number} i posición en la lista.
 * @param {string[]} [marcas] por qué se muestra suelta ("Menos andar"...), si está fijada.
 * @param {number|null} [hora] hora elegida (s), o null: la de siempre.
 * @param {number|null} [ruta] posición de la ruta elegida entre las de la tarjeta, o null: la que llega antes.
 * @returns {HTMLElement}
 */
function tarjetaRuta(it, i, marcas = [], hora = null, ruta = null) {
  const plan = estado.plan, t = plan.tarjetas.find((x) => x.rutas.includes(i));
  if (!t?.horas.length) return botonRuta(it, i, marcas);
  const h = t.horas.find((x) => (hora === null ? x.tipo === "elegida" : x.hora === hora));
  const o = h.opciones.find((x) => x.ruta === ruta) ?? h.opciones[0];
  plan.itinerarios[o.ruta] = o.it;
  const caja = el("div", { clase: "tarjeta-ruta" });
  /** Pinta la tarjeta con otra hora u otro trasbordo, sin perder el foco del teclado. */
  const cambiar = (clase, nuevaHora, nuevaRuta) => {
    const otra = tarjetaRuta(it, i, marcas, nuevaHora, nuevaRuta);
    caja.replaceWith(otra);
    otra.querySelector(`.${clase} [aria-pressed="true"]`)?.focus({ preventScroll: true });
    contarSalidas();
  };
  const linea = o.it.lineas[0].nombre;
  const horas = el("div", { clase: "ruta-opciones ruta-pasos", attrs: { role: "group", "aria-label": `Horas de la ${linea}` } });
  for (const x of t.horas) {
    const llega = x.opciones.find((y) => y.ruta === o.ruta) ?? x.opciones[0];
    const b = el("button", { clase: `opcion-hora ${x.tipo}`, attrs: { type: "button", "aria-pressed": String(x === h) } }, [
      el("span", { clase: "opcion-valor", texto: textoHora(x.hora, x.estimada) }),
      el("span", { clase: "opcion-nota", texto: x.tipo === "anterior" ? "anterior" : `llega ${textoHora(llega.it.llegada, llega.it.llegada_estimada)}` }),
    ]);
    b.addEventListener("click", () => cambiar("ruta-pasos", x.hora, o.ruta));
    horas.append(b);
  }
  caja.append(botonRuta(o.it, o.ruta, marcas), el("div", { clase: "ruta-titulo-opciones", texto: `Horas de la ${linea}` }), horas);
  if (t.plan_b && h.opciones.length > 1) {
    caja.append(el("div", { clase: "ruta-titulo-opciones", texto: "Trasbordos y hora de llegada" }),
      ...trasbordosTarjeta(t, h.opciones, o, linea, (x) => cambiar("ruta-trasbordos", h.hora, x.ruta)));
  }
  return caja;
}

/**
 * Botones de trasbordo de una tarjeta de plan B. Si hay de varios operadores, van en un grupo
 * por operador, cerrados, que se despliegan al tocarlos, con las líneas de sus 2 mejores a la vista
 * (así la tarjeta no crece); con uno solo, todos a la vista.
 * @param {object} t tarjeta (guarda qué grupos están abiertos, para no perderlo al repintar).
 * @param {object[]} opciones rutas de la hora elegida, de la que llega antes a la última.
 * @param {object} elegida la opción marcada.
 * @param {string} linea nombre de la línea de la tarjeta.
 * @param {function(object): void} elegir se llama con la opción tocada.
 * @returns {HTMLElement[]}
 */
function trasbordosTarjeta(t, opciones, elegida, linea, elegir) {
  /** Los botones de unas opciones. nombre: qué son, para el lector de pantalla. */
  const botones = (lista, nombre) => el("div", { clase: "ruta-opciones ruta-trasbordos", attrs: { role: "group", "aria-label": nombre } },
    lista.map((x) => {
      const b = el("button", { clase: "opcion-trasbordo", attrs: { type: "button", "aria-pressed": String(x === elegida) } }, [
        ...x.it.lineas.slice(1).map((l) => chipLinea(l)),
        el("span", { clase: "opcion-nota", texto: textoHora(x.it.llegada, x.it.llegada_estimada) }),
      ]);
      b.addEventListener("click", () => elegir(x));
      return b;
    }));
  const grupos = gruposPorOperador(estado.info.operadores, opciones);
  if (grupos.length < 2) return [botones(opciones, `Trasbordos de la ${linea}`)];
  t.abiertos ??= {};
  for (const [nombre] of grupos) t.abiertos[nombre] ??= false;
  return grupos.flatMap(([nombre, lista]) => {
    const dentro = botones(lista, `Trasbordos de la ${linea} con ${nombre}`);
    dentro.hidden = !t.abiertos[nombre];
    const b = el("button", { clase: `grupo-trasbordos${lista.includes(elegida) ? " con-elegida" : ""}`,
      attrs: { type: "button", "aria-expanded": String(t.abiertos[nombre]) } }, [
      icono("siguiente"),
      el("span", { clase: "grupo-nombre", texto: `${nombre} (${lista.length})` }),
      // Las líneas de los 2 que llegan antes
      ...lista.slice(0, 2).map((x) => el("span", { clase: "grupo-mejor" }, x.it.lineas.slice(1).map((l) => chipLinea(l)))),
      el("span", { clase: "opcion-nota", texto: textoHora(lista[0].it.llegada, lista[0].it.llegada_estimada) }),
    ]);
    b.addEventListener("click", () => {
      t.abiertos[nombre] = !t.abiertos[nombre];
      dentro.hidden = !t.abiertos[nombre];
      b.setAttribute("aria-expanded", String(t.abiertos[nombre]));
    });
    return [b, dentro];
  });
}

/**
 * Botón con el resumen de una ruta (al tocarlo se abre el detalle).
 * @param {object} it itinerario (vista.js).
 * @param {number} i posición en la lista.
 * @param {string[]} [marcas] por qué se muestra suelta ("Menos andar"...), si está fijada.
 * @returns {HTMLElement}
 */
function botonRuta(it, i, marcas = []) {
  const segmentos = el("div", { clase: "chips" });
  it.tramos.forEach((t, k) => {
    if (k > 0) segmentos.append(el("span", { clase: "separador" }, [icono("siguiente")]));
    segmentos.append(t.tipo === "andar" ? chipAndar(t.segundos, t.aprox) : chipLinea(t.linea));
  });
  const partes = [];
  if (it.solo_andando) {
    partes.push(it.solo_andando_recta ? "Todo el camino andando (estimado en línea recta)" : "Todo el camino andando");
  } else {
    const primera = it.tramos.find((t) => t.tipo === "guagua");
    partes.push(`Sale de ${primera.desde.nombre}`);
    partes.push(it.trasbordos === 0 ? "directa" : `${it.trasbordos} trasbordo${it.trasbordos === 1 ? "" : "s"}`);
    if (it.andando_s > 0) partes.push(`${minutosCaminando(it.andando_s, it.andando_aprox)} andando`);
  }
  const b = el("button", { clase: "ruta", attrs: { type: "button", "aria-label": `Ruta ${i + 1}: ver el detalle` } }, [
    marcas.length ? el("div", { clase: "ruta-marca", texto: marcas.join(" · ") }) : null,
    el("div", { clase: "ruta-fila1" }, [
      el("span", { clase: "ruta-horas" }, [nodoHora(it.salida, it.salida_estimada), " – ", nodoHora(it.llegada, it.llegada_estimada)]),
      el("span", { clase: "ruta-duracion", texto: duracion(it.salida, it.llegada) }),
    ]),
    segmentos,
    el("div", { clase: "ruta-detalle", texto: partes.join(" · ") }),
    it.salir ? el("div", { clase: it.salir.justo ? "ruta-salir justo" : "ruta-salir", texto: it.salir.texto,
      // La cuenta atrás la pone contarSalidas() (solo si la consulta es de hoy)
      attrs: it.salir.justo ? {} : { "data-hora": String(it.salir.hora) } }) : null,
    it.ultimas?.length ? el("div", { clase: "ruta-ultima",
      texto: `Última ${it.ultimas.map((l) => l.nombre).join(" y la ")} del día desde su parada: si la pierdes, no hay otra` }) : null,
    textoTambien(it) ? el("div", { clase: "ruta-tambien", texto: textoTambien(it) }) : null,
  ]);
  if (it.salir?.justo) b.classList.add("ruta-justa");
  b.addEventListener("click", () => abrirDetalle(i));
  return b;
}

// ------------------------------------------------------------------ detalle

/**
 * Abre el detalle paso a paso de una ruta.
 * @param {number} i posición de la ruta en la lista.
 * @param {boolean} [historial] si se añade una entrada al historial (botón atrás de Android).
 */
function abrirDetalle(i, historial = true) {
  const it = estado.plan?.itinerarios[i];
  if (!it) return;
  const v = $("vista-detalle");
  v.replaceChildren();
  v.append(el("div", { clase: "detalle-cabecera" }, [
    el("div", { clase: "ruta-fila1" }, [
      el("span", { clase: "ruta-horas" }, [nodoHora(it.salida, it.salida_estimada), " – ", nodoHora(it.llegada, it.llegada_estimada)]),
      el("span", { clase: "ruta-duracion", texto: duracion(it.salida, it.llegada) }),
    ]),
    el("p", { clase: "nota", texto: `${estado.plan.origen.nombre} → ${estado.plan.destino.nombre}` }),
  ]));

  const verMapa = el("button", { clase: "secundario ver-mapa", attrs: { type: "button" } }, [icono("mapa"), " Ver en el mapa"]);
  verMapa.addEventListener("click", () => abrirMapa(i));
  v.append(verMapa);

  const pasos = el("ol", { clase: "pasos tarjeta" });
  it.tramos.forEach((t, k) => {
    const prev = it.tramos[k - 1], sig = it.tramos[k + 1];
    if (prev) {
      const espera = t.salida - prev.llegada;
      if (espera >= 60) pasos.append(el("li", { clase: "paso-espera", texto: `Espera ${duracion(prev.llegada, t.salida)}` }));
    }
    if (t.tipo === "andar") {
      // La hora de un tramo andando es estimada si lo es la de la guagua a la que se pega
      const est = (prev?.tipo === "guagua" && prev.llegada_estimada) || (!prev && sig?.tipo === "guagua" && sig.salida_estimada);
      const desde = t.desde ? `desde ${t.desde.nombre}` : "desde el origen";
      const hasta = t.hasta ? `hasta ${t.hasta.nombre}` : "hasta el destino";
      pasos.append(paso(nodoHora(t.salida, est), "andar", [
        el("div", { clase: "paso-titulo" }, [el("span", { clase: "chip-andar" }, [icono("andar")]), ` Andar ${minutosCaminando(t.segundos, t.aprox)}`]),
        el("div", { clase: "paso-texto", texto: (it.solo_andando ? it.solo_andando_recta : t.aprox) ? `${desde} ${hasta} (línea recta × 1,3)` : `${desde} ${hasta}` }),
      ]));
    } else {
      pasos.append(paso(nodoHora(t.salida, t.salida_estimada), "guagua", [
        el("div", { clase: "paso-titulo" }, [chipLinea(t.linea), ` dirección ${t.destino}`]),
        el("div", { clase: "paso-texto", texto: `Sube en ${t.desde.nombre}` }),
        el("div", { clase: "paso-texto", texto: `${t.paradas} parada${t.paradas === 1 ? "" : "s"}` }),
      ], t.linea.color));
      pasos.append(paso(nodoHora(t.llegada, t.llegada_estimada), "guagua", [
        el("div", { clase: "paso-texto", texto: `Baja en ${t.hasta.nombre}` }),
      ], t.linea.color));
    }
  });
  pasos.append(paso(nodoHora(it.llegada, it.llegada_estimada), "fin", [el("div", { clase: "paso-titulo", texto: "Llegada" })]));
  v.append(pasos);
  if (it.salida_estimada || it.llegada_estimada || it.tramos.some((t) => t.salida_estimada || t.llegada_estimada)) {
    v.append(el("p", { clase: "nota", texto: `${textoEstimada(estado.info.operadores)}; ` +
      "el resto de horas son estimaciones y pueden variar unos minutos." }));
  }
  mostrarVista("detalle", historial ? { vista: "detalle", ruta: i } : null);
}

/**
 * Abre una ruta en el mapa.
 * @param {number} i posición de la ruta en la lista.
 * @param {boolean} [historial] si se añade una entrada al historial.
 * @param {object|null} [restaurar] lo que devolvió olvidarMapa() (cambio de tema), o null.
 */
async function abrirMapa(i, historial = true, restaurar = null) {
  if (!estado.plan?.itinerarios[i]) return;
  if (!restaurar && mapaAntes?.plan === estado.plan && mapaAntes.ruta === i
    && mapaAntes.hora === estado.plan.itinerarios[i].hora_guagua) restaurar = mapaAntes;
  mapaAntes = null;
  const plan = estado.plan, hora = plan.itinerarios[i].hora_guagua;
  enMapa = { plan, ruta: i, hora };
  mostrarVista("mapa", historial ? { vista: "mapa", ruta: i } : null);
  // El destino va con la ruta: así lo tienen también el viaje en curso y "Mapa" de la barra inferior
  await pintarMapa(async () => ({ ...(await cliente.llamar("mapa", { ruta: i, hora, consulta: plan.consulta })), lugarDestino: plan.lugarDestino }), plan.fecha, restaurar);
}

/**
 * Vuelve a abrir la ruta del viaje en curso (desde el aviso fijo, desde cualquier pantalla),
 * aunque después se haya buscado otra cosa: la ruta va guardada con el viaje.
 * @param {boolean} [historial] si se añade una entrada al historial.
 * @param {object|null} [restaurar] lo que devolvió olvidarMapa() (cambio de tema), o null.
 */
async function abrirViaje(historial = true, restaurar = null) {
  const v = viajeEnCurso();
  if (!v) { mostrarVista("inicio", null); return; }
  enMapa = { viaje: true };
  mapaAntes = null;
  mostrarVista("mapa", historial ? { vista: "mapa", viaje: true } : null);
  // Ya en camino: sin "Sal a las ..."
  await pintarMapa(async () => ({ ...v.ruta, salir: null }), v.fecha, restaurar);
}

/**
 * Pinta una ruta en la pantalla del mapa (ya a la vista).
 * @param {function(): Promise<object>} obtener devuelve la ruta (rutaMapa del Worker).
 * @param {string} fecha fecha de la consulta.
 * @param {object|null} restaurar ver abrirMapa().
 * @param {boolean} [demo] la de la demostración (no es la "última ruta" ni se recalcula).
 */
async function pintarMapa(obtener, fecha, restaurar, demo = false) {
  mensajeMapa("");
  try {
    const ruta = await obtener();
    if (!demo) ultimaRuta = { ruta, fecha }; // para volver a ella con "Mapa" de la barra inferior
    await mostrarRuta($("mapa-contenido"), ruta, {
      fecha,
      ...accionesMapa(),
      // En la demostración no: recalcularía desde la posición inventada
      recalcular: !demo && ruta.lugarDestino ? (p) => recalcularDesdeAqui(p, ruta.lugarDestino) : null,
      restaurar,
    });
    // Con el mapa a la vista, la posición sale siempre (sin centrar; si no hay permiso, se pide).
    // Puede haberse salido del mapa mientras cargaba: entonces, el GPS no se enciende
    if (!$("vista-mapa").hidden && !document.hidden) mostrarUbicacion();
  } catch (e) {
    mensajeMapa(`No se pudo mostrar el mapa: ${e.message}`);
  }
}

/**
 * Lo que el mapa necesita de la app: elegir un sitio como origen o destino, guardarlo, saber
 * si ya es un favorito y los sitios propios.
 * @returns {object}
 */
function accionesMapa() {
  return {
    elegirSitio: elegirDelMapa,
    guardarSitio: (s) => guardarLugar({ nombre: s.nombre, punto: [s.lat, s.lon] }),
    esFavorito: (s) => !!favoritoDeLugar(estado.favoritos, { nombre: s.nombre, punto: [s.lat, s.lon] }),
    sitios: () => cliente.llamar("sitios_mapa"),
    // Paradas de la red (tarjeta de parada): todas para la capa y, al tocar una, sus próximas salidas
    paradas: () => cliente.llamar("paradas_mapa"),
    recorridoLinea: (linea, ids, destino) => cliente.llamar("recorrido_linea", { linea, ids, destino }),
    // Seguimiento andando: camino desde la posición al salirse del dibujado (enruta.js)
    caminoPie: (m) => cliente.llamar("camino_pie", m),
    salidas: (ids) => {
      const d = new Date();
      return cliente.llamar("salidas", { ids, fecha: fechaLocal(d), hora: d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() });
    },
    elegirParada: elegirParadaDelMapa,
    guardarParada: (p) => guardarLugar({ nombre: p.nombre, ids: p.ids }),
    esParadaFavorita: (p) => !!favoritoDeLugar(estado.favoritos, { nombre: p.nombre, ids: p.ids }),
  };
}

/**
 * Mapa sin ruta (botón "Mapa" de la barra inferior): la isla y la posición del GPS, centrada.
 * @param {boolean} [historial] si se añade una entrada al historial.
 * @param {object|null} [restaurar] lo que devolvió olvidarMapa() (cambio de tema), o null.
 */
async function abrirMapaLibre(historial = true, restaurar = null) {
  enMapa = { libre: true };
  mapaAntes = null;
  mostrarVista("mapa", historial ? { vista: "mapa", libre: true } : null);
  mensajeMapa("");
  try {
    await mostrarMapaLibre($("mapa-contenido"), { ...accionesMapa(), restaurar });
  } catch (e) {
    mensajeMapa(`No se pudo mostrar el mapa: ${e.message}`);
  }
}

// Última ruta pintada en el mapa (la ruta y la fecha de su consulta), o null: "Mapa" vuelve a
// ella hasta que se abra otra. Solo en memoria: al cerrar la app, "Mapa" abre el mapa sin ruta.
let ultimaRuta = null;

// Demostración (demo.js): si está en marcha y la fuente de posiciones que había antes (null, o la
// simulación de desarrollo), para devolverla al salir del mapa
let demoActiva = false, fuenteAntesDeDemo = null;

/**
 * "Ver demostración" de la pantalla de fuentes: la ruta de la demostración en el mapa, con las
 * posiciones inventadas de demo.js en lugar del GPS. Al salir del mapa vuelve el GPS (terminarDemo).
 * @param {boolean} [historial] si se añade una entrada al historial.
 */
async function abrirDemo(historial = true) {
  const rango = estado.info?.rango;
  if (!rango) return;
  terminarDemo(); // ya en marcha (p. ej. al cambiar el tema): empieza de nuevo
  enMapa = { demo: true };
  mapaAntes = null;
  mostrarVista("mapa", historial ? { vista: "mapa", demo: true } : null);
  mensajeMapa("Preparando la demostración…");
  let ruta = null, fecha = null;
  try {
    // El primer día laborable con la 12 a esa hora (un festivo se salta)
    for (const f of fechasDemo(fechaLocal(new Date()), rango)) {
      ruta = await cliente.llamar("ruta_demo", { origen: DEMO.origen, destino: DEMO.destino, linea: DEMO.linea, fecha: f, hora: DEMO.hora });
      if (ruta) { fecha = f; break; }
    }
  } catch (e) {
    mensajeMapa(`No se pudo preparar la demostración: ${e.message}`);
    return;
  }
  if (!enMapa?.demo || $("vista-mapa").hidden) return; // se ha salido mientras se preparaba
  if (!ruta) { mensajeMapa("La ruta de la demostración no está en los datos cargados."); return; }
  fuenteAntesDeDemo = fuenteSimulada();
  demoActiva = true;
  pararUbicacion(); // el GPS del mapa, si estaba encendido, se vuelve a encender con la demostración
  usarFuenteSimulada(crearFuenteDemo(posicionesDemo(ruta, fecha), fecha));
  await pintarMapa(async () => ruta, fecha, null, true);
}

/** Acaba la demostración (si está en marcha): apaga sus posiciones y vuelve la fuente de antes. */
function terminarDemo() {
  if (!demoActiva) return;
  demoActiva = false;
  pararUbicacion();
  usarFuenteSimulada(fuenteAntesDeDemo);
  fuenteAntesDeDemo = null;
}

/**
 * "Mapa" de la barra inferior: la última ruta abierta en el mapa o, si no hay, el mapa sin ruta.
 * @param {boolean} [historial] si se añade una entrada al historial.
 * @param {object|null} [restaurar] lo que devolvió olvidarMapa() (cambio de tema), o null.
 */
async function abrirUltima(historial = true, restaurar = null) {
  if (!ultimaRuta) { await abrirMapaLibre(historial, restaurar); return; }
  const { ruta, fecha } = ultimaRuta;
  enMapa = { ultima: true };
  mapaAntes = null;
  mostrarVista("mapa", historial ? { vista: "mapa", ultima: true } : null);
  await pintarMapa(async () => ruta, fecha, restaurar);
}

/**
 * Botones de la barra inferior: cada sección parte del buscador (el historial no crece al ir de
 * una a otra, y "atrás" vuelve al buscador).
 * @param {"inicio"|"mapa"|"favoritos"} s sección.
 */
async function irASeccion(s) {
  // Ya en esa sección (Buscar sí vuelve al buscador desde el detalle o la ruta)
  if (s !== "inicio" && document.querySelector("#barra-inferior [aria-current]")?.dataset.seccion === s) return;
  await volverAlInicio();
  if (s === "mapa") abrirUltima();
  else if (s === "favoritos") abrirFavoritos();
  else {
    mostrarVista("inicio", null);
    window.scrollTo(0, 0);
  }
}

// ------------------------------------------------------------------ tema (claro u oscuro)

/** Botón del tema de la barra superior: el icono del tema al que se cambia. */
function pintarBotonTema() {
  const oscuro = temaOscuro();
  $("btn-tema").replaceChildren(icono(oscuro ? "sol" : "luna"));
  $("btn-tema").setAttribute("aria-label", oscuro ? "Cambiar a tema claro" : "Cambiar a tema oscuro");
}

/** Cambia entre claro y oscuro (desde lo que se ve ahora) y lo guarda en el móvil. */
function conmutarTema() {
  const nuevo = temaOscuro() ? "claro" : "oscuro";
  aplicarTema(nuevo);
  if (!guardarTema(nuevo)) mensaje("No se ha podido guardar el tema en este móvil: vale solo hasta cerrar la app.", true);
  alCambiarTema();
}

/**
 * Tras cambiar el tema: el mapa elige su estilo al crearse, así que se crea de nuevo. Si está a
 * la vista, con la ruta, el mismo encuadre (centro, zoom y giro) y la posición del GPS.
 */
function alCambiarTema() {
  pintarBotonTema();
  const antes = olvidarMapa();
  if (!$("vista-mapa").hidden && history.state?.libre) abrirMapaLibre(false, antes);
  else if (!$("vista-mapa").hidden && history.state?.ultima) abrirUltima(false, antes);
  else if (!$("vista-mapa").hidden && history.state?.viaje) abrirViaje(false, antes);
  else if (!$("vista-mapa").hidden && history.state?.demo) abrirDemo(false); // empieza de nuevo
  else if (!$("vista-mapa").hidden && history.state?.vista === "mapa") abrirMapa(history.state.ruta, false, antes);
  // Con el mapa oculto (p. ej. desde el buscador o fuentes): se guarda para cuando se vuelva a él
  else if (antes && enMapa?.plan) mapaAntes = { ...antes, ...enMapa };
}

// Ruta que muestra el mapa ({plan, ruta}, {viaje: true}, {demo: true} o {libre: true}: sin ruta) y lo que se veía antes de un cambio de tema con el
// mapa oculto (olvidarMapa() + {plan, ruta}): al volver a esa misma ruta se deja igual
let enMapa = null, mapaAntes = null;

/**
 * Error de la pantalla del mapa.
 * @param {string} texto mensaje ("" para quitarlo).
 */
function mensajeMapa(texto) {
  $("mapa-error").textContent = texto;
  $("mapa-error").hidden = !texto;
}

/**
 * Un paso del detalle: hora a la izquierda y texto con la línea de color a la derecha.
 * @param {HTMLElement} hora nodo de hora.
 * @param {string} tipo "andar" | "guagua" | "fin".
 * @param {HTMLElement[]} contenido elementos del cuerpo.
 * @param {string} [color] color de la línea (hex sin "#") para la guía vertical.
 * @returns {HTMLElement}
 */
function paso(hora, tipo, contenido, color) {
  const cuerpo = el("div", { clase: `paso-cuerpo ${tipo}` }, contenido);
  if (color && /^[0-9A-Fa-f]{6}$/.test(color)) cuerpo.style.borderLeftColor = `#${color}`;
  return el("li", { clase: "paso" }, [el("div", { clase: "paso-hora" }, [hora]), cuerpo]);
}

// ------------------------------------------------------------------ explicar una línea

/**
 * Pide al Worker por qué una línea sale o no y lo muestra en un diálogo.
 * @param {string} linea nombre de la línea ("17"...).
 */
async function explicar(linea) {
  if (!estado.plan) { mensaje("Primero busca una ruta.", true); return; }
  const cuerpo = $("dlg-explicar-cuerpo");
  cuerpo.replaceChildren(el("p", { texto: "Calculando…" }));
  if (!$("dlg-explicar").open) $("dlg-explicar").showModal();
  try {
    const lineas = await cliente.llamar("explicar", { linea });
    const c = el("div", { clase: "explicacion" });
    for (const l of lineas) {
      c.append(el("p", { clase: l.startsWith("  ") ? "sangria" : "", texto: l.trim() }));
    }
    cuerpo.replaceChildren(c);
  } catch (e) {
    cuerpo.replaceChildren(el("p", { texto: `No se pudo explicar: ${e.message}` }));
  }
}

// ------------------------------------------------------------------ fuentes

const CLAVE_AJUSTES = "guaguas.ajustes_nativos.v1";

/**
 * App nativa: diálogo con los ajustes del móvil (notificaciones, batería sin restricciones e
 * inicio automático) y su estado, que se refresca al volver de los ajustes del sistema.
 */
async function abrirAjustesNativos() {
  const dlg = $("dlg-ajustes");
  const refrescar = async () => {
    const e = await estadoAjustes();
    $("aj-notif").textContent = e?.notificaciones ? "Permitidas." : "Sin permiso.";
    $("aj-bateria").textContent = e?.bateria ? "Hecho." : "Pendiente.";
    $("aj-canales").textContent = e ? `Prepárate: ${textoCanal(e.canalPreparate)}. Toca el timbre: ${textoCanal(e.canalTimbre)}.` : "";
  };
  const alVolver = () => { if (document.visibilityState === "visible" && dlg.open) refrescar(); };
  $("aj-btn-notif").onclick = () => pedirNotificaciones().then(refrescar);
  $("aj-btn-bateria").onclick = () => abrirBateria();
  $("aj-btn-inicio").onclick = () => abrirInicioAutomatico();
  $("aj-btn-prueba").onclick = () => avisoDePrueba(10).then(() => mensaje("Bloquea el móvil: en 10 s suena el aviso de prueba."));
  $("aj-btn-hecho").onclick = () => dlg.close();
  document.addEventListener("visibilitychange", alVolver);
  dlg.addEventListener("close", () => {
    document.removeEventListener("visibilitychange", alVolver);
    try { localStorage.setItem(CLAVE_AJUSTES, "visto"); } catch { /* sin almacenamiento: saldrá otra vez */ }
  }, { once: true });
  await refrescar();
  if (!dlg.open) dlg.showModal();
}

/**
 * Pinta la pantalla de fuentes y fecha de los datos.
 * @param {boolean} [historial] si se añade una entrada al historial.
 */
function abrirFuentes(historial = true) {
  const i = estado.info;
  const v = $("vista-fuentes");
  v.replaceChildren();
  if (esNativo()) {
    const b = el("button", { clase: "secundario", texto: "Ajustes del móvil para los avisos", attrs: { type: "button" } });
    b.addEventListener("click", () => abrirAjustesNativos());
    v.append(el("div", { clase: "tarjeta" }, [el("h2", { texto: "Avisos con la pantalla bloqueada" }), b]));
  }
  if (!i) { v.append(el("p", { texto: "Los datos aún no se han cargado." })); mostrarVista("fuentes", historial ? { vista: "fuentes" } : null); return; }
  const f = i.fuentes;
  const enlace = (texto, href) => el("a", { texto, attrs: { href, rel: "noopener noreferrer", target: "_blank" } });
  const estadoFondo = el("span", { texto: "" });
  infoFondo().then(async (m) => {
    estadoFondo.textContent = !m ? "Sin fondo publicado." : `Mapa del ${fechaCorta(m.fecha)} (${(m.bytes / 1e6).toFixed(1).replace(".", ",")} MB), `
      + (esNativo() ? "dentro de la app." : (await fondoGuardado(m)) ? "guardado en este móvil." : "todavía no guardado en este móvil.");
  }).catch(() => { estadoFondo.textContent = "Estado del fondo no disponible."; });
  const osm = el("a", { texto: "openstreetmap.org/copyright",
    attrs: { href: "https://www.openstreetmap.org/copyright", rel: "noopener noreferrer", target: "_blank" } });
  const festivos = el("ul", { clase: "lista-simple" });
  const enRango = i.festivos.filter((x) => x.fecha >= i.rango.desde && x.fecha <= i.rango.hasta);
  for (const x of enRango.sort((a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : 0))) {
    festivos.append(el("li", { texto: `${fechaCorta(x.fecha)}: ${x.descripcion}${x.operador === "ambos" ? "" : ` (solo ${x.operador})`}` }));
  }
  const vacaciones = el("ul", { clase: "lista-simple" });
  for (const x of i.vacaciones) {
    vacaciones.append(el("li", { texto: `${fechaCorta(x.inicio)} a ${fechaCorta(x.fin)}: ${x.descripcion}${x.provisional ? " (fin provisional)" : ""}` }));
  }
  const verDemo = el("button", { clase: "secundario", texto: "Ver demostración", attrs: { type: "button" } });
  verDemo.addEventListener("click", () => abrirDemo());
  v.append(el("div", { clase: "tarjeta" }, [el("h2", { texto: "Demostración" }),
    el("p", { clase: "nota", texto: "Un viaje de ejemplo en la 12 (de San Telmo al Castillo de La Luz) con posiciones "
      + "inventadas, unas 20 veces más rápido: para ver el seguimiento y los avisos sin salir de casa. Pulsa «Avisos» para que vibre y suene. "
      + "No usa el GPS ni guarda nada." }), verDemo]));
  v.append(el("div", { clase: "tarjeta" }, [
    el("h2", { texto: "Datos cargados" }),
    el("dl", { clase: "fuentes" }, [
      el("dt", { texto: "Generados el" }), el("dd", { texto: fechaCorta(i.generado) }),
      el("dt", { texto: "Válidos para consultas" }), el("dd", { texto: `del ${fechaCorta(i.rango.desde)} al ${fechaCorta(i.rango.hasta)}` }),
      el("dt", { texto: "Red" }), el("dd", { texto: `${i.paradas} paradas y ${i.lineas} líneas` }),
      ...i.operadores.flatMap((o) => (f[o.id] ? [el("dt", { texto: o.nombre }), el("dd", { texto: `${f[o.id].atribucion}. `
        + (o.principal ? `Datos del ${fechaCorta(f[o.id].fecha_datos || i.generado)}.` : `${f[o.id].horas}.`) })] : [])),
      el("dt", { texto: "Trasbordos a pie" }), el("dd", {}, [`${f.osm.atribucion}: `, osm]),
      el("dt", { texto: "Recorridos en el mapa" }), el("dd", { texto: textoRecorridos(i.operadores) }),
      el("dt", { texto: "Fondo del mapa" }), el("dd", {}, ["© OpenStreetMap (ODbL), mapa base de ", enlace("Protomaps", "https://protomaps.com"), ". ", estadoFondo]),
      el("dt", { texto: "Librerías (copiadas en la app)" }), el("dd", {}, ["MapLibre GL 6.20.0, pmtiles 4.5.0 y @protomaps/basemaps 5.7.2 (BSD-3-Clause). Letra Noto Sans (OFL 1.1) e iconos del mapa de tangrams (MIT). ",
        enlace("Licencias completas", "lib/LICENCIAS.txt"), ". Iconos: Material Design de Google (Apache 2.0)."]),
      el("dt", { texto: "Festivos aplicados" }), el("dd", {}, [festivos]),
    ]),
    // Lo que casi nunca hace falta mirar, plegado (las licencias siguen a la vista)
    el("details", { clase: "detalles-tecnicos" }, [el("summary", { texto: "Detalles técnicos" }),
      el("dl", { clase: "fuentes" }, [
        el("dt", { texto: "Arranque en este móvil" }), el("dd", { texto: textoArranque(estado.arranque ?? null, arranqueMapa()) }),
        el("dt", { texto: "Último viaje con avisos" }), el("dd", { texto: textoRegistro(leerRegistro()) }),
        ...(i.vacaciones.length ? [el("dt", { texto: `Vacaciones escolares (líneas de ${i.operadores.filter((o) => !o.principal).map((o) => o.corto).join(" y ")} con horario escolar)` }),
          el("dd", {}, [vacaciones])] : []),
      ])]),
    el("p", { clase: "nota" }, ["Proyecto personal, no oficial: no está relacionado con Guaguas Municipales ni con el Ayuntamiento de Las Palmas de Gran Canaria. "
      + "Sin tiempo real, solo horarios programados: antes de viajar, consulta los horarios oficiales en ", enlace("guaguas.com", "https://www.guaguas.com"), "."]),
  ]));
  // Lo guardado en el móvil (nunca sale de él)
  const n = estado.favoritos.length, casa = casaDe(estado.favoritos);
  const ir = el("button", { clase: "secundario", texto: "Ver favoritos", attrs: { type: "button" } });
  ir.addEventListener("click", () => abrirFavoritos());
  v.append(el("div", { clase: "tarjeta" }, [el("h2", { texto: "Guardado en este móvil" }),
    el("p", { texto: `${n} favorito${n === 1 ? "" : "s"}${casa ? `; casa: ${casa.nombre}` : "; ninguno marcado como casa"}.` }),
    el("p", { clase: "nota", texto: "Solo en este móvil: si borras los datos de Chrome o reinstalas la app se pierden. Haz una copia en Favoritos → Exportar." }), ir]));
  mostrarVista("fuentes", historial ? { vista: "fuentes" } : null);
}

// ------------------------------------------------------------------ pantalla de favoritos

/**
 * Pantalla para gestionar los favoritos: renombrar, ordenar, borrar, marcar casa, exportar e
 * importar. Avisa de los que tienen paradas que ya no existen en los datos.
 * @param {boolean} [historial] si se añade una entrada al historial.
 */
function abrirFavoritos(historial = true) {
  const v = $("vista-favoritos");
  v.replaceChildren();
  const fs = estado.favoritos;
  const cambiar = (lista) => { if (guardarLista(lista)) abrirFavoritos(false); };
  const boton = (nombre, etiqueta, accion, desactivado = false) => {
    const b = el("button", { clase: "icono-btn", attrs: { type: "button", "aria-label": etiqueta, title: etiqueta } }, [icono(nombre)]);
    b.disabled = desactivado;
    b.addEventListener("click", accion);
    return b;
  };
  const lista = el("ol", { clase: "lista-favoritos" });
  const hayCasa = !!casaDe(fs);
  fs.forEach((f, i) => {
    const que = `${f.lugar.punto ? "Sitio" : f.lugar.ids.length > 1 ? `${f.lugar.ids.length} paradas` : "Parada"}: ${f.lugar.nombre}`;
    const aviso = el("div", { clase: "favorito-aviso", attrs: { hidden: "" } });
    const fila = el("li", { clase: "favorito" }, [
      el("div", { clase: "favorito-texto" }, [el("div", { clase: "sug-nombre", texto: f.nombre }), el("div", { clase: "sug-detalle", texto: que }), aviso]),
      el("div", { clase: "favorito-botones" }, [
        boton("editar", `Renombrar «${f.nombre}»`, async () => {
          const nombre = await pedirNombre("Renombrar", f.nombre);
          if (nombre) cambiar(fs.map((x, k) => (k === i ? { ...x, nombre } : x)));
        }),
        boton("arriba", "Subir", () => cambiar(mover(fs, i, -1)), i === 0),
        boton("abajo", "Bajar", () => cambiar(mover(fs, i, 1)), i === fs.length - 1),
        boton("borrar", `Borrar «${f.nombre}»`, () => { if (confirm(`¿Borrar «${f.nombre}» de tus favoritos?`)) cambiar(fs.filter((_, k) => k !== i)); }),
      ]),
    ]);
    // "Ir aquí": lo pone como destino y vuelve al buscador (ver irAFavorito)
    const ir = boton("ir", `Ir a «${f.nombre}»`, () => irAFavorito(f));
    ir.classList.add("favorito-ir");
    const acciones = [ir];
    // Casa: icono lleno en la casa (al tocarlo deja de serlo) y vacío en los demás, solo si no hay casa
    if (f.casa || !hayCasa) {
      const casa = boton(f.casa ? "casa" : "casa_borde", f.casa ? `«${f.nombre}» es tu casa: toca para quitarla` : `Marcar «${f.nombre}» como tu casa`,
        () => cambiar(marcarCasa(fs, f.casa ? -1 : i)));
      casa.classList.add("favorito-casa");
      casa.setAttribute("aria-pressed", String(!!f.casa));
      acciones.push(casa);
    }
    fila.querySelector(".favorito-texto").append(el("div", { clase: "favorito-acciones" }, acciones));
    // Paradas que ya no existen en los datos actuales (los stop_id pueden desaparecer)
    const ids = [f.lugar];
    Promise.all(ids.filter((l) => l.ids).map((l) => cliente.llamar("lugar_ids", { ids: l.ids }).then((r) => [l, r]))).then((rs) => {
      const faltan = rs.filter(([l, r]) => r.paradas.length < l.ids.length);
      if (!faltan.length) return;
      aviso.textContent = faltan.map(([l, r]) => (r.paradas.length ? `Algunas paradas de «${l.nombre}» ya no existen en los datos.`
        : `Las paradas de «${l.nombre}» ya no existen en los datos: bórralo y guárdalo de nuevo.`)).join(" ");
      aviso.hidden = false;
    }).catch(() => {});
    lista.append(fila);
  });
  const exportarB = el("button", { clase: "secundario", texto: "Exportar", attrs: { type: "button" } });
  exportarB.disabled = !fs.length;
  exportarB.addEventListener("click", async () => {
    const hoy = fechaLocal(new Date()), nombre = `guaguas-favoritos-${hoy}.json`, texto = exportar(fs, hoy);
    if (esNativo()) {
      // La WebView de la app no hace descargas: "Guardar como" de Android (Nativo.java)
      try {
        mensajeFavoritos(await guardarFichero(nombre, texto) ? `Copia guardada: ${nombre}.` : "");
      } catch (e) {
        mensajeFavoritos(e.message, true);
      }
      return;
    }
    // data: y no blob: (la CSP de la app no usa blob: en ningún sitio)
    const a = el("a", { attrs: { href: `data:application/json;charset=utf-8,${encodeURIComponent(texto)}`, download: nombre } });
    document.body.append(a);
    a.click();
    a.remove();
  });
  /**
   * Junta los favoritos del texto de una copia con los de este móvil y lo cuenta.
   * @param {string} texto contenido del fichero (dato no fiable: lo valida importar()).
   */
  const importarTexto = (texto) => {
    try {
      const r = importar(estado.favoritos, texto);
      if ((r.anadidos || r.casa) && !guardarLista(r.lista)) return;
      abrirFavoritos(false);
      mensajeFavoritos(`Importados: ${r.anadidos} nuevo${r.anadidos === 1 ? "" : "s"}${r.repetidos ? `, ${r.repetidos} ya estaban` : ""}`
        + `${r.invalidos ? `, ${r.invalidos} no válidos` : ""}${r.omitidos ? `, ${r.omitidos} rutas guardadas omitidas (ya no se guardan)` : ""}`
        + `${r.sobran ? `, ${r.sobran} no caben (máximo 500)` : ""}.${r.casa ? ` Tu casa: «${r.casa}».` : ""}`);
    } catch (e) {
      mensajeFavoritos(e.message, true);
    }
  };
  const fichero = el("input", { attrs: { type: "file", accept: ".json,application/json", hidden: "" } });
  const importarB = el("button", { clase: "secundario", texto: "Importar", attrs: { type: "button" } });
  importarB.addEventListener("click", async () => {
    if (!esNativo()) { fichero.click(); return; }
    // App nativa: selector de documentos de Android (con el de la WebView, los .json salen en gris)
    try {
      const texto = await abrirFichero();
      if (texto !== null) importarTexto(texto);
    } catch (e) {
      mensajeFavoritos(e.message, true);
    }
  });
  fichero.addEventListener("change", async () => {
    const f = fichero.files?.[0];
    if (!f) return;
    if (f.size > 1e6) { mensajeFavoritos("El fichero es demasiado grande para ser una copia de favoritos.", true); return; }
    importarTexto(await f.text());
  });
  v.append(el("div", { clase: "tarjeta" }, [
    el("h2", { texto: "Favoritos" }),
    fs.length ? lista : el("p", { clase: "nota", texto: "Aún no hay favoritos. Elige una parada o un sitio y toca «Guardar», o guárdalo desde su ventana en el mapa." }),
    el("p", { clase: "estado", attrs: { id: "favoritos-estado", role: "status" } }),
  ]), el("div", { clase: "tarjeta" }, [
    el("h2", { texto: "Copia de seguridad" }),
    el("p", { clase: "nota", texto: "Los favoritos se guardan solo en este móvil: si borras los datos de Chrome o reinstalas la app se pierden. "
      + "Exporta una copia (un fichero .json) e impórtala después: se añaden los que falten, sin repetir." }),
    el("div", { clase: "botones-dialogo" }, [exportarB, importarB, fichero]),
  ]));
  mostrarVista("favoritos", historial ? { vista: "favoritos" } : null);
}

/**
 * "Recalcular desde aquí" del mapa: vuelve al buscador con la posición como origen, el mismo
 * destino de la ruta y la hora de ahora, y busca. El viaje en curso, si lo hay, sigue hasta
 * que se elija otra ruta y se pulse "Avisarme".
 * @param {{lat: number, lon: number}} p posición del GPS (ya comprobada: motivoSinRecalcular).
 * @param {object} destino lugar de destino de la ruta.
 */
async function recalcularDesdeAqui(p, destino) {
  await volverAlInicio();
  mostrarVista("inicio", null);
  window.scrollTo(0, 0);
  // Se vacían los 2 campos antes: elegir() no deja poner en uno lo que ya está en el otro
  estado.origen = estado.destino = null;
  const d = new Date();
  if (!elegir("destino", destino) || !elegir("origen", lugarPunto(p.lat, p.lon, `Mi ubicación (${pad(d.getHours())}:${pad(d.getMinutes())})`, true))) return;
  ponerAhora();
  await buscar();
}

/**
 * Atajo "Ir a casa" de Android (mantener pulsado el icono): vuelve al buscador con la casa como
 * destino, la posición del GPS como origen y la hora de ahora, y busca. Sin casa marcada, sin GPS o
 * fuera de la isla, lo explica y deja el resto puesto.
 */
async function irACasa() {
  await volverAlInicio();
  mostrarVista("inicio", null);
  window.scrollTo(0, 0);
  const casa = casaDe(estado.favoritos);
  if (!casa) {
    mensaje("Para usar «Ir a casa», marca un favorito como tu casa (en Favoritos, el icono de la casa).", true);
    return;
  }
  const l = await lugarDeGuardado(casa.lugar, casa.nombre);
  if (!l) return;
  // Se vacía el origen antes: elegir() no deja poner la casa de destino si era el origen
  estado.origen = estado.destino = null;
  $("origen").value = "";
  $("origen").classList.remove("elegido");
  if (!elegir("destino", l)) return;
  ponerAhora();
  mensaje("Buscando tu posición…");
  let p;
  try {
    p = await posicionActual();
  } catch (e) {
    mensaje(`${e.message} Elige el origen a mano.`, true);
    return;
  }
  if (fueraDeGranCanaria(p)) { mensaje(`${FUERA} Elige el origen a mano.`, true); return; }
  const d = new Date();
  if (!elegir("origen", lugarPunto(p.lat, p.lon, `Mi ubicación (${pad(d.getHours())}:${pad(d.getMinutes())})`, true))) return;
  await buscar();
}

/** Atiende el atajo de Android con el que se ha abierto la app (o que llega con ella abierta). */
async function atenderAtajo() {
  try {
    if ((await accionPendiente()) === "casa") await irACasa();
  } catch (e) {
    console.warn("Atajo no atendido:", e);
  }
}

/**
 * "Ir aquí" de la pantalla de favoritos: pone el favorito como destino, vuelve al buscador
 * (sea cual sea el camino hasta favoritos, ver volverAlInicio) y pone «Mi ubicación» como
 * origen (si el GPS responde): "ir aquí" es ir desde donde se está.
 * @param {object} f favorito.
 */
async function irAFavorito(f) {
  const l = await lugarDeGuardado(f.lugar, f.nombre);
  // El origen va a ser la posición: si el favorito era el origen, se quita antes
  if (l && yaElegido("destino", l)) {
    estado.origen = null;
    $("origen").value = "";
    $("origen").classList.remove("elegido");
  }
  if (!l || !elegir("destino", l)) {
    mensajeFavoritos($("estado").textContent || "No se puede poner como destino.", true);
    return;
  }
  await volverAlInicio();
  mostrarVista("inicio", null);
  window.scrollTo(0, 0);
  refrescarAhora(0); // la posición es la de este momento: la hora, también
  await usarUbicacion();
}

/**
 * Vuelve atrás en el historial hasta la entrada del buscador, sin dejar pantallas delante a
 * las que "atrás" pueda volver. Cada entrada guarda su profundidad ("nivel", ver mostrarVista),
 * así sirve cualquier camino (buscador → detalle → mapa → fuentes → favoritos...).
 */
async function volverAlInicio() {
  const n = history.state?.nivel ?? 0;
  if (n <= 0) return;
  const vuelta = new Promise((ok) => { addEventListener("popstate", ok, { once: true }); });
  history.go(-n);
  await vuelta;
}

/**
 * Mensaje en la pantalla de favoritos.
 * @param {string} texto mensaje.
 * @param {boolean} [error] si es un error.
 */
function mensajeFavoritos(texto, error = false) {
  const e = document.getElementById("favoritos-estado");
  if (!e) return;
  e.textContent = texto;
  e.classList.toggle("error", error);
}

// ------------------------------------------------------------------ vistas, historial y URL

/**
 * Cambia de pantalla.
 * @param {string} vista "inicio" | "detalle" | "fuentes".
 * @param {object|null} entrada estado para history.pushState (null = no añadir).
 */
function mostrarVista(vista, entrada) {
  $("vista-inicio").hidden = vista !== "inicio";
  $("vista-detalle").hidden = vista !== "detalle";
  $("vista-fuentes").hidden = vista !== "fuentes";
  $("vista-favoritos").hidden = vista !== "favoritos";
  $("vista-mapa").hidden = vista !== "mapa";
  document.body.classList.toggle("modo-mapa", vista === "mapa");
  if (vista !== "mapa" || !enMapa?.demo) terminarDemo(); // la demostración solo sigue con su mapa a la vista
  if (vista !== "mapa") { pararUbicacion(); pausarSeguimiento(); } // el GPS solo está encendido con el mapa a la vista
  $("btn-atras").hidden = vista === "inicio";
  const libre = vista === "mapa" && !!enMapa?.libre, deLaBarra = vista === "mapa" && (libre || !!enMapa?.ultima);
  const demo = vista === "mapa" && !!enMapa?.demo;
  $("titulo").textContent = demo ? "Demostración" : libre ? "Mapa" : { inicio: "Guaguas", detalle: "Detalle de la ruta", mapa: "Ruta en el mapa",
    fuentes: "Fuentes y datos", favoritos: "Favoritos" }[vista];
  // Barra inferior: la sección en la que se está (el detalle y la ruta en el mapa son de "Buscar")
  const seccion = deLaBarra ? "mapa" : vista === "favoritos" ? "favoritos" : vista === "fuentes" || demo ? null : "inicio";
  for (const b of document.querySelectorAll("#barra-inferior [data-seccion]")) {
    if (b.dataset.seccion === seccion) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  // nivel: pasos desde el buscador (nivel 0), para volver a él desde cualquier pantalla
  if (entrada) history.pushState({ ...entrada, nivel: (history.state?.nivel ?? 0) + 1 }, "", location.hash);
  if (vista !== "inicio") window.scrollTo(0, 0);
  pintarViaje();
}

/**
 * Aviso fijo "Viaje en curso": en todas las pantallas salvo con la ruta del viaje a la vista.
 */
function pintarViaje() {
  const v = viajeEnCurso(), b = $("viaje-en-curso");
  b.hidden = !v || (v.aLaVista && !$("vista-mapa").hidden);
  if (v) b.textContent = `Viaje en curso${v.linea ? ` en la ${v.linea}` : ""} · Ver`;
}

/** Guarda la consulta en la URL (#...) para poder volver a ella o guardarla como marcador. */
function actualizarUrl() {
  if (!estado.origen || !estado.destino) return;
  // Las coordenadas (posición o sitios del mapa) no se escriben en la URL: quedaría en el historial
  if (estado.origen.punto || estado.destino.punto) { history.replaceState(history.state, "", location.pathname); return; }
  const q = new URLSearchParams({
    o: estado.origen.ids.join(","), on: estado.origen.nombre, d: estado.destino.ids.join(","), dn: estado.destino.nombre,
    f: $("fecha").value, h: $("hora").value, ord: estado.orden, t: $("op-trasbordos").value, a: $("op-andar").value,
    op: $("op-operador").value,
  });
  history.replaceState(history.state, "", `#${q}`);
}

/**
 * Restaura una consulta guardada en la URL y la ejecuta (si la URL lo pide, abre una
 * ruta o la pantalla de fuentes).
 */
async function restaurarDesdeUrl() {
  const q = new URLSearchParams(location.hash.slice(1));
  if (q.get("v") === "fuentes") abrirFuentes(false);
  if (!q.get("o") || !q.get("d")) return;
  const [o, d] = await Promise.all([cliente.llamar("lugar_ids", { ids: q.get("o").split(",") }),
    cliente.llamar("lugar_ids", { ids: q.get("d").split(",") })]);
  if (!o.paradas.length || !d.paradas.length) { mensaje("Las paradas guardadas ya no existen en los datos.", true); return; }
  elegir("origen", { ...o, nombre: q.get("on") || "Origen" });
  if (!elegir("destino", { ...d, nombre: q.get("dn") || "Destino" })) return; // URL con el mismo lugar 2 veces
  if (q.get("f") || leerHora(q.get("h"))) ahoraPuesta = null;
  if (q.get("f")) $("fecha").value = q.get("f");
  if (leerHora(q.get("h"))) ponerHora(q.get("h"));
  for (const [k, id] of [["t", "op-trasbordos"], ["a", "op-andar"], ["op", "op-operador"]]) {
    if (q.get(k) && [...$(id).options].some((x) => x.value === q.get(k))) $(id).value = q.get(k);
  }
  if (["llegada", "trasbordos", "andar"].includes(q.get("ord"))) ponerOrden(q.get("ord"));
  const r = q.get("r");
  await buscar(null, r !== null ? Number(r) : null);
}

/**
 * Marca el orden elegido en los botones.
 * @param {string} orden "llegada" | "trasbordos" | "andar".
 */
function ponerOrden(orden) {
  estado.orden = orden;
  document.querySelectorAll(".chip-orden").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.orden === orden)));
}

// ------------------------------------------------------------------ arranque

/**
 * Pone lo que depende de los operadores de los datos: filtro (oculto si solo hay uno), nota de las
 * horas estimadas y ejemplo de línea. Antes de restaurar la URL, que puede traer un operador elegido.
 * @param {object[]} operadores los de info(), el principal primero.
 */
function ponerOperadores(operadores) {
  const opciones = opcionesOperador(operadores);
  $("fila-operador").hidden = !opciones.length;
  if (opciones.length) $("op-operador").replaceChildren(...opciones.map(([value, texto]) => el("option", { texto, attrs: { value } })));
  $("nota-estimadas").textContent = `${textoEstimada(operadores)}.`;
  $("linea-explicar").placeholder = textoEjemplo(operadores);
}

/** Conecta los eventos de la interfaz. */
function conectar() {
  $("btn-atras").append(icono("atras"));
  $("btn-fuentes").append(icono("info"));
  pintarBotonTema();
  $("btn-tema").addEventListener("click", conmutarTema);
  const ICONO_SECCION = { inicio: "buscar", mapa: "mapa", favoritos: "estrella" };
  for (const b of document.querySelectorAll("#barra-inferior [data-seccion]")) {
    b.prepend(icono(ICONO_SECCION[b.dataset.seccion]));
    b.addEventListener("click", () => irASeccion(b.dataset.seccion));
  }
  $("viaje-en-curso").addEventListener("click", () => abrirViaje());
  alViaje(() => pintarViaje());
  $("btn-intercambiar").append(icono("intercambiar"));
  $("btn-ubicacion").replaceChildren(icono("ubicacion"));
  $("btn-ubicacion").addEventListener("click", usarUbicacion);
  $("dlg-lineas-atras").append(icono("atras"));
  document.querySelectorAll("[data-cerrar]").forEach((b) => {
    b.append(icono("cerrar"));
    b.addEventListener("click", () => b.closest("dialog").close());
  });

  for (const campo of ["origen", "destino"]) {
    const inp = $(campo);
    inp.addEventListener("input", () => alEscribir(campo));
    // Al tocar el campo vacío salen los favoritos
    inp.addEventListener("focus", () => { if (!estado[campo]) sugerir(campo); });
    inp.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") { // Intro elige la primera sugerencia
        ev.preventDefault();
        $(`sug-${campo}`).querySelector("button")?.click();
      }
    });
  }
  document.addEventListener("click", (ev) => { // cerrar sugerencias al tocar fuera
    for (const campo of ["origen", "destino"]) {
      if (!ev.target.closest(`#sug-${campo}`) && ev.target !== $(campo)) $(`sug-${campo}`).hidden = true;
    }
  });
  document.querySelectorAll("[data-lista]").forEach((b) => b.addEventListener("click", () => abrirPorLinea(b.dataset.lista)));
  document.querySelectorAll("[data-casa]").forEach((b) => {
    b.replaceChildren(icono("casa"));
    b.addEventListener("click", () => usarCasa(b.dataset.casa));
  });
  document.querySelectorAll("[data-guardar]").forEach((b) => b.addEventListener("click", () => {
    const l = estado[b.dataset.guardar];
    if (l && !l.gps) guardarLugar(l);
  }));
  $("dlg-lineas-atras").addEventListener("click", () => abrirPorLinea(estado.campoLinea));
  $("btn-intercambiar").addEventListener("click", intercambiar);
  $("btn-ahora").addEventListener("click", ponerAhora);
  $("btn-ir-casa").prepend(icono("casa"));
  $("btn-ir-casa").addEventListener("click", () => irACasa());
  setInterval(contarSalidas, 30000);
  $("fecha").addEventListener("input", () => { ahoraPuesta = null; });
  const reloj = crearReloj((hhmm) => { ahoraPuesta = null; ponerHora(hhmm); });
  $("hora").addEventListener("click", () => reloj.abrir($("hora").value));
  $("formulario").addEventListener("submit", (ev) => buscar(ev));
  document.querySelectorAll(".chip-orden").forEach((b) => b.addEventListener("click", () => {
    ponerOrden(b.dataset.orden);
    if (estado.plan) buscar();
  }));
  $("form-explicar").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const t = $("linea-explicar").value.trim();
    if (t) explicar(t);
  });
  $("btn-fuentes").addEventListener("click", () => abrirFuentes());
  $("btn-atras").addEventListener("click", () => history.back());
  window.addEventListener("popstate", (ev) => {
    const s = ev.state;
    if (s?.vista === "detalle") abrirDetalle(s.ruta, false);
    else if (s?.vista === "mapa" && s.libre) abrirMapaLibre(false);
    else if (s?.vista === "mapa" && s.ultima) abrirUltima(false);
    else if (s?.vista === "mapa" && s.viaje) abrirViaje(false);
    else if (s?.vista === "mapa" && s.demo) abrirDemo(false);
    else if (s?.vista === "mapa") abrirMapa(s.ruta, false);
    else if (s?.vista === "fuentes") abrirFuentes(false);
    else if (s?.vista === "favoritos") abrirFavoritos(false);
    else mostrarVista("inicio", null);
  });
  // El GPS del mapa y la brújula se apagan cuando la app no se ve y vuelven al volver (si el mapa
  // está a la vista y hay permiso). En la app nativa, con la web mantenida viva durante un viaje
  // (WebViewViva), la página no se oculta: manda la visibilidad real de Nativo (appVisible). El
  // seguimiento sigue con el GPS de segundo plano.
  const alCambiarVista = () => {
    if (!appVisible()) { pararUbicacion(); return; }
    refrescarAhora();
    if (!$("vista-mapa").hidden) mostrarUbicacion();
  };
  document.addEventListener("visibilitychange", alCambiarVista);
  document.addEventListener("visibilidad-real", alCambiarVista);
}

/** Arranca la app: carga los datos en el Worker y restaura la consulta de la URL. */
async function iniciar() {
  const modulos = Math.round(performance.now()); // JS cargado (ms desde que se abre la página)
  conectar();
  ponerAhora();
  history.replaceState({ vista: "inicio", nivel: 0 }, "", location.hash);
  try {
    mensaje("Cargando datos…");
    await cliente.llamar("cargar", { base: new URL("datos/", location.href).href });
    estado.info = await cliente.llamar("info");
    // Arranque (pantalla "i"): ms desde que se abre la página hasta poder buscar y los pasos del
    // Worker (cuando acaben los sitios y el grafo peatonal, que siguen cargando)
    estado.arranque = { modulos, listo: Math.round(performance.now()), datos: null };
    cliente.llamar("arranque").then((d) => { estado.arranque.datos = d; }).catch(() => {});
    ponerOperadores(estado.info.operadores);
    $("btn-buscar").disabled = false;
    $("btn-buscar").textContent = "Buscar rutas";
    actualizarAcciones();
    // Datos viejos o a punto de acabar: el aviso en lugar de las fechas (caducidad.js)
    const aviso = avisoDatos(estado.info, fechaLocal(new Date()), formaDeUso(esNativo(), location.hostname));
    if (aviso) mensaje(aviso.texto, aviso.fuerte);
    else mensaje(`Horarios del ${fechaCorta(estado.info.rango.desde)} al ${fechaCorta(estado.info.rango.hasta)} ` +
      `(datos generados el ${fechaCorta(estado.info.generado)}).`);
    await activarSimulacion();
    await restaurarDesdeUrl();
    // Atajo "Ir a casa" de Android: el de la apertura y los que lleguen con la app abierta
    if (esNativo()) {
      alUsarAtajo(atenderAtajo);
      await atenderAtajo();
    }
    // El fondo del mapa se guarda en segundo plano la primera vez (si falla, se reintenta otro día)
    setTimeout(() => obtenerFondo().catch(() => {}), 3000);
    // App nativa, primer uso: explicar los ajustes de HyperOS
    if (esNativo() && !localStorage.getItem(CLAVE_AJUSTES)) abrirAjustesNativos();
  } catch (e) {
    mensaje(`No se pudieron cargar los datos: ${e.message}`, true);
    $("btn-buscar").textContent = "Sin datos";
  }
}

/**
 * Modo de simulación, SOLO DESARROLLO: con ?simular=<fichero.gpx> y la app servida en el PC con
 * `servir_app --desarrollo`, el GPS se sustituye por ese trayecto a x10 (o a &ritmo=N). En el uso normal no
 * existe el módulo (no se publica) ni se sirve en otra dirección que 127.0.0.1: no pasa nada.
 */
async function activarSimulacion() {
  const q = new URLSearchParams(location.search), nombre = q.get("simular");
  if (!nombre || !["127.0.0.1", "localhost"].includes(location.hostname)) return;
  try {
    const m = await import(new URL("../desarrollo/simulacion.js", import.meta.url).href);
    const fuente = await m.fuenteDeGpx(new URL(`../desarrollo/gpx/${encodeURIComponent(nombre)}`, import.meta.url).href,
      q.has("ritmo") ? Number(q.get("ritmo")) : undefined);
    usarFuenteSimulada(fuente);
    console.info(`Simulación del GPS con ${nombre} (x${fuente.velocidad})`);
  } catch (e) {
    console.warn("Simulación no disponible:", e.message);
  }
}

/**
 * Registra el Service Worker (funcionamiento sin conexión) y pide almacenamiento
 * persistente, para que Android no borre los datos guardados si le falta espacio.
 * Sin Service Worker (p. ej. sin HTTPS) la app funciona igual, pero solo con conexión.
 */
async function registrarSw() {
  // En la app nativa todo va dentro del APK: no hace falta (y el WebView no lo necesita)
  if (esNativo() || !("serviceWorker" in navigator)) return;
  try {
    await navigator.serviceWorker.register("sw.js", { updateViaCache: "none" });
    if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch (e) {
    console.warn("Service Worker no registrado:", e);
  }
}

iniciar();
registrarSw();
