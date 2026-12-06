// Sitios del mapa y del buscador: qué tipos se muestran, cómo se llaman y cómo se buscan. Sin DOM.
// Todos salen de datos/sitios.json.gz (pipeline/exportar_sitios.py, desde OpenStreetMap).
// - Todos se dibujan además en el mapa en una capa propia, no desde las teselas del fondo: en
//   ellas un centro comercial dibujado como área comercial (landuse=retail) sale como "retail" y
//   no se veía. De los tipos del fondo que aquí tienen equivalente (FONDO_OCULTO), la capa "pois"
//   del fondo deja de pintar los que están en la capa propia (mismo nombre sin tildes ni
//   mayúsculas y a 200 m o menos: lista "fondo_oculto" de sitios.json, calculada en el PC), para
//   que no salgan 2 veces; los que no están (p. ej. parques de menos de 5.000 m²) los sigue
//   pintando el fondo.
//   Las áreas de color (el verde de los parques...) son de otras capas y no se tocan.

import { normalizar } from "./geo.js";

// Colores de los iconos (tema claro y oscuro)
const ROJO = ["#c5221f", "#ff8a80"], AZUL = ["#1967d2", "#8ab4f8"], VERDE = ["#188038", "#81c995"],
  MARRON = ["#8d5a2b", "#d7a86e"], GRIS = ["#5f6368", "#bdc1c6"], MORADO = ["#8430ce", "#d7aefb"];

// Tipos dibujados en la capa propia del mapa: zoom desde el que salen, icono y color
export const EXTRA = {
  hospital: { zoom: 13, icono: "cruz", color: ROJO },
  mall: { zoom: 13, icono: "bolsa", color: AZUL },
  clinic: { zoom: 15, icono: "cruz", color: ROJO },
  pharmacy: { zoom: 15, icono: "cruz", color: VERDE },
  hotel: { zoom: 16.5, icono: "cama", color: MARRON },
  estacion: { zoom: 13, icono: "guagua", color: GRIS },
  puerto: { zoom: 13, icono: "barco", color: AZUL },
  aeropuerto: { zoom: 11, icono: "avion", color: AZUL },
  playa: { zoom: 13, icono: "playa", color: AZUL },
  museo: { zoom: 15, icono: "museo", color: MORADO },
  mercado: { zoom: 15, icono: "tienda", color: MORADO },
  oficina: { zoom: 15, icono: "edificio", color: GRIS },
  parque: { zoom: 15, icono: "arbol", color: VERDE },
  universidad: { zoom: 15, icono: "birrete", color: GRIS },
  deporte: { zoom: 15, icono: "deporte", color: GRIS },
  teatro: { zoom: 15, icono: "entrada", color: MORADO },
  plaza: { zoom: 16, icono: "plaza", color: VERDE },
  zoologico: { zoom: 15, icono: "huella", color: VERDE },
  biblioteca: { zoom: 15, icono: "libro", color: MORADO },
  correos: { zoom: 15, icono: "sobre", color: GRIS },
  colegio: { zoom: 15, icono: "mochila", color: GRIS },
  lugar: { zoom: 15, icono: "camara", color: MORADO },
};

// Tipos del fondo (capa "pois" de Protomaps) con equivalente en la capa propia: de ellos se ocultan
// del fondo solo los que repiten un sitio propio (filtroFondoSinSitios). Los mismos que FONDO_OCULTO
// de pipeline/exportar_sitios.py
export const FONDO_OCULTO = ["beach", "marina", "ferry_terminal", "aerodrome", "museum", "townhall", "park",
  "university", "stadium", "theatre", "zoo", "library", "post_office", "school", "attraction"];

// Todos los tipos del buscador: icono y grupo en la lista de resultados (después de los
// favoritos, grupo 1, y de las paradas, grupo 2)
export const TIPOS = {
  mall: { icono: "bolsa", grupo: 3 }, hospital: { icono: "cruz", grupo: 3 }, estacion: { icono: "guagua", grupo: 3 },
  puerto: { icono: "barco", grupo: 4 }, aeropuerto: { icono: "avion", grupo: 4 },
  playa: { icono: "playa", grupo: 5 }, museo: { icono: "museo", grupo: 5 }, mercado: { icono: "tienda", grupo: 5 },
  oficina: { icono: "edificio", grupo: 5 }, parque: { icono: "arbol", grupo: 5 }, universidad: { icono: "birrete", grupo: 5 },
  deporte: { icono: "deporte", grupo: 5 }, teatro: { icono: "entrada", grupo: 5 },
  plaza: { icono: "plaza", grupo: 5 }, zoologico: { icono: "huella", grupo: 5 }, biblioteca: { icono: "libro", grupo: 5 },
  correos: { icono: "sobre", grupo: 5 }, colegio: { icono: "mochila", grupo: 5 }, lugar: { icono: "camara", grupo: 5 },
  clinic: { icono: "cruz", grupo: 6 }, pharmacy: { icono: "cruz", grupo: 6 },
  hotel: { icono: "cama", grupo: 7 },
};

