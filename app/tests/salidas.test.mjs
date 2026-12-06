// Próximas salidas de una parada (salidas.js) sobre la red sintética de los casos de referencia.
// Lunes 2026-03-02: servicio LA; domingo 2026-03-08: FE; sábado 2026-03-07: ninguno.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { crearRed } from "../src/paquete.js";
import { paradasGeojson, proximasSalidas, ultimasDelDia } from "../src/salidas.js";

const SINTETICA = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "tests", "datos", "referencia", "sintetica");

/**
 * Red sintética sin comprimir.
 * @returns {object} red.
 */
function redSintetica() {
  const m = JSON.parse(readFileSync(join(SINTETICA, "red.json"), "utf-8"));
  const b = readFileSync(join(SINTETICA, "red.bin"));
  return crearRed(m, b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
}

const red = redSintetica();
const S = (id) => red.stop_ids.indexOf(id);
/** [línea, destino, horas "H:MM"] de cada grupo, para comparar fácil. */
const resumen = (r) => r.grupos.map((g) => [g.linea.nombre, g.destino,
  g.salidas.map((x) => `${x.estimada ? "≈" : ""}${Math.floor(x.hora / 3600)}:${String(x.hora / 60 % 60).padStart(2, "0")}`)]);

test("salidas de las 2 horas siguientes, por línea y destino, ordenadas por la primera", () => {
  const r = proximasSalidas(red, [S("A")], "2026-03-02", 8 * 3600);
  assert.deepEqual(r.ids, ["A"]);
  assert.equal(r.sin_datos, false);
  assert.deepEqual(r.lineas.map((l) => l.nombre), ["L1", "L3", "L4"]);
  assert.deepEqual(resumen(r), [
    ["L1", "Cruce", ["8:00", "8:08"]], ["L4", "Fuente", ["8:01"]], ["L3", "Destino", ["8:02"]]]);
  // Desde las 8:05 ya no salen las de antes; la ventana es [hora, hora + 2 h)
  assert.deepEqual(resumen(proximasSalidas(red, [S("A")], "2026-03-02", 8 * 3600 + 300)), [["L1", "Cruce", ["8:08"]]]);
  assert.deepEqual(resumen(proximasSalidas(red, [S("A")], "2026-03-02", 6 * 3600 + 1)), [["L1", "Cruce", ["8:00"]]]);
  assert.deepEqual(proximasSalidas(red, [S("A")], "2026-03-02", 6 * 3600).grupos, []);
});

test("varias paradas en el mismo punto: las salidas de todas juntas", () => {
  const r = proximasSalidas(red, [S("A"), S("C")], "2026-03-02", 8 * 3600);
  assert.deepEqual(r.ids, ["A", "C"]);
  assert.equal(r.nombre, red.stop_nombres[S("A")]);
  assert.deepEqual(resumen(r).map((g) => g[0]), ["L1", "L4", "L3", "L2"]);
});

test("en la última parada de una ruta no sale nada, pero su línea se muestra", () => {
  const r = proximasSalidas(red, [S("D")], "2026-03-02", 8 * 3600);
  assert.deepEqual(r.grupos, []);
  assert.ok(r.lineas.length > 0);
});

test("según el día: el domingo, otro servicio; el sábado, nada", () => {
  assert.deepEqual(resumen(proximasSalidas(red, [S("A")], "2026-03-08", 9 * 3600)), [["L1", "Cruce", ["10:00"]]]);
  assert.deepEqual(proximasSalidas(red, [S("A")], "2026-03-07", 7 * 3600).grupos, []);
});

test("cruzando la medianoche: los viajes de después de las 24:00 del día anterior y del mismo día", () => {
  // La L7 sale de G a las 24:30 del lunes: el martes a las 00:20 es a las 00:30
  assert.deepEqual(resumen(proximasSalidas(red, [S("G")], "2026-03-03", 20 * 60)), [["L7", "Hospital", ["0:30"]]]);
  // El lunes a las 23:00, la misma salida, como 24:30 del lunes
  assert.deepEqual(resumen(proximasSalidas(red, [S("G")], "2026-03-02", 23 * 3600)), [["L7", "Hospital", ["24:30"]]]);
});

test("las horas estimadas (Global) se marcan", () => {
  const r2 = { ...red, ruta_estimada: red.ruta_estimada.map(() => 1) };
  assert.deepEqual(resumen(proximasSalidas(r2, [S("A")], "2026-03-02", 8 * 3600 + 300)), [["L1", "Cruce", ["≈8:08"]]]);
});

test("fuera de las fechas de los datos, sin salidas y avisando", () => {
  const r = proximasSalidas(red, [S("A")], "2030-01-01", 8 * 3600);
  assert.equal(r.sin_datos, true);
  assert.deepEqual(r.grupos, []);
});

test("paradas del mapa en GeoJSON, con id y nombre", () => {
  const g = paradasGeojson(red);
  assert.equal(g.features.length, red.stop_ids.length);
  const a = g.features.find((f) => f.properties.id === "A");
  assert.deepEqual(a.geometry.coordinates, [red.stop_lon[S("A")], red.stop_lat[S("A")]]);
  assert.equal(a.properties.nombre, red.stop_nombres[S("A")]);
});

test("última guagua del día: la L1 a Cruce sale de A a las 8:00 y a las 8:08; la de las 8:08 es la última", () => {
  const L1 = 0, cruce = red.viaje_destino.indexOf("Cruce");
  const it = (min) => ({ tramos: [{ tipo: "andar" }, { tipo: "guagua", desde: S("A"), salida: min * 60, linea: L1, viaje: cruce }] });
  assert.deepEqual(ultimasDelDia(red, it(480), "2026-03-02"), []);
  assert.deepEqual(ultimasDelDia(red, it(488), "2026-03-02").map((l) => l.nombre), ["L1"]);
});
