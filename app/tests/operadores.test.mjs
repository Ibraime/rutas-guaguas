// Operadores de los datos (operadores.js): nombre, prefijo, color y avisos salen del manifiesto, y
// con un solo operador nada habla de otro.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import {
  comparadorLineas, gruposPorOperador, opcionesOperador, operadoresDe, textoEjemplo, textoEstimada, textoRecorridos,
} from "../src/operadores.js";
import { buscarLineas, opciones, parametrosDe, planificar, lugarDeParadas } from "../src/planificador.js";
import { atender, cargar } from "../src/servicio.js";
import { lineaVista, listaLineas } from "../src/vista.js";
import { OPERADORES, SINTETICA, redDeViajes, redSintetica } from "./apoyo.mjs";

const DOS = Object.values(operadoresDe({ operadores_info: OPERADORES })), UNO = DOS.slice(0, 1);
const leer = (carpeta) => [JSON.parse(readFileSync(join(carpeta, "red.json"), "utf-8")), readFileSync(join(carpeta, "red.bin.gz"))];

test("el principal va primero aunque el manifiesto lo traiga después", () => {
  const { municipales, otro } = OPERADORES;
  assert.deepEqual(Object.keys(operadoresDe({ operadores_info: { otro, municipales } })), ["municipales", "otro"]);
});

test("un paquete antiguo, sin operadores_info: nombre y prefijo salen del id", () => {
  const ops = operadoresDe({ operadores: ["otro", "municipales"] });
  assert.deepEqual(Object.values(ops).map((o) => [o.id, o.nombre, o.corto, o.letra, o.prefijo, o.principal]),
    [["municipales", "Guaguas Municipales", "Municipales", "M", "", true], ["otro", "Otro", "Otro", "O", "O", false]]);
  assert.deepEqual(ops.otro.textos, {});
});

test("filtro y textos con 2 operadores", () => {
  assert.deepEqual(opcionesOperador(DOS), [["ambos", "Municipales y Otra"], ["municipales", "Solo Guaguas Municipales"], ["otro", "Solo Otra Empresa"]]);
  assert.equal(textoEstimada(DOS), "≈ hora estimada: Otra solo publica la salida desde la cabecera");
  assert.equal(textoEjemplo(DOS), "p. ej. 17 o X12");
  assert.equal(textoRecorridos(DOS), "Guaguas Municipales: los de sus datos oficiales. Otra Empresa: aproximados, el camino más corto.");
});

test("con un solo operador, ni filtro ni textos de otro", () => {
  assert.deepEqual(opcionesOperador(UNO), []);
  assert.equal(textoEstimada(UNO), "≈ hora estimada");
  assert.equal(textoEjemplo(UNO), "p. ej. 17");
  assert.equal(textoRecorridos(UNO), "Guaguas Municipales: los de sus datos oficiales.");
});

test("info() solo da los operadores con líneas en los datos", async () => {
  assert.deepEqual((await cargar(...leer(SINTETICA))).operadores.map((o) => o.id), ["municipales"]);
  assert.deepEqual((await cargar(...leer(`${SINTETICA}_operadores`))).operadores.map((o) => o.id), ["municipales", "otro"]);
  assert.deepEqual(atender({ tipo: "info" }).operadores.map((o) => o.nombre), ["Guaguas Municipales", "Otra Empresa"]);
});

test("nombre, color y orden de las líneas de cada operador", () => {
  const v = (linea, operador) => ({ linea, operador, paradas: ["P", "Q"], horas: [36000, 36600] });
  const red = redDeViajes(["P", "Q"], [v("2", "otro"), v("10"), v("1", "otro"), v("9")]);
  assert.deepEqual(listaLineas(red).map((l) => l.nombre), ["9", "10", "X1", "X2"]);
  assert.deepEqual([lineaVista(red, 0).color, lineaVista(red, 0).texto], ["1D5C8C", "FFFFFF"]);   // el de su operador
  assert.equal(lineaVista(red, 1).color, "5F6368");                                              // sin dato
  red.linea_colores[0] = "AA0000";                                                               // el del GTFS manda
  assert.equal(lineaVista(red, 0).color, "AA0000");
  assert.deepEqual([{ operador: "otro", nombre: "X1" }, { operador: "municipales", nombre: "9" }].sort(comparadorLineas(red)).map((l) => l.nombre), ["9", "X1"]);
  assert.deepEqual(buscarLineas(red, "x2"), [0]);
  assert.deepEqual(buscarLineas(red, "M10"), [1]);
});

test("rutas de una tarjeta en un grupo por operador; con uno solo, un grupo", () => {
  const ruta = (...ops) => ({ it: { lineas: ops.map((operador) => ({ operador })) } });
  const a = ruta("municipales", "municipales"), b = ruta("municipales", "otro"), c = ruta("otro", "municipales");
  assert.deepEqual(gruposPorOperador(DOS, [a, b, c]), [["Municipales", [a, c]], ["Otra", [b]]]);   // la 1.ª guagua no cuenta
  assert.deepEqual(gruposPorOperador(DOS, [a, c]), [["Municipales", [a, c]]]);
  assert.deepEqual(gruposPorOperador(UNO, [a]), [["Municipales", [a]]]);
});

test("un operador que no está en los datos se rechaza al planificar", () => {
  const red = redSintetica();
  assert.throws(() => planificar(red, lugarDeParadas(red, [0], ""), lugarDeParadas(red, [3], ""), "2026-11-24", 8 * 3600,
    parametrosDe(red.manifiesto.parametros), opciones({ operador: "nadie" })), /Operador desconocido: nadie/);
});
