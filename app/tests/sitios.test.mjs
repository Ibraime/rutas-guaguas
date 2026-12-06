// Sitios del mapa y del buscador: capa propia con el estilo de la original, índice y búsqueda.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInThisContext } from "node:vm";

import {
  EXTRA, FONDO_OCULTO, TIPOS, buscarSitios, capaSitios, crearIndiceSitios, empiezaPor, filtroFondoSinSitios, fondoOcultoDe, nombreTipo,
  primeroLosQueEmpiezan, sitiosGeojson,
} from "../src/sitios.js";
import { textoError } from "../src/ubicacion.js";

test("capa de sitios propia: estilo de la original, su zoom, icono y color, y la original no los pinta", () => {
  runInThisContext(readFileSync(new URL("../lib/basemaps.js", import.meta.url), "utf-8"));
  const { basemaps } = globalThis;
  const capa = basemaps.layers("fondo", basemaps.namedFlavor("light"), { lang: "es" }).find((c) => c.id === "pois");
  const tipos = JSON.stringify(capa.filter);
  for (const t of Object.keys(EXTRA)) assert.ok(!tipos.includes(`"${t}"`), `${t} ya lo dibuja el estilo: saldría 2 veces`);
  const n = capaSitios(capa, false);
  assert.equal(n.id, "sitios");
  assert.equal(n.source, "sitios");
  assert.equal(n["source-layer"], undefined);
  assert.deepEqual(n.layout["text-field"], capa.layout["text-field"]);
  assert.deepEqual(n.layout["icon-image"], ["concat", "sitio-", ["get", "kind"]]);
  assert.ok(JSON.stringify(n.filter).includes(`"hotel",${EXTRA.hotel.zoom}`));
  assert.ok(EXTRA.hotel.zoom > 16);
  for (const t of Object.keys(EXTRA)) assert.ok(nombreTipo(t));
  assert.equal(nombreTipo("loquesea"), "");
  // Zoom propuesto para los tipos nuevos; todos los del buscador salen en el mapa
  assert.deepEqual([EXTRA.estacion.zoom, EXTRA.puerto.zoom, EXTRA.aeropuerto.zoom, EXTRA.playa.zoom], [13, 13, 11, 13]);
  for (const t of ["museo", "mercado", "oficina", "parque", "universidad", "deporte", "teatro", "zoologico", "biblioteca", "correos", "colegio", "lugar"]) {
    assert.equal(EXTRA[t].zoom, 15, t);
  }
  assert.equal(EXTRA.plaza.zoom, 16);
  for (const t of ["plaza", "zoologico", "biblioteca", "correos", "colegio", "lugar"]) assert.equal(TIPOS[t].grupo, 5, t);  // "resto de categorías"
  assert.deepEqual(Object.keys(EXTRA).sort(), Object.keys(TIPOS).sort());
  // El fondo deja de pintar los tipos que ya pinta la capa propia (y solo esos)
  for (const k of FONDO_OCULTO) assert.ok(tipos.includes(`"${k}"`), `${k} no es un tipo del fondo`);
  // Solo los de la lista "fondo_oculto" (por id, sin repetidos ni valores raros); sin ids, el filtro original
  assert.deepEqual(filtroFondoSinSitios(capa.filter, []), capa.filter);
  const f = filtroFondoSinSitios(capa.filter, [17592521731139, 5, 17592521731139, null, 1.5, "7"]);
  assert.deepEqual(f[1], capa.filter);
  assert.deepEqual(f[2], ["!", ["all", ["in", ["get", "kind"], ["literal", FONDO_OCULTO]],
    ["match", ["id"], [17592521731139, 5], true, false]]]);
  assert.deepEqual(fondoOcultoDe({ fondo_oculto: [3, "x", 4] }), [3, 4]);
  assert.deepEqual(fondoOcultoDe({}), []);
  // Colegios, bibliotecas, Correos y zoos tienen ya equivalente propio; restaurantes, no
  assert.ok(!FONDO_OCULTO.includes("restaurant") && FONDO_OCULTO.includes("school"));
});

const DATOS = { formato: 1, fecha: "2026-12-01", tipos: ["hospital", "mall", "clinic", "pharmacy", "hotel"], sitios: [
  [1, 2814177, -1542740, "Centro Comercial El Muelle", []],
  [1, 2810000, -1541000, "Centro Comercial Inventado", ["C.C. Prueba"]],
  [0, 2810100, -1541100, "Hospital Universitario de Prueba", ["Hospital Prueba"]],
  [3, 2810200, -1541200, "Farmacia El Muelle Chico", []],
  [4, 2810300, -1541300, "Hotel Muelle", []],
] };

