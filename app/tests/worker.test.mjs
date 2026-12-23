// El Web Worker (worker.js) en Node, con un `self` y un `fetch` falsos y el paquete sintético:
// orden de las respuestas cuando llegan varios mensajes mientras se descargan los trazados.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createHash } from "node:crypto";

import { SINTETICA, redSintetica } from "./apoyo.mjs";

/**
 * Trazados de la red sintética: cada ruta, en recta de parada a parada, y ningún camino a pie.
 * @param {object} red red sintética.
 * @returns {{manifiesto: object, binario: Buffer}} trazos.json y trazos.bin.
 */
function trazosRectos(red) {
  const rutas = Array.from(red.ruta_linea, (_, r) => Array.from({ length: red.ruta_n_paradas[r] },
    (_x, q) => red.ruta_paradas[red.ruta_paradas_ini[r] + q]));
  const e5 = (s) => [Math.round(red.stop_lat[s] * 1e5), Math.round(red.stop_lon[s] * 1e5)];
  const saltos = (eje) => rutas.flatMap((ss) => ss.map((s, q) => (q ? e5(s)[eje] - e5(ss[q - 1])[eje] : 0)));
  const ini = rutas.map((_, r) => red.ruta_paradas_ini[r]);
  const datos = [
    ["trazo_ini", Uint32Array, ini], ["trazo_paradas_ini", Uint32Array, ini], ["camino_dclave", Uint32Array, []],
    ["trazo_lat0", Int32Array, rutas.map((ss) => e5(ss[0])[0])], ["trazo_lon0", Int32Array, rutas.map((ss) => e5(ss[0])[1])],
    ["viaje_trazo", Uint16Array, rutas.flatMap((_, r) => Array(red.ruta_n_viajes[r]).fill(r))],
    ["trazo_n", Uint16Array, rutas.map((ss) => ss.length)], ["parada_vertice", Uint16Array, rutas.flatMap((ss) => ss.map((_, q) => q))],
    ["punto_dlat", Int16Array, saltos(0)], ["punto_dlon", Int16Array, saltos(1)], ["camino_n", Uint16Array, []],
    ["camino_dlat", Int16Array, []], ["camino_dlon", Int16Array, []], ["parada_recta", Uint8Array, rutas.flat().map(() => 0)],
  ];
  const trozos = [], arrays = [];
  let desplazamiento = 0;
  for (const [nombre, Tipo, valores] of datos) {   // de 4, 2 y 1 bytes, en ese orden: todos alineados
    const a = Tipo.from(valores);
    arrays.push({ nombre, tipo: Tipo.name, desplazamiento, longitud: a.length });
    trozos.push(Buffer.from(a.buffer));
    desplazamiento += a.byteLength;
  }
  const binario = Buffer.concat(trozos);
  return { binario, manifiesto: { formato: 1, bytes_bin: binario.length, arrays, red_sha256: red.manifiesto.sha256,
    sha256: createHash("sha256").update(binario).digest("hex") } };
}

/**
 * Carga worker.js con el paquete sintético; los trazados no se sirven hasta llamar a soltar().
 * @returns {Promise<{pedir: function(object): Promise<object>, soltar: function(): void, quitar: function(): void}>}
 */
async function arrancarWorker() {
  const { manifiesto, binario } = trazosRectos(redSintetica()), esperan = new Map(), fetchDeAntes = globalThis.fetch;
  let soltar;
  const sueltos = new Promise((ok) => { soltar = ok; });
  globalThis.fetch = async (url) => {
    const f = url.split("/").at(-1);
    if (f.startsWith("trazos")) await sueltos;
    if (f === "trazos.json") return new Response(JSON.stringify(manifiesto));
    if (f === "trazos.bin.gz") return new Response(binario);
    return f.startsWith("red.") ? new Response(readFileSync(join(SINTETICA, f))) : new Response("", { status: 404 });
  };
  globalThis.self = { postMessage: (m) => { esperan.get(m.id)(m); } };
  await import("../src/worker.js");
  let id = 0;
  const pedir = (msg) => new Promise((ok) => { esperan.set(++id, ok); globalThis.self.onmessage({ data: { id, ...msg } }); });
  return { pedir, soltar, quitar: () => { globalThis.fetch = fetchDeAntes; delete globalThis.self; } };
}

test("Worker: el mapa pedido antes de otra búsqueda no enseña la ruta de la nueva", async (t) => {
  const w = await arrancarWorker(), ids = redSintetica().stop_ids;
  /** Pide una búsqueda entre 2 paradas. */
  const buscar = (o, d, hora) => w.pedir({ tipo: "planificar", origen: { paradas: [ids.indexOf(o)], nombre: o },
    destino: { paradas: [ids.indexOf(d)], nombre: d }, fecha: "2026-11-24", hora, opciones: {} });
  try {
    assert.equal((await w.pedir({ tipo: "cargar", base: "http://prueba/" })).ok, true);
    assert.ok((await buscar("A", "D", 28500)).resultado.itinerarios.length);
    const mapa = w.pedir({ tipo: "mapa", ruta: 0 });           // se queda esperando a los trazados
    const nueva = await buscar("G", "H", 86400);
    assert.ok(nueva.resultado.itinerarios.length);             // y la búsqueda nueva se atiende antes
    w.soltar();
    const r = await mapa;
    await t.test("la ruta es la de su búsqueda, o se rechaza", () => {
      if (r.ok) assert.deepEqual([r.resultado.origen, r.resultado.destino], ["A", "D"]);
      else assert.match(r.error, /búsqueda anterior/);
    });
    // Sin otra búsqueda en medio, la ruta es la del plan que hay
    const m = await w.pedir({ tipo: "mapa", ruta: 0 });
    assert.equal(m.ok, true, m.error);
    assert.deepEqual([m.resultado.origen, m.resultado.destino], ["G", "H"]);
    // Con su número: el de la búsqueda vale y el de la anterior se rechaza, aunque llegue después
    const { consulta } = nueva.resultado;
    assert.equal((await w.pedir({ tipo: "mapa", ruta: 0, consulta })).ok, true);
    const vieja = await w.pedir({ tipo: "mapa", ruta: 0, consulta: consulta - 1 });
    assert.equal(vieja.ok, false);
    assert.match(vieja.error, /búsqueda anterior/);
    // Una búsqueda que falla no cambia la que hay: su ruta se puede seguir dibujando
    const mala = await w.pedir({ tipo: "planificar", origen: { punto: [999, 0] }, destino: { paradas: [0] }, fecha: "2026-11-24", hora: 28500, opciones: {} });
    assert.equal(mala.ok, false);
    assert.equal((await w.pedir({ tipo: "mapa", ruta: 0, consulta })).ok, true);
  } finally {
    w.quitar();
  }
});