const NOMBRES = {
  hospital: "Hospital", mall: "Centro comercial", clinic: "Clínica o centro de salud", pharmacy: "Farmacia", hotel: "Hotel",
  estacion: "Estación de guaguas", puerto: "Puerto", aeropuerto: "Aeropuerto", playa: "Playa", museo: "Museo",
  mercado: "Mercado", oficina: "Ayuntamiento u oficina pública", parque: "Parque", universidad: "Universidad o instituto",
  deporte: "Estadio o polideportivo", teatro: "Teatro o auditorio", plaza: "Plaza", zoologico: "Zoo", biblioteca: "Biblioteca",
  correos: "Correos", colegio: "Colegio", lugar: "Lugar de interés",
  beach: "Playa", forest: "Bosque", marina: "Puerto deportivo", park: "Parque", peak: "Montaña", zoo: "Zoo", garden: "Jardín",
  aerodrome: "Aeropuerto", station: "Estación", bus_stop: "Parada", ferry_terminal: "Puerto", stadium: "Estadio",
  university: "Universidad", library: "Biblioteca", school: "Colegio", post_office: "Correos", townhall: "Ayuntamiento",
  restaurant: "Restaurante", fast_food: "Comida rápida", cafe: "Cafetería", bar: "Bar", supermarket: "Supermercado",
  convenience: "Tienda", books: "Librería", beauty: "Peluquería o estética", electronics: "Electrónica", clothes: "Ropa",
  attraction: "Atracción", museum: "Museo", theatre: "Teatro", artwork: "Obra de arte",
};

/**
 * Nombre en español de un tipo de sitio ("" si no se conoce).
 * @param {string} tipo campo "kind".
 * @returns {string}
 */
export function nombreTipo(tipo) {
  return NOMBRES[tipo] ?? "";
}

/**
 * Capa de los sitios propios (fuente GeoJSON "sitios"), con la letra y el texto de la capa
 * "pois" de Protomaps, y el zoom, el icono y el color de cada tipo de EXTRA.
 * @param {object} capa capa "pois" original (solo se copia su estilo).
 * @param {boolean} oscuro tema oscuro.
 * @returns {object} capa nueva.
 */
export function capaSitios(capa, oscuro) {
  const tipos = Object.keys(EXTRA), tipo = ["get", "kind"];
  const c = { ...capa, id: "sitios", source: "sitios",
    filter: [">=", ["zoom"], ["match", tipo, ...tipos.flatMap((t) => [t, EXTRA[t].zoom]), 99]],
    layout: { ...capa.layout, "icon-image": ["concat", "sitio-", tipo] },
    paint: { ...capa.paint, "text-color": ["match", tipo, ...tipos.flatMap((t) => [t, EXTRA[t].color[oscuro ? 1 : 0]]), capa.paint["text-color"]] } };
  delete c["source-layer"];
  delete c.minzoom;
  return c;
}

/**
 * Índice de búsqueda de sitios.json (pipeline/exportar_sitios.py).
 * @param {{formato: number, tipos: string[], sitios: Array}} datos contenido ya descomprimido.
 * @returns {Array<{tipo: string, lat: number, lon: number, nombre: string, alternativos: string[], claves: string[]}>}
 *   claves: nombre y alternativos normalizados (sin tildes ni mayúsculas).
 */
export function crearIndiceSitios(datos) {
  if (datos?.formato !== 1 || !Array.isArray(datos.sitios)) throw new Error("Sitios de otra versión de la app");
  return datos.sitios.filter((s) => TIPOS[datos.tipos[s[0]]] && typeof s[3] === "string").map(([t, la, lo, nombre, alt]) => {
    const alternativos = Array.isArray(alt) ? alt.filter((a) => typeof a === "string") : [];
    return { tipo: datos.tipos[t], lat: la / 1e5, lon: lo / 1e5, nombre, alternativos,
      claves: [nombre, ...alternativos].map(normalizar) };
  });
}

/**
 * Lo bien que un nombre normalizado coincide con lo buscado (menor es mejor; -1 = no coincide):
 * 0 igual; 1 empieza igual; 2 acaba en esas palabras ("Centro Comercial El Muelle": lo
 * distintivo suele ir al final); 3 esas palabras en medio; 4 al principio de una palabra;
 * 5 dentro de una palabra; 6 todas las palabras en cualquier orden. De 0 a 4, alguna palabra del
 * nombre empieza por lo buscado (empiezaPor).
 * @param {string} clave nombre normalizado.
 * @param {string} q texto buscado normalizado.
 * @returns {number}
 */
export function coincidencia(clave, q) {
  if (clave === q) return 0;
  if (clave.startsWith(q)) return 1;
  if (clave.endsWith(` ${q}`)) return 2;
  if (` ${clave} `.includes(` ${q} `)) return 3;
  if (` ${clave}`.includes(` ${q}`)) return 4;
  if (clave.includes(q)) return 5;
  return q.split(" ").every((p) => clave.includes(p)) ? 6 : -1;
}

/**
 * True si alguna palabra del nombre empieza por lo buscado: "muelle" empieza "Centro Comercial El
 * Muelle" igual que "Muelle Cambullonero".
 * @param {string} clave nombre normalizado.
 * @param {string} q texto buscado normalizado.
 * @returns {boolean}
 */
