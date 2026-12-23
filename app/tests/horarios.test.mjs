// Horas de cada tarjeta (horarios.js y tarjetas de servicio.js): la anterior, la elegida y las 2
// siguientes, con la ruta recalculada. Con la red sintética y, si está, con el paquete real.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

import { crearRed } from "../src/paquete.js";
import { atender, cargar, cargarPeatonal, cargarTrazos } from "../src/servicio.js";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SINTETICA = join(RAIZ, "tests", "datos", "referencia", "sintetica");
const REAL = join(RAIZ, "datos", "app");
const leerJson = (ruta) => JSON.parse(readFileSync(ruta, "utf-8"));
const h = (t) => Number(t.slice(0, 2)) * 3600 + Number(t.slice(3)) * 60;
const hhmm = (s) => `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor(s % 3600 / 60)).padStart(2, "0")}`;
const lineas = (it) => it.lineas.map((l) => l.nombre).join("+");
/** Tarjeta (y no de plan B) cuya ruta por defecto usa esas líneas. */
const tarjeta = (v, nombre) => v.tarjetas.find((t) => lineas(v.itinerarios[t.rutas[0]]) === nombre);

test("red sintética: horas en orden, 1 elegida que es la del router y rutas con las mismas líneas", async () => {
  await cargar(leerJson(join(SINTETICA, "red.json")), readFileSync(join(SINTETICA, "red.bin.gz")));
  const v = atender({ tipo: "planificar", origen: { paradas: [0] }, destino: { paradas: [3] }, fecha: "2026-03-02", hora: h("07:55"), opciones: {} });
  assert.ok(v.tarjetas.length >= 2);
  for (const t of v.tarjetas) {
    assert.equal(t.horas.filter((x) => x.tipo === "elegida").length, 1);
    assert.ok(t.horas.filter((x) => x.tipo === "anterior").length <= 1 && t.horas.length <= 4);
    t.horas.forEach((x, k) => {
      if (k) assert.ok(x.hora > t.horas[k - 1].hora);
      for (const o of x.opciones) {
        assert.equal(lineas(o.it), lineas(v.itinerarios[o.ruta]));
        assert.equal(o.it.tramos.find((y) => y.tipo === "guagua").salida, x.hora);
      }
    });
  }
  // L1+L2: la L1 de las 8:08 es la del router; la de las 8:00 es la anterior y coge la misma L2 o una de antes
  const l1 = tarjeta(v, "L1+L2"), e = l1.horas.find((x) => x.tipo === "elegida");
  assert.equal(hhmm(e.hora), "08:08");
  assert.equal(hhmm(l1.horas[0].hora), "08:00");
  assert.ok(l1.horas[0].opciones[0].it.llegada <= e.opciones[0].it.llegada);
});

const opcionesReales = {
  skip: process.env.PRUEBAS_RAPIDAS === "1" ? "suite rápida" : existsSync(join(REAL, "red.bin.gz")) ? false : "sin paquete real",
};

test("paquete real: la 25 y la 91 del Mercado de Vegueta a Informática, cada una en 1 tarjeta con sus horas (20/01/2027)", opcionesReales, async () => {
  const m = leerJson(join(REAL, "red.json"));
  await cargar(m, readFileSync(join(REAL, "red.bin.gz")));
  const o = atender({ tipo: "lugar_ids", ids: ["MUN:895"] }), d = atender({ tipo: "lugar_ids", ids: ["MUN:605"] });
  const v = atender({ tipo: "planificar", origen: { paradas: o.paradas }, destino: { paradas: d.paradas }, fecha: "2027-01-20", hora: h("11:10"), opciones: {} });
  const horas = (t) => t.horas.map((x) => `${x.tipo} ${hhmm(x.hora)}`);
  assert.deepEqual(horas(tarjeta(v, "25")), ["anterior 10:59", "elegida 11:14", "siguiente 11:29", "siguiente 11:44"]);
  const b = v.tarjetas.filter((t) => t.plan_b && lineas(v.itinerarios[t.rutas[0]]).startsWith("91+"));
  assert.equal(b.length, 1);
  assert.deepEqual(horas(b[0]), ["anterior 11:02", "elegida 11:14", "siguiente 11:25", "siguiente 11:37"]);
  assert.ok(b[0].rutas.every((i) => v.itinerarios[i].plan_b));
  assert.ok(b[0].horas.every((x) => x.opciones.every((y) => y.it.plan_b === v.itinerarios[b[0].rutas[0]].plan_b)));
  const con = (k) => b[0].horas[k].opciones.map((x) => lineas(x.it));
  for (const k of [0, 1, 2, 3]) for (const l of ["91+26", "91+48"]) assert.ok(con(k).includes(l), `${l} a las ${hhmm(b[0].horas[k].hora)}`);
  const adicionales = atender({ tipo: "info" }).operadores.filter((x) => !x.principal).map((x) => x.id);
  if (adicionales.length) {
    assert.ok(b[0].horas[1].opciones.some((x) => x.it.lineas.some((l) => adicionales.includes(l.operador))), "las de otro operador también salen");
  }
  // Otra hora: llegada y trasbordo recalculados, y es la que dibuja el mapa
  const la26 = (k) => b[0].horas[k].opciones.find((x) => lineas(x.it) === "91+26");
  assert.ok(la26(3).it.llegada > la26(1).it.llegada);
  await cargarTrazos(leerJson(join(REAL, "trazos.json")), readFileSync(join(REAL, "trazos.bin.gz")));
  const mapa = atender({ tipo: "mapa", ruta: la26(3).ruta, hora: b[0].horas[3].hora });
  assert.equal(hhmm(mapa.tramos.find((t) => t.tipo === "guagua").paradas[0].hora ?? b[0].horas[3].hora), "11:37");
});

test("paquete real: desde un punto junto a Ingenierías y junto a la Biblioteca Universitaria, la 26 y la 48 en 1 tarjeta cada una y sin horas inalcanzables", opcionesReales, async () => {
  const m = leerJson(join(REAL, "red.json")), gz = readFileSync(join(REAL, "red.bin.gz"));
  await cargar(m, gz);
  await cargarPeatonal(readFileSync(join(REAL, "peatonal.bin.gz")));
  const red = crearRed(m, new Uint8Array(gunzipSync(gz)).buffer);
  const d = atender({ tipo: "lugar_ids", ids: ["MUN:496"] }), hora = h("10:40");
  for (const [id, norte, este] of [["MUN:731", 0, 0.0004], ["MUN:688", -0.0004, 0]]) {
    const s = red.stop_ids.indexOf(id);
    const v = atender({ tipo: "planificar", origen: { punto: [red.stop_lat[s] + norte, red.stop_lon[s] + este] },
      destino: { paradas: d.paradas }, fecha: "2027-01-20", hora, opciones: {} });
    for (const l of ["26", "48"]) {
      const suyas = v.tarjetas.filter((t) => t.plan_b && lineas(v.itinerarios[t.rutas[0]]).startsWith(`${l}+`));
      assert.equal(suyas.length, 1, `${id}: tarjetas de la ${l}`);
      const combos = new Set(suyas[0].rutas.map((i) => lineas(v.itinerarios[i])));
      for (const c of [`${l}+91`, `${l}+7`]) assert.ok(combos.has(c), `${id}: falta ${c}`);
      // La hora elegida es de una guagua a la que da tiempo a llegar andando
      const elegida = suyas[0].horas.find((x) => x.tipo === "elegida");
      assert.ok(elegida.opciones.every((o) => o.it.tramos[0].salida >= hora), `${id}: la ${l} elegida ya ha pasado`);
    }
  }
});
