// Vista de ruta en el mapa: recorrido de cada guagua con su color, un punto por parada, la
// subida, los trasbordos, la última bajada y el destino con marcas distintas, y caminos a pie.
// MapLibre GL + pmtiles copiadas en lib/ (sin CDN), cargadas al abrir el primer mapa. Su worker
// es un fichero propio (lib/maplibre-gl-worker.mjs): no necesita blob: en la CSP.
// El recorrido va DENTRO del mapa (WebGL), no en una capa encima: no se corta al arrastrar.
// Los textos de los datos se pasan SIEMPRE como nodos.

import { coloresDeRuta, textoSobre } from "./colores.js";
import { PRIORIDAD, bajoElDedo, encimaAutomatica, etiquetasDeRuta, iconoParadas, flechasDeLinea, flechasDeRuta, lineasDeRuta, marcasDeRuta, paradasDeRuta, puntosAndar, recorridoLineaGeojson, rocesDeRuta } from "./dibujo.js";
import { chipLinea, colorSeguro, duracion, el, icono, minutosCaminando, nodoHora, textoHora, trazoIcono } from "./dom.js";
import { crearEnRuta } from "./enruta.js";
import { claveRuta, cuentaSalida, fechaISO, motivoSinRecalcular, segundosDelDia } from "./seguimiento.js";
import { obtenerFondo } from "./fondo.js";
import { LIMITES_ISLA, fueraDeGranCanaria } from "./lugares.js";
import { crearCierreRumbo, hayQueRedibujar, rumboAMostrar, suavizar } from "./rumbo.js";
import { EXTRA, capaSitios, filtroFondoSinSitios, nombreTipo } from "./sitios.js";
import { seguirPosicion, seguirRumbo } from "./ubicacion.js";
import { temaOscuro } from "./tema.js";