export function empiezaPor(clave, q) {
  return ` ${clave}`.includes(` ${q}`);
}

/**
 * Busca sitios por nombre o nombre alternativo, sin distinguir mayúsculas ni tildes y por
 * nombre parcial ("el muelle" encuentra "Centro Comercial El Muelle"). Orden: por grupo de su
 * tipo (TIPOS) y, dentro de cada grupo, primero aquellos en los que alguna palabra empieza por lo
 * buscado (todos igual: después, el nombre más corto) y luego los que lo tienen dentro de una
 * palabra (los que mejor coinciden y, entre ellos, el nombre más corto).
 * @param {object[]} indice resultado de crearIndiceSitios().
 * @param {string} texto lo que escribe el usuario.
 * @param {number} [max] resultados como mucho.
 * @returns {Array<{tipo: string, tipo_nombre: string, lat: number, lon: number, nombre: string, como: string, grupo: number}>}
 *   como: el nombre alternativo con el que ha coincidido ("" si ha sido el principal).
 */
export function buscarSitios(indice, texto, max = 10) {
  const q = normalizar(texto);
  if (q.length < 2) return [];
  const encontrados = [];
  for (const s of indice) {
    let mejor = -1, como = "";
    s.claves.forEach((k, i) => {
      const c = coincidencia(k, q);
      if (c >= 0 && (mejor < 0 || c < mejor)) { mejor = c; como = i ? s.alternativos[i - 1] : ""; }
    });
    if (mejor >= 0) encontrados.push({ s, mejor, como });
  }
  // coincidencia() de 0 a 4 = alguna palabra empieza por lo buscado; dentro de esa parte no cuenta cuál
  const nivel = (x) => (x.mejor <= 4 ? 0 : x.mejor);
  encontrados.sort((a, b) => TIPOS[a.s.tipo].grupo - TIPOS[b.s.tipo].grupo || nivel(a) - nivel(b)
    || a.s.nombre.length - b.s.nombre.length || (a.s.nombre < b.s.nombre ? -1 : 1));
  return encontrados.slice(0, max).map(({ s, como }) => ({ tipo: s.tipo, tipo_nombre: nombreTipo(s.tipo), lat: s.lat, lon: s.lon,
    nombre: s.nombre, como, grupo: TIPOS[s.tipo].grupo }));
}

/**
 * Ordena resultados poniendo primero aquellos en los que alguna palabra empieza por lo buscado y
 * después el resto, sin cambiar el orden dentro de cada parte (p. ej. las paradas del router).
 * @param {Array<{nombre: string}>} items resultados.
 * @param {string} texto lo escrito.
 * @returns {Array<{nombre: string}>} lista nueva.
 */
export function primeroLosQueEmpiezan(items, texto) {
  const q = normalizar(texto ?? "");
  const empieza = (x) => (empiezaPor(normalizar(x.nombre), q) ? 0 : 1);
  return items.map((x, i) => [empieza(x), i, x]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
}

/**
 * Filtro de la capa "pois" del fondo sin los sitios que ya dibuja la capa propia: los de un tipo
 * de FONDO_OCULTO cuyo id está en la lista "fondo_oculto" de sitios.json. Sin ids (aún no han
 * llegado los sitios), el filtro original.
 * @param {Array|undefined} filtro filtro original de la capa.
 * @param {number[]} ids ids de los elementos del fondo que no se pintan.
 * @returns {Array|undefined}
 */
export function filtroFondoSinSitios(filtro, ids = []) {
  const unicos = [...new Set(ids.filter((n) => Number.isSafeInteger(n)))];
  if (!unicos.length) return filtro;
  // "match" busca en una tabla (no recorre la lista como "in"); el tipo se mira también, por si
  // un id se repitiera en otro tipo de elemento
  const fuera = ["!", ["all", ["in", ["get", "kind"], ["literal", FONDO_OCULTO]], ["match", ["id"], unicos, true, false]]];
  return filtro ? ["all", filtro, fuera] : fuera;
}

/**
 * Ids del fondo que no se pintan (campo opcional "fondo_oculto" de sitios.json; ver exportar_sitios.py).
 * @param {object} datos contenido de sitios.json.
 * @returns {number[]}
 */
export function fondoOcultoDe(datos) {
  return Array.isArray(datos?.fondo_oculto) ? datos.fondo_oculto.filter((n) => Number.isSafeInteger(n)) : [];
}

/**
 * Sitios del mapa (solo los tipos de EXTRA) como GeoJSON (propiedades kind y name, como las de Protomaps).
 * @param {object[]} indice resultado de crearIndiceSitios().
 * @returns {object} FeatureCollection.
 */
export function sitiosGeojson(indice) {
  return { type: "FeatureCollection", features: indice.filter((s) => EXTRA[s.tipo]).map((s) => ({ type: "Feature",
    geometry: { type: "Point", coordinates: [s.lon, s.lat] }, properties: { kind: s.tipo, name: s.nombre } })) };
}