test("buscar sitios: sin mayúsculas ni tildes, por nombre parcial y por nombre alternativo", () => {
  const ind = crearIndiceSitios(DATOS);
  const nombres = (t) => buscarSitios(ind, t).map((s) => s.nombre);
  assert.equal(nombres("El Muelle")[0], "Centro Comercial El Muelle");
  assert.deepEqual(nombres("EL MUÉLLE").slice(0, 2), ["Centro Comercial El Muelle", "Farmacia El Muelle Chico"]);
  assert.ok(nombres("muelle").includes("Hotel Muelle"));
  assert.deepEqual(nombres("muelle centro"), ["Centro Comercial El Muelle"]); // palabras en otro orden
  const alt = buscarSitios(ind, "c.c. prueba");
  assert.equal(alt[0].nombre, "Centro Comercial Inventado");
  assert.equal(alt[0].como, "C.C. Prueba");
  assert.equal(alt[0].tipo_nombre, "Centro comercial");
  assert.equal(buscarSitios(ind, "hospital prueba")[0].como, "Hospital Prueba");
  assert.equal(buscarSitios(ind, "universitario")[0].como, ""); // por el nombre principal
  assert.deepEqual(nombres("m"), []);
  assert.deepEqual(nombres("zzz"), []);
  const r = buscarSitios(ind, "universitario")[0];
  assert.deepEqual([r.lat, r.lon], [28.101, -15.411]);
  assert.equal(buscarSitios(ind, "muelle", 2).length, 2);
});

test("sitios: tipos desconocidos fuera, formato comprobado y GeoJSON para el mapa", () => {
  const ind = crearIndiceSitios({ ...DATOS, tipos: [...DATOS.tipos, "otro"], sitios: [...DATOS.sitios, [5, 0, 0, "Raro", []]] });
  assert.equal(ind.length, 5);
  assert.throws(() => crearIndiceSitios({ formato: 2, sitios: [] }), /otra versión/);
  const g = sitiosGeojson(ind);
  assert.equal(g.features.length, 5);
  assert.deepEqual(g.features[0].properties, { kind: "mall", name: "Centro Comercial El Muelle" });
  assert.deepEqual(g.features[0].geometry.coordinates, [-15.4274, 28.14177]);
});

test("empieza por: cualquier palabra del nombre", () => {
  assert.ok(empiezaPor("centro comercial el muelle", "muelle"));
  assert.ok(empiezaPor("muelle cambullonero", "muelle"));
  assert.ok(empiezaPor("parque santa catalina", "santa cat"));
  assert.ok(!empiezaPor("supermuelle", "muelle"));
});

test("orden del buscador: por grupos de tipo y, dentro, primero los que empiezan por lo buscado", () => {
  const datos = { formato: 1, fecha: "2026-12-01", tipos: Object.keys(TIPOS), sitios: [] };
  const t = (k) => datos.tipos.indexOf(k);
  datos.sitios.push(
    [t("hotel"), 2810000, -1541000, "Prueba Hotel", []],
    [t("pharmacy"), 2810000, -1541000, "Farmacia Prueba", []],
    [t("playa"), 2810000, -1541000, "Playa de Prueba", []],
    [t("museo"), 2810000, -1541000, "Prueba Museo", []],
    [t("estacion"), 2810000, -1541000, "Estación de Prueba", []],
    [t("aeropuerto"), 2810000, -1541000, "Aeropuerto de Prueba", ["Prueba Terminal"]],
    [t("mall"), 2810000, -1541000, "Prueba Centro", []],
    [t("mall"), 2810000, -1541000, "Comprueba", []],
    [t("teatro"), 2810000, -1541000, "Teatro Prueba Grande", []],
  );
  const r = buscarSitios(crearIndiceSitios(datos), "prueba");
  // Grupo 3 (centros comerciales, estaciones), 4 (aeropuerto), 5 (teatro, museo, playa),
  // 6 (farmacia), 7 (hotel). Dentro de cada grupo, primero aquellos en los que alguna palabra
  // empieza por "prueba" (sin distinguir cuál: el nombre más corto antes) y luego el resto
  assert.deepEqual(r.map((s) => s.nombre), ["Prueba Centro", "Estación de Prueba", "Comprueba", "Aeropuerto de Prueba",
    "Prueba Museo", "Playa de Prueba", "Teatro Prueba Grande", "Farmacia Prueba", "Prueba Hotel"]);
  assert.deepEqual(r.map((s) => s.grupo), [3, 3, 3, 4, 5, 5, 5, 6, 7]);
  assert.equal(r[3].como, "Prueba Terminal");
  for (const k of Object.keys(TIPOS)) assert.ok(nombreTipo(k), k);
  // Paradas (sin cambiar el orden del router dentro de cada parte)
  const p = [{ nombre: "Comprueba" }, { nombre: "Prueba Norte" }, { nombre: "Calle Prueba" }, { nombre: "Prueba Sur" }];
  assert.deepEqual(primeroLosQueEmpiezan(p, "PRUEBA").map((x) => x.nombre), ["Prueba Norte", "Calle Prueba", "Prueba Sur", "Comprueba"]);
  // En el mapa, todos los tipos
  assert.equal(sitiosGeojson(crearIndiceSitios(datos)).features.length, datos.sitios.length);
});

test("errores de la ubicación, en español", () => {
  assert.match(textoError({ code: 1 }), /permiso/);
  assert.match(textoError({ code: 3 }), /a tiempo/);
  assert.match(textoError(null), /HTTPS/);
});