const LIB = new URL("../lib/", import.meta.url).href;
const LIMITES = LIMITES_ISLA; // [oeste, sur], [este, norte]
const MARGEN = 0.15; // grados alrededor de la isla hasta donde se puede mover el mapa
const ZOOM_MAX = 17;
// Constantes de la app, no datos: MapLibre las inserta como HTML (saneado)
const ENLACE = (texto, url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${texto}</a>`;
const ATRIBUCION = `${ENLACE("MapLibre", "https://maplibre.org")} | © ${ENLACE("OpenStreetMap", "https://www.openstreetmap.org/copyright")} · ${ENLACE("Protomaps", "https://protomaps.com")}`;
const COLOR_TRASBORDO = "#ff8f00", COLOR_BAJADA = "#d50000", COLOR_META = "#202124";
// Etiquetas fijas: fondo, texto, borde e icono
const ETIQUETAS = {
  subida: { fondo: "#ffffff", texto: "#202124", borde: "#9aa0a6" },
  trasbordo: { fondo: "#ffb300", texto: "#202124", borde: "#b26a00", icono: "intercambiar" },
  bajada: { fondo: "#d50000", texto: "#ffffff", borde: "#9b0000" },
  destino: { fondo: "#d50000", texto: "#ffffff", borde: "#9b0000", icono: "bandera" },
  meta: { fondo: "#202124", texto: "#ffffff", borde: "#ffffff", icono: "bandera" },
};
// Radio total (con borde) del círculo de cada parada y tamaño de su obstáculo para las etiquetas
const RADIOS = { intermedia: 7, subida: 11, trasbordo: 15, bajada: 15, destino: 15, meta: 15 };
const ZOOM_COMPLETO = 14; // desde este zoom la etiqueta lleva la hora
const LETRA = 12, RELLENO = 6; // píxeles: letra de la etiqueta y aire hasta su borde
const VACIO = { type: "FeatureCollection", features: [] };
const HECHO = 0.35; // opacidad de lo ya recorrido (seguimiento en ruta)
/** Opacidad según la propiedad `prop` del seguimiento (hecho o pasada). */
const opacidad = (prop, normal = 1) => ["case", ["boolean", ["get", prop], false], HECHO * normal, normal];
const TEXTOS = { "AttributionControl.ToggleAttribution": "Mostrar u ocultar las fuentes", "Map.Title": "Mapa", "Popup.Close": "Cerrar" };

let gl = null, mapa = null, ventana = null, librerias = null;
let alTocarParada = () => {}, alElegirSitio = () => {}, alGuardarSitio = null, esFavorito = () => false, avisarEnMapa = () => {}, creacion = null, turno = 0;
// Tarjeta de parada (paradas de la red, desde ZOOM_PARADAS): ver usarAcciones()
let acciones = {};
const ESPACIO_ANDAR = 11; // px entre los círculos de un tramo andando (puntosAndar, al zoom de ese momento)
// Flechas del sentido sobre las líneas de guagua: una a mitad de camino entre cada 2 paradas
// (flechasEntreParadas), girada con su rumbo (la imagen apunta al este). Si a poco zoom choca con
// un círculo de parada (su hueco invisible se coloca antes) o con una etiqueta, no sale hasta
// acercar. Con symbol-placement "line" el choque con las paradas no era fiable.
const FLECHAS = { "icon-image": "flecha-linea", "icon-rotate": ["-", ["get", "rumbo"], 90], "icon-rotation-alignment": "map",
  "icon-allow-overlap": false, "icon-ignore-placement": true, "icon-padding": 0 };
const ZOOM_PARADAS = 15; // desde este zoom (de calle) se ven todas las paradas
const MAX_SALIDAS = 4;   // horas por línea y destino en la tarjeta
let dejarDeSeguir = null, ultimaPosicion = null, botonUbicacion = null, centrarAlLlegar = false;
// Cuándo se movió el mapa a mano por última vez (performance.now()): un aviso no lo mueve si fue hace poco
let gestoMs = -Infinity;
const GESTO_RECIENTE_MS = 30000;
// Seguimiento de la ruta a la vista (enruta.js) y lo que dibuja: {ruta, colores, marcas, corte, pasadas}
let enRuta = null, dibujoRuta = null;
// Viaje en curso ("Avisarme" activado): {enRuta, ruta, fecha}. Uno solo a la vez; sigue aunque se
// salga de la pantalla de la ruta o se abra otra, hasta que se llega, se cancela o acaba el día
let viaje = null, alCambiarViaje = () => {};

/**
 * Avisa de los cambios del viaje en curso (para el aviso fijo "Viaje en curso").
 * @param {function(object|null): void} f recibe viajeEnCurso() o null.
 */
export function alViaje(f) {
  alCambiarViaje = f;
}

/**
 * Viaje en curso, o null.
 * @returns {{ruta: object, fecha: string, linea: string, aLaVista: boolean}|null} aLaVista: si es la
 *   ruta que muestra ahora la pantalla del mapa.
 */
export function viajeEnCurso() {
  return viaje && { ruta: viaje.ruta, fecha: viaje.fecha, linea: viaje.enRuta.linea(), aLaVista: enRuta === viaje.enRuta };
}

/**
 * Un seguimiento pasa a estar en curso o deja de estarlo.
 * @param {object} e el seguimiento (crearEnRuta).
 * @param {boolean} si en curso.
 * @param {object} ruta su ruta (para reabrirla).
 * @param {string} fecha fecha de la consulta.
 */
function cambiarViaje(e, si, ruta, fecha) {
  if (si) {
    if (viaje && viaje.enRuta !== e) viaje.enRuta.parar(); // solo un viaje a la vez
    viaje = { enRuta: e, ruta, fecha };
  } else if (viaje?.enRuta === e) {
    viaje = null;
  }
  alCambiarViaje(viajeEnCurso());
}

/**
 * Posición nueva del GPS del mapa: para la ruta a la vista y, si es otra, para el viaje en curso.
 * @param {object} p posición.
 */
function darPosicion(p) {
  enRuta?.posicion(p);
  if (viaje && viaje.enRuta !== enRuta) viaje.enRuta.posicion(p);
}
// Filtro original de la capa "pois" del fondo y nombres de los sitios propios (para no pintarlos 2 veces)
let filtroPois = null, fondoOculto = [];
// Rumbo del cono: última lectura del sensor, rumbo suavizado y el que está dibujado
let dejarDeGirar = null, sensor = null, rumboSuave = null, rumboDibujado = null, msDibujado = 0;
// Sin lecturas durante 500 ms: se dibuja el último rumbo aunque cambie menos de 2 grados
const cierreRumbo = crearCierreRumbo((r) => {
  if (rumboDibujado === r) return;
  rumboSuave = r;
  pintarPosicion();
});

/**
 * Carga un script propio de lib/.
 * @param {string} nombre fichero.
 * @returns {Promise<void>}
 */
function cargarScript(nombre) {
  return new Promise((ok, mal) => {
    const s = document.createElement("script");
    s.src = LIB + nombre;
    s.onload = () => ok();
    s.onerror = () => mal(new Error(`No se pudo cargar ${nombre}`));
    document.head.append(s);
  });
}

/**
 * Tiempos de la primera vez que se abre el mapa (ms), para la pantalla "i": librerías (MapLibre,
 * pmtiles y basemaps), estilo (mapa creado y listo para dibujar), fondo_leido (el .pmtiles ya
 * leído, o guardado antes en memoria) y fondo (puesto), contados desde que se empieza a cargar.
 */
const tiemposMapa = { librerias: null, estilo: null, fondo_leido: null, fondo: null };
let inicioMapa = null;

/**
 * Tiempos de la primera apertura del mapa (null en los pasos que aún no han pasado).
 * @returns {{librerias: number|null, estilo: number|null, fondo_leido: number|null, fondo: number|null}}
 */
export function arranqueMapa() {
  return { ...tiemposMapa };
}

/**
 * Apunta un paso de la primera apertura del mapa (solo la primera vez de cada uno).
 * @param {"librerias"|"estilo"|"fondo_leido"|"fondo"} paso
 */
function apuntarMapa(paso) {
  if (inicioMapa !== null && tiemposMapa[paso] === null) tiemposMapa[paso] = Math.round(performance.now() - inicioMapa);
}

/** Carga las librerías del mapa, una sola vez. */
function cargarLibrerias() {
  inicioMapa ??= performance.now();
  librerias ??= (async () => {
    [gl] = await Promise.all([import("../lib/maplibre-gl.mjs"), cargarScript("pmtiles.js"), cargarScript("basemaps.js")]);
    apuntarMapa("librerias");
  })().catch((e) => { librerias = null; throw e; });
  return librerias;
}

/**
 * Olvida el mapa creado (al cambiar de tema: su estilo se elige al crearlo). El siguiente
 * mostrarRuta() lo crea de nuevo, con el tema nuevo.
 * @returns {{camara: object, gps: boolean, posicion: object|null}|null} lo que se ve, para
 *   dejarlo igual en el mapa nuevo (acciones.restaurar de mostrarRuta); null si no había mapa.
 */
export function olvidarMapa() {
  if (!mapa) return null;
  const c = mapa.getCenter();
  const antes = { camara: { center: [c.lng, c.lat], zoom: mapa.getZoom(), bearing: mapa.getBearing() },
    gps: !!dejarDeSeguir, posicion: ultimaPosicion };
  pararUbicacion();
  ventana?.remove();
  ventana = null;
  const cont = mapa.getContainer();
  mapa.remove();
  mapa = null;
  creacion = null;
  cont.replaceChildren(); // también los botones de posición y brújula
  return antes;
}

/** Mapa creado, o null (solo para las pruebas de app/herramientas/). */
export function mapaActual() {
  return mapa;
}

/**
 * Posiciones que prueba una etiqueta alrededor de su círculo: 8 lados y, si no cabe, los
 * mismos algo más lejos. Distancias en "em" (1 em = LETRA píxeles).
 * @param {number} radio radio del círculo, en píxeles.
 * @returns {Array} valor de text-variable-anchor-offset.
 */
function ladosDeEtiqueta(radio) {
  const lados = [];
  for (const px of [radio + RELLENO + 2, radio + RELLENO + 16]) {
    const d = px / LETRA, c = 0.8;
    lados.push("left", [d, 0], "right", [-d, 0], "top", [0, d], "bottom", [0, -d],
      "top-left", [c, d], "top-right", [-c, d], "bottom-left", [c, -d], "bottom-right", [-c, -d]);
  }
  return lados;
}

/**
 * Texto de las etiquetas con su icono y su "≈" como imágenes en línea: la letra del mapa no
 * trae el signo "≈".
 * @param {string} cual "corto" (de lejos) | "completo" (con la hora).
 * @returns {Array} expresión de MapLibre.
 */
function textoEtiqueta(cual) {
  const imagen = (prefijo, cond) => ["image", ["case", cond, ["concat", prefijo, ["get", "tipo"]], "nada"]];
  const centro = { "vertical-align": "center" };
  const icono = [imagen("icono-", ["get", "conIcono"]), centro];
  if (cual === "corto") return ["format", ...icono, ["get", "corto"], {}];
  return ["format", ...icono, ["get", "antes"], {}, imagen("aprox-", ["get", "aprox"]), centro, ["get", "despues"], {}];
}

/**
 * Capas del recorrido de una línea (tarjeta de parada), de abajo arriba: borde, línea (lo
 * anterior a la parada, más tenue), flechas del sentido y paradas.
 * @param {boolean} oscuro tema oscuro.
 * @returns {object[]} capas de MapLibre (con sus fuentes "linea-vista" y "linea-vista-paradas").
 */
function capasLinea(oscuro) {
  const tenue = (normal) => ["case", ["boolean", ["get", "antes"], false], normal * 0.35, normal];
  const redonda = { "line-join": "round", "line-cap": "round" };
  return [
    { id: "linea-vista-borde", type: "line", source: "linea-vista", layout: redonda,
      paint: { "line-width": 8, "line-color": oscuro ? "#ffffff" : "#202124", "line-opacity": tenue(oscuro ? 0.85 : 0.75) } },
    { id: "linea-vista", type: "line", source: "linea-vista", layout: redonda,
      paint: { "line-width": 5, "line-color": ["get", "color"], "line-opacity": tenue(1) } },
    { id: "linea-vista-flechas", type: "symbol", source: "linea-vista-flechas", layout: FLECHAS },
    { id: "linea-vista-paradas", type: "circle", source: "linea-vista-paradas",
      paint: { "circle-radius": ["match", ["get", "tipo"], "aqui", 8, 4], "circle-color": "#ffffff",
        "circle-stroke-width": ["match", ["get", "tipo"], "aqui", 4, 2], "circle-stroke-color": ["get", "color"],
        "circle-opacity": tenue(1), "circle-stroke-opacity": tenue(1) } },
    // Invisible, encima de las flechas (se coloca antes): sitio de cada parada, sin flechas encima
    { id: "linea-vista-huecos", type: "symbol", source: "linea-vista-paradas",
      layout: { "icon-image": ["match", ["get", "tipo"], "aqui", "hueco-subida", "hueco-intermedia"], "icon-overlap": "always", "icon-padding": 0 } },
  ];
}

/**
 * Capas propias de la ruta, de abajo arriba.
 * @param {boolean} oscuro tema oscuro.
 * @returns {object[]} capas de MapLibre.
 */
function capasRuta(oscuro) {
  // Si 2 guaguas de la ruta se pisan (trasbordo por la misma calle), la anterior va encima: es
  // la que se coge antes y en la que hay que ver dónde bajarse. Lo ya recorrido del seguimiento
  // (hecho), debajo de todo: así, tras el trasbordo, la siguiente queda encima. La elegida con el
  // botón de los roces (arriba), encima de todo, aunque ya se haya recorrido
  const ENCIMA = ["case", ["boolean", ["get", "arriba"], false], 200,
    ["boolean", ["get", "hecho"], false], 0, ["-", 100, ["get", "tramo"]]];
  const redonda = { "line-join": "round", "line-cap": "round" };
  const tipo = (...t) => ["in", ["get", "tipo"], ["literal", t]];
  const porTipo = (subida, bajada, intermedia) => ["match", ["get", "tipo"], "subida", subida, "intermedia", intermedia, bajada];
  return [
    { id: "ruta-borde", type: "line", source: "ruta", filter: tipo("guagua"), layout: { ...redonda, "line-sort-key": ENCIMA },
      paint: { "line-width": 9, "line-color": oscuro ? "#ffffff" : "#202124", "line-opacity": opacidad("hecho", oscuro ? 0.85 : 0.75) } },
    { id: "ruta-guagua", type: "line", source: "ruta", filter: tipo("guagua"), layout: { ...redonda, "line-sort-key": ENCIMA },
      paint: { "line-width": 6, "line-color": ["get", "color"], "line-opacity": opacidad("hecho") } },
    { id: "ruta-recta", type: "line", source: "ruta", filter: tipo("recta"), layout: { "line-join": "round", "line-sort-key": ENCIMA },
      paint: { "line-width": 5, "line-color": ["get", "color"], "line-dasharray": [2, 1.6], "line-opacity": opacidad("hecho") } },
    // Andando: círculos de verdad a lo largo del camino (con line-dasharray, los "puntos" son
    // trazos con los extremos redondeados y no salen redondos), calculados en puntosAndar()
    { id: "ruta-andar", type: "symbol", source: "ruta-andar",
      layout: { "icon-image": "punto-andar", "icon-allow-overlap": true, "icon-ignore-placement": true },
      paint: { "icon-opacity": opacidad("hecho") } },
    // Sentido de cada guagua (también en sus trozos en línea recta)
    { id: "ruta-flechas", type: "symbol", source: "ruta-flechas", layout: FLECHAS,
      paint: { "icon-opacity": opacidad("hecho") } },
    // Tu posición: círculo de precisión (metros a píxeles: se dobla en cada zoom; 60,7 px/m a zoom 22 en esta latitud)
    { id: "posicion-margen", type: "circle", source: "posicion",
      paint: { "circle-color": "#1a73e8", "circle-opacity": 0.15, "circle-stroke-width": 1, "circle-stroke-color": "#1a73e8", "circle-stroke-opacity": 0.4,
        "circle-radius": ["interpolate", ["exponential", 2], ["zoom"], 0, 0, 22, ["*", 60.7, ["get", "precision"]]] } },
    // Hacia dónde apunta el móvil: abanico girado con el mapa (rotationAlignment "map"), así
    // apunta al rumbo real aunque el mapa estuviera girado
    { id: "posicion-cono", type: "symbol", source: "posicion", filter: ["has", "rumbo"],
      layout: { "icon-image": "cono", "icon-rotate": ["get", "rumbo"], "icon-rotation-alignment": "map",
        "icon-allow-overlap": true, "icon-ignore-placement": true } },
    { id: "ruta-paradas", type: "circle", source: "paradas",
      // Orden de pintado: intermedias, subidas y, encima de todo, las bajadas; a igual tipo, como
      // las líneas (ENCIMA): la guagua anterior encima de la siguiente, y lo ya pasado debajo
      layout: { "circle-sort-key": ["+", ["*", porTipo(1, 2, 0), 100],
        ["case", ["boolean", ["get", "arriba"], false], 90,
          ["boolean", ["get", "pasada"], false], 0, ["-", 50, ["coalesce", ["get", "tramo"], 0]]]] },
      paint: { "circle-radius": porTipo(8, 10, 4), "circle-color": "#ffffff", "circle-stroke-width": porTipo(3, 5, 3),
        "circle-opacity": opacidad("pasada"), "circle-stroke-opacity": opacidad("pasada"),
        "circle-stroke-color": ["match", ["get", "tipo"], "trasbordo", COLOR_TRASBORDO, ["bajada", "destino"], COLOR_BAJADA, "meta", COLOR_META, ["get", "color"]] } },
    { id: "posicion-punto", type: "circle", source: "posicion",
      paint: { "circle-radius": 8, "circle-color": "#1a73e8", "circle-stroke-width": 3, "circle-stroke-color": "#ffffff" } },
    // Si 2 etiquetas chocan se queda la más prioritaria; la otra reaparece al acercar. La etiqueta
    // prueba los 8 lados del círculo (cerca y algo más lejos). El choque lo decide el texto con su
    // relleno; el fondo (icon-text-fit) lo sigue sin contar 2 veces.
    { id: "ruta-etiquetas", type: "symbol", source: "etiquetas",
      layout: { "symbol-sort-key": ["get", "prioridad"], "text-font": ["Noto Sans Medium"], "text-size": LETRA,
        "text-justify": "left", "text-max-width": 40, "text-padding": RELLENO + 1, "text-line-height": 1.25,
        "text-variable-anchor-offset": ["match", ["get", "tipo"], "subida", ["literal", ladosDeEtiqueta(RADIOS.subida)], ["literal", ladosDeEtiqueta(RADIOS.destino)]],
        "text-field": ["step", ["zoom"], textoEtiqueta("corto"), ZOOM_COMPLETO, textoEtiqueta("completo")],
        "icon-image": ["concat", "fondo-", ["get", "tipo"]], "icon-text-fit": "both", "icon-text-fit-padding": [RELLENO - 2, RELLENO, RELLENO - 2, RELLENO],
        "icon-overlap": "always", "icon-ignore-placement": true },
      paint: { "text-color": ["match", ["get", "tipo"], ...Object.entries(ETIQUETAS).flatMap(([t, e]) => [t, e.texto]), "#000000"] } },
    // Invisible: cada círculo ocupa su sitio. Va arriba del todo porque las capas de arriba se
    // colocan antes, así que ninguna etiqueta puede ponerse encima de un círculo.
    { id: "ruta-obstaculos", type: "symbol", source: "paradas",
      layout: { "icon-image": ["concat", "hueco-", ["get", "tipo"]], "icon-overlap": "always", "icon-padding": 0 } },
  ];
}

/**
 * Pone el fondo (teselas vectoriales en memoria) debajo de la ruta, salvo que mientras se lee
 * se haya cambiado de mapa (cambio de tema: olvidarMapa()).
 * @param {object} m mapa que lo ha pedido.
 * @param {File} fichero PMTiles guardado en el móvil.
 * @param {string} tema "light" | "dark".
 */
async function ponerFondo(m, fichero, tema) {
  const { pmtiles, basemaps } = globalThis;
  // Entero en memoria (~15 MB): cada tesela es una copia de memoria, sin leer del disco
  const datos = await fichero.arrayBuffer();
  if (mapa !== m) return;
  const protocolo = new pmtiles.Protocol();
  protocolo.add(new pmtiles.PMTiles({ getKey: () => "fondo", getBytes: async (desde, n) => ({ data: datos.slice(desde, desde + n) }) }));
  gl.addProtocol("pmtiles", protocolo.tile);
  m.addSource("fondo", { type: "vector", tiles: ["pmtiles://fondo/{z}/{x}/{y}"], minzoom: 0, maxzoom: 15, bounds: LIMITES.flat() });
  // Debajo de los sitios propios (capa "sitios"), que van debajo de la ruta. Sin los sitios del
  // fondo que ya dibuja la capa propia (sitios.js), para que no salgan 2 veces.
  for (const c of basemaps.layers("fondo", basemaps.namedFlavor(tema), { lang: "es" })) {
    if (c.id === "pois") {
      filtroPois = c.filter;
      c.filter = filtroFondoSinSitios(c.filter, fondoOculto);
    }
    if (c.id !== "background") m.addLayer(c, "sitios");
  }
}

/**
 * Crea el mapa (una sola vez) y lo deja listo para dibujar; el fondo llega después.
 * @param {HTMLElement} cont contenedor.
 * @param {function(string): void} avisar muestra un aviso ("" lo quita).
 */
async function crearMapa(cont, avisar) {
  // Estilo del fondo: el oscuro o el claro de Protomaps, según el tema de la app (tema.js)
  const oscuro = temaOscuro(), tema = oscuro ? "dark" : "light";
  const m = new gl.Map({
    container: cont, attributionControl: false, locale: TEXTOS,
    style: { version: 8, glyphs: `${LIB}fuentes/{fontstack}/{range}.pbf`, sprite: `${LIB}iconos-mapa/${tema}`, sources: {},
      layers: [{ id: "background", type: "background", paint: { "background-color": globalThis.basemaps.namedFlavor(tema).background } }] },
    bounds: LIMITES, minZoom: 8, maxZoom: ZOOM_MAX, renderWorldCopies: false,
    maxBounds: [[LIMITES[0][0] - MARGEN, LIMITES[0][1] - MARGEN], [LIMITES[1][0] + MARGEN, LIMITES[1][1] + MARGEN]],
    // Giro con 2 dedos sí (touchZoomRotate); inclinación no (el cono y las etiquetas van planos)
    dragRotate: false, pitchWithRotate: false, touchPitch: false,
    // Fluidez: como mucho 2 píxeles por punto, y teselas ya dibujadas en memoria
    pixelRatio: Math.min(2, globalThis.devicePixelRatio || 1), maxTileCacheSize: 150, refreshExpiredTiles: false, fadeDuration: 100,
  });
  // Iconos que no trae la hoja (p. ej. "townhall"): transparente, y queda solo el nombre
  m.setMissingStyleImageResolver((id) => { if (!m.hasImage(id)) m.addImage(id, { width: 1, height: 1, data: new Uint8Array(4) }); });
  botonUbicacion = el("button", { clase: "mapa-ubicacion", attrs: { type: "button", "aria-label": "Centrar el mapa en mi posición", "aria-pressed": "false" } }, [icono("ubicacion")]);
  botonUbicacion.addEventListener("click", () => verUbicacion(avisar));
  avisarEnMapa = avisar;
  cont.append(botonUbicacion);
  // Brújula: solo con el mapa girado; la aguja apunta al norte y al tocarla vuelve al norte
  const brujula = el("button", { clase: "mapa-brujula", attrs: { type: "button", "aria-label": "Volver a poner el norte arriba", hidden: "" } }, [icono("brujula")]);
  brujula.addEventListener("click", () => m.easeTo({ bearing: 0, duration: 300 }));
  const girar = () => {
    const b = m.getBearing();
    brujula.hidden = Math.abs(b) < 0.5;
    brujula.firstChild.style.transform = `rotate(${-b}deg)`; // CSSOM: no es un estilo en línea para la CSP
  };
  // Movimientos del usuario (los de la app no traen originalEvent)
  for (const ev of ["dragstart", "zoomstart", "rotatestart", "pitchstart"]) m.on(ev, (e) => { if (e.originalEvent) gestoMs = performance.now(); });
  m.on("rotate", girar);
  // Círculos andando: a su distancia en píxeles con el zoom nuevo
  m.on("zoomend", () => { if (lineasAndar.features.length && Math.abs(m.getZoom() - zoomAndar) > 0.01) pintarAndar(); });
  m.on("rotateend", () => { if (Math.abs(m.getBearing()) < 0.5 && m.getBearing() !== 0) m.setBearing(0); girar(); });
  cont.append(brujula);
  m.keyboard.disableRotation();
  // compact: false = siempre desplegada (la compacta se pliega al arrastrar)
  m.addControl(new gl.AttributionControl({ compact: false, customAttribution: ATRIBUCION }), "bottom-right");
  await new Promise((ok) => { m.once("style.load", ok); });
  apuntarMapa("estilo");
  for (const id of ["ruta", "paradas", "etiquetas", "posicion"]) m.addSource(id, { type: "geojson", data: VACIO, maxzoom: 14, tolerance: 0.2 });
  m.addSource("ruta-flechas", { type: "geojson", data: VACIO });
  m.addSource("ruta-andar", { type: "geojson", data: VACIO });
  ponerImagenes(m, oscuro);
  for (const c of capasRuta(oscuro)) m.addLayer(c);
  // Sitios propios (hospitales, centros comerciales...: sitios.js), con el estilo de los del fondo
  m.addSource("sitios", { type: "geojson", data: VACIO });
  const pois = globalThis.basemaps.layers("fondo", globalThis.basemaps.namedFlavor(tema), { lang: "es" }).find((c) => c.id === "pois");
  m.addLayer(capaSitios(pois, oscuro), "ruta-borde");
  // Todas las paradas de la red, solo desde un zoom de calle y bajo la ruta. Los datos (unas pocas
  // miles de paradas) se piden una vez; MapLibre solo pinta las de la zona visible
  m.addSource("paradas-todas", { type: "geojson", data: VACIO });
  m.addSource("linea-vista", { type: "geojson", data: VACIO });
  m.addSource("linea-vista-paradas", { type: "geojson", data: VACIO });
  m.addSource("linea-vista-flechas", { type: "geojson", data: VACIO });
  m.addLayer({ id: "paradas-todas", type: "symbol", source: "paradas-todas", minzoom: ZOOM_PARADAS,
    // Icono de parada (ponerImagenes), algo más grande al acercar; siempre visible, sin tapar etiquetas
    layout: { "icon-image": "parada-red", "icon-size": ["interpolate", ["linear"], ["zoom"], ZOOM_PARADAS, 0.8, 18, 1.15],
      "icon-allow-overlap": true, "icon-ignore-placement": true } }, "ruta-borde");
  (acciones.paradas?.() ?? Promise.resolve(VACIO)).then((g) => m.getSource("paradas-todas")?.setData(g)).catch(() => {});
  // Recorrido de una línea pedido desde la tarjeta de parada (verLinea): se ha pedido para verlo,
  // así que va encima de las líneas de la ruta, pero bajo sus paradas, etiquetas y la posición
  for (const c of capasLinea(oscuro)) m.addLayer(c, "posicion-margen");
  pedirSitios().then((g) => {
    m.getSource("sitios").setData(g);
    fondoOculto = Array.isArray(g.fondo_oculto) ? g.fondo_oculto : [];
    // Si el fondo llegó antes que los sitios, se le quitan ahora
    if (m.getLayer("pois")) m.setFilter("pois", filtroFondoSinSitios(filtroPois, fondoOculto));
  }).catch(() => {});
  m.on("click", (ev) => {
    const { x, y } = ev.point, r = 10; // margen para el dedo
    const f = m.queryRenderedFeatures([[x - r, y - r], [x + r, y + r]], { layers: ["ruta-paradas"] })[0];
    if (f) {
      if (f.properties.tipo !== "meta") alTocarParada(f.properties.tramo, f.properties.parada);
      return;
    }
    // Sitios y paradas de la red bajo el dedo: uno solo, se abre; varios pegados (una cafetería
    // junto a una parada), se elige en una ventana, del más cercano al más lejano
    const capas = ["sitios", "pois"].filter((c) => m.getLayer(c)); // "pois", cuando llega el fondo
    const caja = [[x - DEDO_PX, y - DEDO_PX], [x + DEDO_PX, y + DEDO_PX]];
    const sitios = m.queryRenderedFeatures(caja, { layers: capas }).filter((q) => q.properties.name && q.geometry.type === "Point");
    const distancia = (q) => { const p = m.project(q.geometry.coordinates); return Math.hypot(p.x - x, p.y - y); };
    const opciones = bajoElDedo(sitios, m.queryRenderedFeatures(caja, { layers: ["paradas-todas"] }), distancia, 4);
    if (opciones.length === 1) abrirOpcion(opciones[0]);
    else if (opciones.length) abrirEleccion(opciones, ev.lngLat, y);
  });
  mapa = m;
  /** Avisa solo si este mapa sigue siendo el que se ve: el aviso es el mismo para todos. */
  const avisarSiSigue = (t) => { if (mapa === m) avisar(t); };
  avisar("Cargando el fondo del mapa…");
  obtenerFondo().then(async (f) => {
    if (mapa !== m) return;
    if (!f) { avisar("No hay fondo de mapa publicado: se muestra solo la ruta."); return; }
    apuntarMapa("fondo_leido");
    await ponerFondo(m, f, tema);
    if (mapa !== m) return;
    apuntarMapa("fondo");
    avisar("");
  }).catch(() => avisarSiSigue("El fondo del mapa aún no está en el móvil: se descargará al abrir la app con conexión. La ruta se ve igual."));
}

/** Margen para el dedo al buscar sitios y paradas tocados (px a cada lado). */
const DEDO_PX = 12;

/**
 * Abre la ventana de lo elegido bajo el dedo (bajoElDedo).
 * @param {{tipo: string, f: object, ids?: string[]}} o opción.
 */
function abrirOpcion(o) {
  if (o.tipo === "parada") abrirParadaRed(o.f, o.ids);
  else abrirSitio(o.f);
}

/**
 * Ventana "¿Cuál?" para elegir entre sitios y paradas pegados: una fila por opción, con su icono,
 * su nombre y si es una parada o qué sitio es. Tocar una abre su ventana de siempre.
 * Se abre hacia el lado del toque con más sitio, y con ese alto como mucho (con scroll): así no
 * se sale del mapa.
 * @param {object[]} opciones resultado de bajoElDedo() (2 o más).
 * @param {object} lngLat punto tocado.
 * @param {number} y píxeles del toque desde arriba del mapa.
 */
function abrirEleccion(opciones, lngLat, y) {
  const filas = opciones.map((o) => {
    const tipo = o.tipo === "parada" ? "Parada" : nombreTipo(o.f.properties.kind);
    const b = el("button", { clase: "eleccion-fila", attrs: { type: "button" } }, [
      icono(o.tipo === "parada" ? "guagua" : "ubicacion"),
      el("span", { clase: "eleccion-texto" }, [el("b", { texto: o.nombre }), tipo ? el("span", { clase: "sitio-tipo", texto: tipo }) : null]),
    ]);
    b.addEventListener("click", () => { ventana?.remove(); abrirOpcion(o); });
    return b;
  });
  const alto = mapa.getContainer().clientHeight, arriba = y > alto / 2;
  const caja = el("div", { clase: "sitio eleccion" }, [el("div", { clase: "sitio-tipo", texto: "¿Cuál?" }), ...filas]);
  caja.style.maxHeight = `${Math.max(100, Math.round((arriba ? y : alto - y) - 50))}px`; // 50: flecha, márgenes y borde
  ventana?.remove();
  ventana = new gl.Popup({ offset: 10, maxWidth: "300px", anchor: arriba ? "bottom" : "top" }).setLngLat(lngLat).setDOMContent(caja).addTo(mapa);
}

/**
 * Ventana de un sitio del fondo, con los botones para usarlo como origen o destino.
 * @param {object} f elemento de la capa "pois".
 */
function abrirSitio(f) {
  const [lon, lat] = f.geometry.coordinates, nombre = f.properties["name:es"] ?? f.properties.name;
  const sitio = { lat: Number(lat.toFixed(5)), lon: Number(lon.toFixed(5)), nombre };
  const tipo = nombreTipo(f.properties.kind);
  let guardar = null;
  if (alGuardarSitio) {
    // Solo la estrella: vacía para guardarlo, llena si ya es un favorito
    const ya = esFavorito(sitio);
    guardar = el("button", { clase: "icono-btn estrella-fav", attrs: { type: "button", "aria-pressed": String(ya),
      "aria-label": ya ? "Guardado en favoritos" : "Guardar en favoritos" } }, [icono(ya ? "estrella" : "estrella_borde")]);
    guardar.addEventListener("click", () => { ventana?.remove(); alGuardarSitio({ ...sitio, tipo: f.properties.kind }); });
  }
  ventana?.remove();
  ventana = new gl.Popup({ offset: 14 }).setLngLat([lon, lat]).setDOMContent(el("div", { clase: "sitio" }, [
    el("div", { clase: "sitio-cabecera" }, [el("b", { clase: "sitio-nombre", texto: nombre }), guardar]),
    tipo ? el("div", { clase: "sitio-tipo", texto: tipo }) : null,
    botonesLugar((campo) => alElegirSitio(campo, sitio)),
  ])).addTo(mapa);
}

/**
 * Fila de las ventanas de sitio y de parada: "Salir de aquí" e "Ir aquí", uno al lado del otro,
 * con icono (el texto completo, en aria-label).
 * @param {function(string): void} elegir recibe "origen" o "destino".
 * @returns {HTMLElement}
 */
function botonesLugar(elegir) {
  const boton = (corto, largo, ico, campo) => {
    const b = el("button", { clase: "secundario", attrs: { type: "button", "aria-label": largo, title: largo } }, [icono(ico), corto]);
    b.addEventListener("click", () => { ventana?.remove(); elegir(campo); });
    return b;
  };
  return el("div", { clase: "sitio-botones" }, [boton("Salir de aquí", "Salir desde aquí", "ubicacion", "origen"),
    boton("Ir aquí", "Ir hasta aquí", "bandera", "destino")]);
}

/**
 * Tarjeta de una parada de la red: nombre, líneas, próximas salidas (horas teóricas de las 2 horas
 * siguientes, del Worker) y los botones para usarla como origen o destino o guardarla.
 * Todo con nodos de texto, nunca HTML: los nombres vienen de los datos.
 * @param {object} f elemento de la capa "paradas-todas" ({id, nombre}).
 * @param {string[]} ids stop_id de esa parada y de las que están en su mismo punto con su nombre.
 */
function abrirParadaRed(f, ids) {
  const [lon, lat] = f.geometry.coordinates, { nombre } = f.properties;
  const parada = { ids, nombre };
  let guardar = null;
  if (acciones.guardarParada) {
    const ya = !!acciones.esParadaFavorita?.(parada);
    guardar = el("button", { clase: "icono-btn estrella-fav", attrs: { type: "button", "aria-pressed": String(ya),
      "aria-label": ya ? "Guardada en favoritos" : "Guardar en favoritos" } }, [icono(ya ? "estrella" : "estrella_borde")]);
    guardar.addEventListener("click", () => { ventana?.remove(); acciones.guardarParada(parada); });
  }
  const lineas = el("div", { clase: "parada-lineas" });
  const salidas = el("div", { clase: "parada-salidas", attrs: { "aria-live": "polite" } }, [el("p", { clase: "nota", texto: "Buscando las próximas salidas…" })]);
  ventana?.remove();
  // La tarjeta es alta (con ruta, el mapa ocupa media pantalla): siempre por encima de la parada,
  // con la parada llevada cerca del borde de abajo, y las salidas con el alto que quede
  const altoMapa = mapa.getContainer().clientHeight;
  salidas.style.maxHeight = `${Math.max(90, Math.round(altoMapa * 0.85 - 190))}px`;
  mapa.easeTo({ center: [lon, lat], offset: [0, Math.round(altoMapa * 0.38)], duration: 300 });
  const mia = ventana = new gl.Popup({ offset: 10, maxWidth: "320px", anchor: "bottom" }).setLngLat([lon, lat]).setDOMContent(el("div", { clase: "sitio parada-red" }, [
    el("div", { clase: "sitio-cabecera" }, [el("b", { clase: "sitio-nombre", texto: nombre }), guardar]),
    lineas, salidas,
    botonesLugar((campo) => acciones.elegirParada?.(campo, parada)),
  ])).addTo(mapa);
  if (!acciones.salidas) { salidas.replaceChildren(); return; }
  acciones.salidas(ids).then((r) => {
    if (ventana !== mia) return; // ya se ha cerrado o abierto otra
    // Tocar una línea dibuja su recorrido (las de arriba, todos; las de una fila, hacia su destino)
    const ver = acciones.recorridoLinea ? (l, destino) => () => verLinea(l, ids, destino, r) : null;
    lineas.replaceChildren(...r.lineas.map((l) => chipLinea(l, ver?.(l, null))));
    salidas.replaceChildren(...filasSalidas(r, ver));
  }).catch((e) => salidas.replaceChildren(el("p", { clase: "nota", texto: `No se pudieron calcular las salidas: ${e.message}` })));
}

/**
 * Dibuja el recorrido de una línea que pasa por la parada de la tarjeta: cierra la tarjeta,
 * encuadra lo que queda desde la parada y pone el aviso "Línea N → destino" con su "Quitar".
 * @param {object} l línea (lineaVista).
 * @param {string[]} ids paradas de la tarjeta.
 * @param {string|null} destino solo hacia este destino (fila de salidas), o null (todos).
 * @param {object|null} [salidas] resultado de proximasSalidas() de la tarjeta: sus próximas horas
 *   de esa línea (y destino) van en la franja.
 */
async function verLinea(l, ids, destino, salidas = null) {
  const m = mapa;
  ventana?.remove();
  let recs;
  try {
    recs = await acciones.recorridoLinea(l.indice, ids, destino);
  } catch (e) {
    avisoLinea(null, `No se pudo dibujar la línea ${l.nombre}: ${e.message}`);
    return;
  }
  if (m !== mapa || !recs.length) return;
  const { lineas, paradas } = recorridoLineaGeojson(recs, colorSeguro(l.color, "#5f6368"));
  m.getSource("linea-vista")?.setData(lineas);
  m.getSource("linea-vista-paradas")?.setData(paradas);
  m.getSource("linea-vista-flechas")?.setData(flechasDeLinea(recs));
  const caja = new gl.LngLatBounds();
  for (const f of lineas.features) if (!f.properties.antes) for (const c of f.geometry.coordinates) caja.extend(c);
  if (!caja.isEmpty()) m.fitBounds(caja, { padding: 50, maxZoom: 16, duration: 400 });
  const destinos = [...new Set(recs.map((r) => r.destino))].join(" / ");
  // Próximas salidas de la línea (hacia ese destino, si se ha tocado una fila), en orden
  const horas = (salidas?.grupos ?? []).filter((g) => g.linea.indice === l.indice && (!destino || g.destino === destino))
    .flatMap((g) => g.salidas).sort((a, b) => a.hora - b.hora);
  avisoLinea(l, `→ ${destinos}`, horas);
}

/**
 * Pone (o quita, con texto vacío) la franja del recorrido de una línea, bajo el mapa.
 * @param {object|null} l línea (para su etiqueta de color), o null.
 * @param {string} texto texto ("→ destino" o un error).
 * @param {Array<{hora: number, estimada: boolean}>} [horas] próximas salidas (segundos desde las
 *   00:00 de hoy, en orden): van aparte, sin recortar (el destino se corta si no cabe), las 3
 *   primeras que no han pasado; cada 30 s quita las pasadas.
 */
function avisoLinea(l, texto, horas = []) {
  const vista = mapa?.getContainer().parentElement;
  vista?.querySelector(".mapa-linea")?.remove();
  if (!vista || !texto) return;
  const quitar = el("button", { clase: "icono-btn", attrs: { type: "button", "aria-label": "Quitar el recorrido de la línea", title: "Quitar" } }, [icono("cerrar")]);
  quitar.addEventListener("click", quitarLinea);
  const enHoras = el("span", { clase: "mapa-linea-horas" });
  const franja = el("div", { clase: "mapa-linea", attrs: { role: "status" } },
    [l ? chipLinea(l) : null, el("span", { clase: "mapa-linea-texto", texto }), enHoras, quitar]);
  vista.querySelector(".mapa")?.after(franja);
  if (!horas.length) return;
  // Las horas son del día en que se ha tocado la parada, también si la franja sigue ahí pasada la medianoche
  const fecha = fechaISO();
  const pintar = () => {
    if (!franja.isConnected) { clearInterval(reloj); return; }
    const ahora = segundosDelDia(fecha, Date.now());
    const quedan = horas.filter((x) => x.hora >= ahora - 30).slice(0, 3).map((x) => textoHora(x.hora, x.estimada));
    enHoras.textContent = quedan.length ? `· ${quedan.join(", ")}` : "";
  };
  const reloj = setInterval(pintar, 30000);
  pintar();
}

/** Quita el recorrido de una línea del mapa y su franja. */
function quitarLinea() {
  for (const id of ["linea-vista", "linea-vista-paradas", "linea-vista-flechas"]) mapa?.getSource(id)?.setData(VACIO);
  avisoLinea(null, "");
}

/**
 * Filas de la tarjeta de parada: por línea y destino, las primeras horas; y la nota de que son
 * horas teóricas.
 * @param {object} r resultado de proximasSalidas() (salidas.js).
 * @param {?function(object, string): function(): void} [ver] acción de tocar la línea de una
 *   fila (ver su recorrido hacia ese destino), o null.
 * @returns {HTMLElement[]}
 */
function filasSalidas(r, ver = null) {
  if (r.sin_datos) return [el("p", { clase: "nota", texto: "Hoy está fuera de las fechas de los datos: no hay horarios." })];
  if (!r.grupos.length) return [el("p", { clase: "nota", texto: "No sale ninguna guagua de aquí en las 2 próximas horas." })];
  const filas = r.grupos.map((g) => {
    const horas = el("span", { clase: "parada-horas" });
    g.salidas.slice(0, MAX_SALIDAS).forEach((x, i) => horas.append(i ? " · " : "", nodoHora(x.hora, x.estimada)));
    if (g.salidas.length > MAX_SALIDAS) horas.append(` (+${g.salidas.length - MAX_SALIDAS})`);
    return el("li", {}, [chipLinea(g.linea, ver?.(g.linea, g.destino)), el("span", { clase: "parada-destino", texto: ` ${g.destino}` }), horas]);
  });
  const estimadas = r.grupos.some((g) => g.salidas.some((x) => x.estimada));
  return [el("ul", { clase: "parada-lista" }, filas),
    el("p", { clase: "nota", texto: `Horas teóricas del horario, no en tiempo real.${estimadas ? " Las de ≈ son estimadas." : ""}` })];
}

/**
 * Pinta la posición, su margen y, si hay rumbo, el cono. Anota el rumbo dibujado.
 */
function pintarPosicion() {
  if (!ultimaPosicion || !mapa) return;
  // Con una ruta seguida, el punto va pegado a su línea si está cerca (seguimiento.js, puntoEnLinea)
  const p = enRuta?.ajustar(ultimaPosicion) ?? ultimaPosicion;
  mapa.getSource("posicion").setData({ type: "Feature", geometry: { type: "Point", coordinates: [p.lon, p.lat] },
    properties: { precision: p.precision, ...(rumboSuave === null ? {} : { rumbo: rumboSuave }) } });
  rumboDibujado = rumboSuave;
  msDibujado = performance.now();
}

/**
 * Recalcula el rumbo (sensor, o GPS si no hay sensor) y redibuja si ha cambiado lo bastante
 * (2 grados o más, como mucho 10 veces por segundo: rumbo.js).
 * @param {boolean} [siempre] redibuja aunque no haya cambiado (p. ej. una posición nueva).
 */
function actualizarRumbo(siempre = false) {
  const ahora = performance.now();
  const objetivo = rumboAMostrar(sensor, ultimaPosicion?.rumbo ?? null, ahora);
  rumboSuave = objetivo === null ? null : suavizar(rumboSuave, objetivo);
  if (siempre || hayQueRedibujar(rumboDibujado, rumboSuave, ahora - msDibujado)) pintarPosicion();
  cierreRumbo.lectura(objetivo);
}

/**
 * Muestra la posición en el mapa (la 1.ª vez enciende el GPS y el sensor de orientación; si no
 * hay permiso, el navegador lo pide).
 * @param {function(string): void} avisar muestra un aviso ("" lo quita).
 * @param {boolean} [centrarla] si además centra el mapa en ella (el botón; al abrir el mapa, no,
 *   para no perder el encuadre de la ruta).
 * @param {object|null} [conocida] última posición del mapa anterior (al cambiar de tema): se
 *   pinta ya, sin esperar al GPS ni avisar de que se está buscando. El cono vuelve con la
 *   siguiente lectura del sensor de orientación (manda varias por segundo).
 */
function verUbicacion(avisar, centrarla = true, conocida = null) {
  const centrar = (p) => {
    const dentro = !fueraDeGranCanaria(p);
    ventana?.remove(); // taparía la posición
    if (dentro) mapa.easeTo({ center: [p.lon, p.lat], zoom: Math.max(mapa.getZoom(), 15) });
    avisar(dentro ? "" : "Tu posición está fuera del mapa de Gran Canaria.");
  };
  if (dejarDeSeguir) {
    if (ultimaPosicion && centrarla) centrar(ultimaPosicion);
    else centrarAlLlegar ||= centrarla;
    return;
  }
  centrarAlLlegar = centrarla;
  if (!conocida) avisar("Buscando tu posición…");
  botonUbicacion.setAttribute("aria-pressed", "true");
  dejarDeGirar = seguirRumbo((r) => {
    sensor = { rumbo: r, ms: performance.now() };
    actualizarRumbo();
  });
  dejarDeSeguir = seguirPosicion((p) => {
    const primera = !ultimaPosicion;
    ultimaPosicion = p;
    darPosicion(p);
    actualizarRumbo(true);
    if (primera) avisar("");
    if (primera && centrarAlLlegar) centrar(p);
  }, (texto) => {
    // Un fallo suelto con la posición ya conocida (p. ej. un túnel) no la quita
    if (!ultimaPosicion) pararUbicacion();
    avisar(texto);
  });
  if (conocida && !ultimaPosicion) {
    ultimaPosicion = conocida;
    darPosicion(conocida);
    actualizarRumbo(true);
  }
}

/**
 * Con el mapa a la vista: enciende el GPS y enseña la posición sin mover el mapa, siempre (si
 * no hay permiso, lo pide el sistema). No se mira antes el permiso: en el WebView de la app
 * nativa navigator.permissions no dice "granted" aunque esté concedido, y la posición no salía.
 * @returns {boolean} true si la ha encendido (o ya lo estaba); false sin mapa.
 */
export function mostrarUbicacion() {
  if (dejarDeSeguir) return true;
  if (!mapa) return false;
  verUbicacion(avisarEnMapa, false);
  return true;
}

/** Al salir de la pantalla del mapa: la pantalla deja de estar siempre encendida (vuelve con la siguiente posición). */
export function pausarSeguimiento() {
  enRuta?.pausar();
}

/** Apaga el GPS y el sensor de orientación y quita la posición del mapa. */
export function pararUbicacion() {
  dejarDeSeguir?.();
  dejarDeGirar?.();
  cierreRumbo.parar();
  dejarDeSeguir = dejarDeGirar = ultimaPosicion = sensor = rumboSuave = rumboDibujado = null;
  botonUbicacion?.setAttribute("aria-pressed", "false");
  mapa?.getSource("posicion")?.setData(VACIO);
}

/**
 * Texto de una parada: nombre y hora (con ≈ si es estimada).
 * @param {object} p parada.
 * @param {string} [prefijo] texto delante ("Sube", "Baja aquí").
 * @returns {HTMLElement}
 */
function textoParada(p, prefijo) {
  return el("span", { clase: "texto-parada" }, [prefijo ? el("b", { texto: `${prefijo}: ` }) : null, `${p.nombre} `, nodoHora(p.hora, p.estimada)]);
}

/**
 * Crea una imagen para el mapa dibujando en un lienzo.
 * @param {object} m mapa.
 * @param {string} id nombre.
 * @param {number} ancho píxeles CSS.
 * @param {number} alto píxeles CSS.
 * @param {function(CanvasRenderingContext2D): void} pintar dibujo, en píxeles CSS.
 * @param {object} [opciones] de addImage (zonas estirables).
 */
function ponerImagen(m, id, ancho, alto, pintar, opciones = {}) {
  const ESCALA = 3, lienzo = document.createElement("canvas");
  lienzo.width = ancho * ESCALA;
  lienzo.height = alto * ESCALA;
  const c = lienzo.getContext("2d", { willReadFrequently: true });
  c.scale(ESCALA, ESCALA);
  pintar(c);
  const px = (v) => v.map((x) => (Array.isArray(x) ? x.map((y) => y * ESCALA) : x * ESCALA));
  const zonas = Object.fromEntries(Object.entries(opciones).map(([k, v]) => [k, px(v)]));
  m.addImage(id, c.getImageData(0, 0, lienzo.width, lienzo.height), { pixelRatio: ESCALA, ...zonas });
}

/**
 * Añade al mapa las imágenes de las etiquetas (fondo estirable, icono, "≈") y los huecos
 * transparentes que reservan el sitio de los círculos; y los iconos de los sitios añadidos.
 * @param {object} m mapa.
 * @param {boolean} oscuro tema oscuro.
 */
function ponerImagenes(m, oscuro) {
  for (const [tipo, s] of Object.entries(EXTRA)) {
    ponerImagen(m, `sitio-${tipo}`, 18, 18, (c) => {
      c.scale(18 / 24, 18 / 24);
      c.fillStyle = s.color[oscuro ? 1 : 0];
      c.fill(new Path2D(trazoIcono(s.icono)));
    });
  }
  // Cono de la posición: abanico de 70 grados hacia arriba (norte sin girar), con el vértice en
  // el centro de la imagen (el punto de giro) y transparente hacia fuera
  ponerImagen(m, "cono", 80, 80, (c) => {
    const g = c.createRadialGradient(40, 40, 4, 40, 40, 40);
    g.addColorStop(0, "rgba(26, 115, 232, 0.55)");
    g.addColorStop(1, "rgba(26, 115, 232, 0)");
    c.fillStyle = g;
    c.beginPath();
    c.moveTo(40, 40);
    c.arc(40, 40, 40, -Math.PI / 2 - 0.61, -Math.PI / 2 + 0.61);
    c.closePath();
    c.fill();
  });
  // Parada de la red: cuadrado redondeado con una guagua (diseño propio), con borde para que se
  // distinga sobre cualquier fondo
  // "parada-ruta": la misma, en azul, para las de subida y bajada de la ruta a la vista (iconoParadas)
  for (const [nombre, fondo] of [["parada-red", oscuro ? "#cfd8dc" : "#37474f"], ["parada-ruta", oscuro ? "#8ab4f8" : "#1a73e8"]]) {
    ponerImagen(m, nombre, 20, 20, (c) => {
      c.beginPath();
      c.roundRect(1, 1, 18, 18, 4);
      c.fillStyle = fondo;
      c.fill();
      c.lineWidth = 1.5;
      c.strokeStyle = oscuro ? "#202124" : "#ffffff";
      c.stroke();
      c.translate(3.5, 3.5);
      c.scale(13 / 24, 13 / 24);
      c.fillStyle = oscuro ? "#202124" : "#ffffff";
      c.fill(new Path2D(trazoIcono("guagua")));
    });
  }
  // Flecha del sentido del recorrido de una línea (apunta hacia donde avanza la línea: la
  // derecha de la imagen; symbol-placement "line" la gira con ella), con borde para cualquier color
  // Sin borde vacío: la imagen entera es la caja de choque con los círculos de las paradas
  ponerImagen(m, "flecha-linea", 13, 13, (c) => {
    c.beginPath();
    c.moveTo(3.5, 2.5);
    c.lineTo(9.5, 6.5);
    c.lineTo(3.5, 10.5);
    c.lineJoin = "round";
    c.lineCap = "round";
    c.lineWidth = 4.5;
    c.strokeStyle = "rgba(0, 0, 0, 0.6)";
    c.stroke();
    c.lineWidth = 2.5;
    c.strokeStyle = "#ffffff";
    c.stroke();
  });
  // Círculo de los tramos andando (ruta-andar)
  ponerImagen(m, "punto-andar", 8, 8, (c) => {
    c.beginPath();
    c.arc(4, 4, 3.5, 0, 2 * Math.PI);
    c.fillStyle = oscuro ? "#e8eaed" : "#3c4043";
    c.fill();
  });
  ponerImagen(m, "nada", 1, 1, () => {});
  for (const [tipo, r] of Object.entries(RADIOS)) ponerImagen(m, `hueco-${tipo}`, 2 * r, 2 * r, () => {});
  for (const [tipo, e] of Object.entries(ETIQUETAS)) {
    // Solo se estira el centro: las esquinas redondeadas no se deforman
    ponerImagen(m, `fondo-${tipo}`, 20, 20, (c) => {
      c.beginPath();
      c.roundRect(0.5, 0.5, 19, 19, 4);
      c.fillStyle = e.fondo;
      c.fill();
      c.strokeStyle = e.borde;
      c.stroke();
    }, { stretchX: [[6, 14]], stretchY: [[6, 14]] });
    ponerImagen(m, `aprox-${tipo}`, 9, 12, (c) => {
      c.font = "600 13px sans-serif";
      c.fillStyle = e.texto;
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillText("\u2248", 4.5, 6.5);
    });
    if (e.icono) {
      ponerImagen(m, `icono-${tipo}`, 18, 14, (c) => {
        c.scale(14 / 24, 14 / 24);
        c.fillStyle = e.texto;
        c.fill(new Path2D(trazoIcono(e.icono)));
      });
    }
  }
}

/**
 * Pone las etiquetas de una ruta en el mapa.
 * @param {object[]} etiquetas resultado de etiquetasDeRuta().
 */
function ponerEtiquetas(etiquetas) {
  const fs = etiquetas.map((e) => {
    const texto = e.lineas.join("\n"), corte = texto.indexOf("\u2248"), aprox = corte >= 0;
    return { type: "Feature", geometry: { type: "Point", coordinates: [e.lon, e.lat] },
      properties: { tipo: e.tipo, corto: e.corto, texto: e.lineas.join(" "), prioridad: PRIORIDAD[e.tipo], conIcono: !!ETIQUETAS[e.tipo].icono,
        antes: aprox ? texto.slice(0, corte) : texto, aprox, despues: aprox ? texto.slice(corte + 1) : "" } };
  });
  mapa.getSource("etiquetas").setData({ type: "FeatureCollection", features: fs });
}

let pedirSitios = async () => VACIO;

/**
 * Guarda las acciones de la pantalla (las de los sitios y las de las paradas del mapa).
 * @param {object} a acciones de mostrarRuta() o mostrarMapaLibre().
 */
function usarAcciones(a) {
  acciones = a;
  alElegirSitio = a.elegirSitio;
  esFavorito = a.esFavorito ?? (() => false);
  alGuardarSitio = a.guardarSitio ?? null;
  pedirSitios = a.sitios ?? pedirSitios;
}

// Recorridos de la ruta dibujada (lineasDeRuta), para volver a poner los círculos andando al cambiar el zoom
let lineasAndar = VACIO, zoomAndar = null;

/**
 * Círculos de los tramos andando, a ESPACIO_ANDAR px al zoom actual (metros por píxel de MapLibre,
 * con teselas de 512 px). Al acabar cada cambio de zoom se recalculan; durante el gesto, se
 * separan o se juntan con el mapa.
 */
function pintarAndar() {
  if (!mapa?.getSource("ruta-andar")) return;
  zoomAndar = mapa.getZoom();
  const lat = mapa.getCenter().lat;
  const mPorPx = (40075016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoomAndar);
  mapa.getSource("ruta-andar").setData(puntosAndar(lineasAndar, ESPACIO_ANDAR * mPorPx));
}

/** Dibuja la ruta en el mapa con el avance del seguimiento (lo recorrido y las paradas pasadas, más claros). */
function dibujarRuta() {
  if (!mapa || !dibujoRuta) return;
  const { ruta, colores, marcas, corte, pasadas, roce } = dibujoRuta;
  // Con roce y sin elegir a mano, ninguna lleva arriba: manda el orden automático (ENCIMA)
  const arriba = roce?.elegida ?? null;
  lineasAndar = lineasDeRuta(ruta, colores, corte, arriba);
  mapa.getSource("ruta").setData(lineasAndar);
  pintarAndar();
  mapa.getSource("ruta-flechas").setData(flechasDeRuta(ruta, pasadas));
  mapa.getSource("paradas").setData(paradasDeRuta(ruta, colores, marcas, pasadas, arriba));
  // Las paradas de subida y bajada de la ruta, con el icono resaltado (no las de enfrente)
  if (mapa.getLayer("paradas-todas")) mapa.setLayoutProperty("paradas-todas", "icon-image", iconoParadas(ruta));
  // Sin elegir a mano y ya bajado de la penúltima que se pisa, el orden automático pone la
  // última encima: el botón sobra
  const sobra = arriba === null && corte !== null && corte.k > (roce?.candidatas.at(-2) ?? Infinity);
  roce?.pintar(arriba ?? encimaAutomatica(roce.candidatas, corte), sobra);
}

/**
 * Botón de los roces: si 2 o más guaguas de la ruta van por la misma calle, cambia cuál se pinta
 * encima (por turnos). Enseña la línea que va encima ahora. Sin roces, no sale.
 * @param {object} ruta resultado de rutaMapa().
 * @param {function(number): HTMLElement} chipDe chip de la guagua del tramo ti.
 * @param {HTMLElement} fila fila de botones del mapa.
 * @returns {{candidatas: number[], elegida: number|null, pintar: function(number, boolean=): void}|null}
 */
function botonRoces(ruta, chipDe, fila) {
  const candidatas = [...new Set(rocesDeRuta(ruta).flatMap((r) => [r.a, r.b]))].sort((x, y) => x - y);
  if (candidatas.length < 2) return null;
  const b = el("button", { clase: "mapa-encima", attrs: { type: "button" } });
  const roce = { candidatas, elegida: null, actual: candidatas[0],
    pintar(ti, oculto = false) {
      roce.actual = ti;
      b.hidden = oculto;
      const nombre = ruta.tramos[ti].linea.nombre;
      b.setAttribute("aria-label", `Cambiar la guagua que se ve encima (ahora la ${nombre})`);
      b.title = "Cambiar la guagua que se ve encima";
      b.replaceChildren(icono("capas"), chipDe(ti));
    } };
  b.addEventListener("click", () => {
    roce.elegida = candidatas[(candidatas.indexOf(roce.actual) + 1) % candidatas.length];
    dibujarRuta();
  });
  fila.append(b);
  roce.pintar(candidatas[0]);
  return roce;
}

/**
 * Dibuja una ruta y su lista de paradas.
 * @param {HTMLElement} vista contenedor de la pantalla.
 * @param {object} ruta resultado de rutaMapa() del Worker.
 * @param {object} acciones {fecha: fecha de la consulta (seguimiento en ruta, solo si es hoy),
 *   elegirSitio(campo, {lat, lon, nombre}), guardarSitio({lat, lon, nombre, tipo}),
 *   sitios(): Promise<GeoJSON> (los sitios propios; se piden una vez, al crear el mapa),
 *   recalcular(posición): "Recalcular desde aquí" (sin ella, no sale el botón),
 *   restaurar: lo que devolvió olvidarMapa() (cámara y GPS del mapa anterior) o nada}.
 */
export async function mostrarRuta(vista, ruta, acciones) {
  vista.classList.remove("sin-ruta");
  quitarLinea();
  usarAcciones(acciones);
  if (enRuta !== viaje?.enRuta) enRuta?.parar(); // el viaje en curso sigue
  enRuta = dibujoRuta = null;
  const miTurno = ++turno;
  let cont = vista.querySelector(".mapa"), aviso = vista.querySelector(".mapa-aviso"), lista = vista.querySelector(".mapa-lista");
  if (!cont) {
    cont = el("div", { clase: "mapa", attrs: { "aria-label": "Mapa de la ruta" } });
    aviso = el("div", { clase: "mapa-aviso", attrs: { role: "status", hidden: "" } });
    lista = el("div", { clase: "mapa-lista" });
    vista.replaceChildren(cont, aviso, lista);
  }
  const avisar = (t) => { aviso.textContent = t; aviso.hidden = !t; };
  lista.replaceChildren();
  lista.scrollTop = 0;
  // La tarjeta de avisos de otra ruta (p. ej. la del viaje en curso) no va sobre esta
  for (const t of vista.querySelectorAll(".seg-tarjeta, .seg-avisarme, .seg-horas, .mapa-recalcular, .mapa-encima")) t.remove();
  // Fila de botones sobre el mapa, abajo a la izquierda: "Avisarme" (la pone enruta.js) y, a su
  // derecha (CSS order), "Recalcular desde aquí"
  let fila = cont.querySelector(".mapa-botones");
  if (!fila) {
    fila = el("div", { clase: "mapa-botones" });
    cont.append(fila);
  }
  // "Recalcular desde aquí": mismo destino, desde la última posición del GPS y saliendo ahora
  if (acciones.recalcular) {
    const b = el("button", { clase: "mapa-recalcular", attrs: { type: "button", "aria-label": "Recalcular desde aquí", title: "Recalcular desde aquí" } },
      [icono("recalcular")]);
    b.addEventListener("click", () => {
      const motivo = motivoSinRecalcular(ultimaPosicion);
      if (motivo) { avisar(motivo); return; }
      acciones.recalcular(ultimaPosicion);
    });
    fila.append(b);
  }

  const buses = ruta.tramos.filter((t) => t.tipo === "guagua");
  const colores = coloresDeRuta(buses.map((t) => t.linea.color));
  const marcas = marcasDeRuta(ruta), { bajadas, destino } = marcas;
  /** Prefijo de la parada q de la guagua k ("" si es intermedia). */
  const prefijoDe = (k, q) => {
    if (q === 0) return "Sube";
    if (q < buses[k].paradas.length - 1) return "";
    return { trasbordo: `Baja aquí y cambia a la ${bajadas[k].siguiente}`, destino: "Baja aquí (destino)", bajada: "Baja aquí" }[bajadas[k].tipo];
  };
  /** Chip de la guagua del tramo ti, con el color con el que se dibuja. */
  const chipDe = (ti) => {
    const t = ruta.tramos[ti], color = colores[buses.indexOf(t)];
    return chipLinea({ ...t.linea, color, texto: color === t.linea.color ? t.linea.texto : textoSobre(color) });
  };
  const abrirParada = (k, q) => {
    if (!mapa) return;
    const p = buses[k].paradas[q];
    ventana?.remove();
    ventana = new gl.Popup({ offset: 14 }).setLngLat([p.lon, p.lat]).setDOMContent(textoParada(p, prefijoDe(k, q))).addTo(mapa);
  };
  alTocarParada = abrirParada;

  // La lista va primero: se puede leer aunque el mapa no arranque (p. ej. sin WebGL)
  const botones = {}, cabeceras = {};
  // "Sal a las ..." (o "Vas justo: sal ya") antes del primer tramo andando, como en el detalle
  if (ruta.salir) {
    const fila = el("div", { clase: `mapa-tramo mapa-salir${ruta.salir.justo ? " justo" : ""}` },
      [el("span", { clase: "chip-andar" }, [icono("reloj")]), ` ${ruta.salir.texto}`]);
    lista.append(fila);
    // Cuenta atrás ("(en 12 min)"), solo si la ruta es de hoy: cada 30 s mientras se vea la fila
    if (!ruta.salir.justo && ruta.salir.hora !== undefined && acciones.fecha) {
      const fecha = acciones.fecha, cuenta = el("span", { clase: "mapa-salir-cuenta" });
      fila.append(cuenta);
      const pintar = () => {
        if (!fila.isConnected && cuenta.textContent) { clearInterval(reloj); return; }
        const { texto, paso } = cuentaSalida(ruta.salir.hora, segundosDelDia(fecha, Date.now()));
        fila.classList.toggle("justo", paso);
        cuenta.textContent = ` (${texto})`;
      };
      const reloj = setInterval(pintar, 30000);
      pintar();
    }
  }
  // Texto de cada tramo andando, por índice (cambia si el seguimiento recalcula el camino)
  const andares = {};
  const textoAndar = (t) => ` Andar ${minutosCaminando(t.segundos, t.aprox)}${t.real ? "" : " (dibujado en línea recta)"}`;
  ruta.tramos.forEach((t, ti) => {
    if (t.tipo === "andar") {
      andares[ti] = document.createTextNode(textoAndar(t));
      lista.append(el("div", { clase: "mapa-tramo" }, [el("span", { clase: "chip-andar" }, [icono("andar")]), andares[ti]]));
      return;
    }
    const k = buses.indexOf(t);
    const ol = el("ol", { clase: "mapa-paradas" });
    t.paradas.forEach((p, q) => {
      const tipo = q === 0 ? "subida" : q === t.paradas.length - 1 ? `bajada ${bajadas[k].tipo}` : "intermedia";
      const b = el("button", { clase: `mapa-parada ${tipo}`, attrs: { type: "button" } }, [textoParada(p, prefijoDe(k, q))]);
      b.addEventListener("click", () => {
        mapa?.easeTo({ center: [p.lon, p.lat], zoom: Math.max(mapa.getZoom(), 16) });
        abrirParada(k, q);
      });
      botones[`${ti}:${q}`] = b;
      ol.append(el("li", {}, [b]));
    });
    const chip = chipDe(ti);
    const n = t.paradas.length - 1;
    cabeceras[ti] = el("div", { clase: "mapa-tramo" }, [chip, ` dirección ${t.destino} · ${n} parada${n === 1 ? "" : "s"} · ${duracion(t.llegada - t.salida)}`]);
    lista.append(cabeceras[ti], ol);
  });
  for (const nota of ruta.notas ?? []) {
    lista.append(el("p", { clase: "nota", texto: `${nota} Las horas con ≈ son estimadas.` }));
  }
  if (buses.some((t) => t.rectas.length)) {
    lista.append(el("p", { clase: "nota", texto: "Los trozos discontinuos de color no tienen recorrido conocido: van en línea recta." }));
  }

  // Seguimiento en ruta (solo si la ruta es de hoy): con cada posición del GPS
  dibujoRuta = { ruta, colores, marcas, corte: null, pasadas: null, roce: botonRoces(ruta, chipDe, fila) };
  const miDibujo = dibujoRuta;
  // La tarjeta de avisos, dentro del mapa (como los botones): sus ventanas (parada, sitio) van encima
  const pantalla = { lista, paradas: botones, cabeceras, tarjetaEn: cont, botonEn: fila,
    alAviso: (x) => { if (dibujoRuta === miDibujo) encuadrarAviso(x); },
    alProgreso: (corte, pasadas, viva) => {
      if (dibujoRuta !== miDibujo) return;
      // Camino a pie recalculado desde la posición: se dibuja ese y cambian sus minutos
      const dibujada = viva ?? ruta;
      if (dibujada !== miDibujo.ruta) {
        dibujada.tramos.forEach((t, ti) => { if (andares[ti]) andares[ti].textContent = textoAndar(t); });
      }
      Object.assign(miDibujo, { ruta: dibujada, corte, pasadas });
      dibujarRuta();
    } };
  if (viaje && viaje.fecha === acciones.fecha && viaje.enRuta.clave === claveRuta(ruta)) {
    // La ruta del viaje en curso: se sigue con el mismo seguimiento, pintado en esta pantalla
    enRuta = viaje.enRuta;
    enRuta.adjuntar(pantalla);
  } else if (acciones.fecha) {
    const fecha = acciones.fecha;
    const nuevo = crearEnRuta({ ruta, fecha, ...pantalla, caminoPie: acciones.caminoPie ?? null,
      alActivo: (si) => cambiarViaje(nuevo, si, ruta, fecha) });
    enRuta = nuevo;
  } else {
    enRuta = null;
  }
  alCambiarViaje(viajeEnCurso());

  await cargarLibrerias();
  creacion ??= crearMapa(cont, avisar).catch((e) => { creacion = null; throw e; });
  await creacion;
  if (miTurno !== turno) return; // mientras cargaba se ha abierto otra ruta
  mapa.resize();
  ventana?.remove();
  dibujarRuta();

  // Sin el nombre, que sale al tocar la parada y en la lista
  ponerEtiquetas(etiquetasDeRuta(ruta, marcas, textoHora));

  const r = acciones.restaurar;
  if (r) {
    // Mapa creado de nuevo (cambio de tema): mismo encuadre y, si estaba, la posición
    mapa.jumpTo(r.camara);
    if (r.gps) verUbicacion(avisarEnMapa, false, r.posicion);
    return;
  }
  const limites = new gl.LngLatBounds();
  for (const t of ruta.tramos) for (const [la, lo] of t.puntos) limites.extend([lo, la]);
  mapa.fitBounds(limites, { padding: { top: 45, bottom: 60, left: 80, right: 80 }, maxZoom: 16, animate: false });
}

/**
 * Aviso de bajada: encuadra la posición y la parada de bajada por debajo de la tarjeta (que tapaba
 * la parada y su etiqueta "Destino"), salvo si el mapa se ha movido a mano hace menos de 30 s.
 * @param {{punto: number[], alto: number}} x parada ([lat, lon]) y px que ocupa la tarjeta desde arriba.
 */
function encuadrarAviso({ punto, alto }) {
  if (!mapa || performance.now() - gestoMs < GESTO_RECIENTE_MS) return;
  const limites = new gl.LngLatBounds([punto[1], punto[0]], [punto[1], punto[0]]);
  if (ultimaPosicion) limites.extend([ultimaPosicion.lon, ultimaPosicion.lat]);
  // Arriba, la tarjeta (y medio punto de la parada); a la derecha, su etiqueta ("Destino 18:00",
  // unos 110 px); abajo, los botones. Sin pasar de la mitad del mapa en cada eje
  const { clientWidth: ancho, clientHeight: altoMapa } = mapa.getContainer();
  const arriba = Math.min(alto + 50, altoMapa / 2), derecha = Math.min(150, ancho / 2);
  mapa.fitBounds(limites, { padding: { top: arriba, bottom: 90, left: 40, right: derecha }, maxZoom: 16, duration: 800 });
}

/**
 * Mapa sin ruta (botón "Mapa" de la barra inferior): la isla entera, sin lista, y la posición
 * del GPS, centrada en cuanto llega (lo pide si aún no hay permiso: viene de un toque). El viaje
 * en curso, si lo hay, sigue (su tarjeta no se ve aquí).
 * @param {HTMLElement} vista contenedor de la pantalla.
 * @param {object} acciones como en mostrarRuta(), sin fecha.
 */
export async function mostrarMapaLibre(vista, acciones) {
  quitarLinea();
  usarAcciones(acciones);
  if (enRuta !== viaje?.enRuta) enRuta?.parar(); // el viaje en curso sigue
  enRuta = dibujoRuta = null;
  alTocarParada = () => {};
  const miTurno = ++turno;
  let cont = vista.querySelector(".mapa"), aviso = vista.querySelector(".mapa-aviso"), lista = vista.querySelector(".mapa-lista");
  if (!cont) {
    cont = el("div", { clase: "mapa", attrs: { "aria-label": "Mapa" } });
    aviso = el("div", { clase: "mapa-aviso", attrs: { role: "status", hidden: "" } });
    lista = el("div", { clase: "mapa-lista" });
    vista.replaceChildren(cont, aviso, lista);
  }
  vista.classList.add("sin-ruta");
  lista.replaceChildren();
  for (const t of vista.querySelectorAll(".seg-tarjeta, .seg-avisarme, .seg-horas, .mapa-recalcular, .mapa-encima")) t.remove();
  const avisar = (t) => { aviso.textContent = t; aviso.hidden = !t; };
  alCambiarViaje(viajeEnCurso());

  await cargarLibrerias();
  creacion ??= crearMapa(cont, avisar).catch((e) => { creacion = null; throw e; });
  await creacion;
  if (miTurno !== turno) return;
  mapa.resize();
  ventana?.remove();
  for (const id of ["ruta", "ruta-flechas", "ruta-andar", "paradas", "etiquetas"]) mapa.getSource(id)?.setData(VACIO);
  lineasAndar = VACIO;
  if (mapa.getLayer("paradas-todas")) mapa.setLayoutProperty("paradas-todas", "icon-image", "parada-red");
  const r = acciones.restaurar;
  if (r) {
    mapa.jumpTo(r.camara);
    if (r.gps) verUbicacion(avisarEnMapa, false, r.posicion);
    return;
  }
  mapa.fitBounds(LIMITES, { animate: false });
  verUbicacion(avisarEnMapa, true);
}
