// Próximas salidas de una parada (salidas.js) sobre la red sintética de los casos de referencia.
// Lunes 2026-03-02: servicio LA; domingo 2026-03-08: FE; sábado 2026-03-07: ninguno.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { crearRed, diasEntre, sumarDias } from "../src/paquete.js";
import { finDelDia, paradasGeojson, proximasSalidas, ultimasDelDia } from "../src/salidas.js";
import { redDeViajes } from "./apoyo.mjs";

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

test("las horas estimadas se marcan", () => {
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

test("última guagua, de noche: la de las 24:30 del lunes, vista a las 23:00", () => {
  const it = (s, linea, destino, hora) => ({ tramos: [{ tipo: "guagua", desde: S(s), salida: hora, linea, viaje: red.viaje_destino.indexOf(destino) }] });
  assert.deepEqual(ultimasDelDia(red, it("G", 6, "Hospital", 24.5 * 3600), "2026-03-02").map((l) => l.nombre), ["L7"]);
});

test("última guagua, de día: con otra varias horas después, no es la última", () => {
  const dia = redDeViajes(["P", "Q"], [8, 14, 22].map((hora) => ({ linea: "N", paradas: ["P", "Q"], horas: [hora * 3600, hora * 3600 + 600] })));
  const it = (hora) => ({ tramos: [{ tipo: "guagua", desde: 0, salida: hora * 3600, linea: 0, viaje: 0 }] });
  assert.deepEqual([8, 14, 22].map((hora) => ultimasDelDia(dia, it(hora), "2026-03-03").length), [0, 0, 1]);
});

test("última guagua, consultando de madrugada: cuenta hasta las 4:00 de ese día, no las de la noche siguiente", () => {
  // Martes a las 00:10: sale la L7 de las 00:30 (la de las 24:30 del lunes) y no hay otra hasta la noche siguiente
  assert.deepEqual(resumen(proximasSalidas(red, [S("G")], "2026-03-03", 10 * 60)), [["L7", "Hospital", ["0:30"]]]);
  const it = { tramos: [{ tipo: "guagua", desde: S("G"), salida: 30 * 60, linea: 6, viaje: red.viaje_destino.indexOf("Hospital") }] };
  assert.deepEqual(ultimasDelDia(red, it, "2026-03-03").map((l) => l.nombre), ["L7"]);
});

test("última guagua, de madrugada: con otra antes de las 4:00, no es la última", () => {
  const noche = redDeViajes(["P", "Q"], [25, 75].map((min) => ({ linea: "N", paradas: ["P", "Q"], horas: [86400 + min * 60, 86400 + min * 60 + 600] })));
  const it = { tramos: [{ tipo: "guagua", desde: 0, salida: 25 * 60, linea: 0, viaje: 0 }] };
  assert.deepEqual(ultimasDelDia(noche, it, "2026-03-03"), []);
});

test("fin del día: las primeras 4:00 después de la salida", () => {
  const h = 3600;
  assert.deepEqual([0, 4 * h - 1, 4 * h, 23 * h, 24 * h, 28 * h - 1, 28 * h, 30 * h].map((s) => finDelDia(s) / h), [4, 4, 28, 28, 28, 28, 52, 52]);
  assert.equal(finDelDia(-600), 4 * h);   // sale a las 23:50 del día de antes de la consulta
});

test("última guagua, justo a las 3:59 y a las 4:00: la primera es de la noche; la segunda, del día que empieza", () => {
  // La N sale a las 3:59, 4:00 y 12:00. Tras la de las 3:59 hay otra en 1 min; tras la de
  // las 4:00, otra a mediodía; tras la de mediodía, la de las 3:59 de la noche siguiente, que aún es de ese día
  const minutos = [239, 240, 720];
  const dia = redDeViajes(["P", "Q"], minutos.map((m) => ({ linea: "N", paradas: ["P", "Q"], horas: [m * 60, m * 60 + 600] })));
  const it = (min) => ({ tramos: [{ tipo: "guagua", desde: 0, salida: min * 60, linea: 0, viaje: 0 }] });
  assert.deepEqual(minutos.map((m) => ultimasDelDia(dia, it(m), "2026-03-03").length), [0, 0, 0]);
  // Sin la de las 4:00, la de las 3:59 es la última de la noche, aunque haya otra a mediodía
  const noche = redDeViajes(["P", "Q"], [239, 720].map((m) => ({ linea: "N", paradas: ["P", "Q"], horas: [m * 60, m * 60 + 600] })));
  assert.equal(ultimasDelDia(noche, it(239), "2026-03-03").length, 1);
  // ...pero si la siguiente sale en menos de 1 h, no se dice que no hay otra, aunque pase de las 4:00
  const pegada = redDeViajes(["P", "Q"], [239, 260].map((m) => ({ linea: "N", paradas: ["P", "Q"], horas: [m * 60, m * 60 + 600] })));
  assert.equal(ultimasDelDia(pegada, it(239), "2026-03-03").length, 0);
});

test("última guagua, consultando de noche una que sale por la mañana: cuentan las del resto de ese día", () => {
  // A las 23:00, la primera de mañana es a las 5:00 y la siguiente, a las 7:00: no es la última; la de las 22:00 de mañana, sí
  const dia = redDeViajes(["P", "Q"], [5, 7, 22].map((hora) => ({ linea: "N", paradas: ["P", "Q"], horas: [hora * 3600, hora * 3600 + 600] })));
  const it = (hora) => ({ tramos: [{ tipo: "guagua", desde: 0, salida: (24 + hora) * 3600, linea: 0, viaje: 0 }] });
  assert.deepEqual([5, 7, 22].map((hora) => ultimasDelDia(dia, it(hora), "2026-03-03").length), [0, 0, 1]);
  // La de las 23:30 de mañana, con otra a la 1:00 de pasado mañana (de ese día en el horario): tampoco
  const cruza = redDeViajes(["P", "Q"], [23.5, 1].map((hora) => ({ linea: "N", paradas: ["P", "Q"], horas: [hora * 3600, hora * 3600 + 600] })));
  assert.deepEqual([1, 23.5].map((hora) => ultimasDelDia(cruza, it(hora), "2026-03-03").length), [1, 0]);
});

test("primer y último día del calendario: falta el día de antes o el de después, pero salen los del propio día", () => {
  // El paquete añade 1 día a cada lado del rango: del 31/12/2025 (sin servicio en el GTFS) al lunes 01/02/2027
  const { primer_dia: primero, dias } = red.manifiesto.calendario, ultimo = sumarDias(primero, dias - 1);
  assert.deepEqual([primero, ultimo], ["2025-12-31", "2027-02-01"]);
  // Con el primer día en un lunes con servicio, el de antes ya no está: sale lo del lunes, menos lo de esa madrugada
  const lunes = { ...red, servicios_por_dia: red.servicios_por_dia.subarray(diasEntre(primero, "2026-03-02")),
    manifiesto: { ...red.manifiesto, calendario: { ...red.manifiesto.calendario, primer_dia: "2026-03-02", dias: 7 } } };
  for (const [r, fecha] of [[lunes, "2026-03-02"], [red, ultimo]]) {
    const x = proximasSalidas(r, [S("A")], fecha, 8 * 3600 + 300);
    assert.equal(x.sin_datos, false, fecha);
    assert.deepEqual(resumen(x), [["L1", "Cruce", ["8:08"]]], fecha);
    assert.deepEqual(resumen(proximasSalidas(r, [S("G")], fecha, 23 * 3600)), [["L7", "Hospital", ["24:30"]]], fecha);
  }
  // El día de antes del primero y el de después del último ya no tienen horario
  for (const fecha of [sumarDias(primero, -1), sumarDias(ultimo, 1)]) assert.equal(proximasSalidas(red, [S("A")], fecha, 8 * 3600).sin_datos, true, fecha);
});
