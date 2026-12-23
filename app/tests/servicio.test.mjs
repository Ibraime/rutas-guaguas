// Servicio del Web Worker (app/src/servicio.js) probado en Node con los paquetes reales
// de los casos de referencia: carga desde red.bin.gz con SHA-256, búsqueda, plan,
// explicación y avisos de fecha.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import { atender, cargar, cargarPeatonal, cargarSitios, cargarTrazos } from "../src/servicio.js";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SINTETICA = join(RAIZ, "tests", "datos", "referencia", "sintetica");
const leerJson = (ruta) => JSON.parse(readFileSync(ruta, "utf-8"));

test("sin datos cargados, cualquier consulta da error", () => {
  assert.throws(() => atender({ tipo: "buscar", texto: "a" }), /Datos no cargados/);
});

test("un red.bin.gz que no corresponde al manifiesto se rechaza (SHA-256)", async () => {
  const m = leerJson(join(SINTETICA, "red.json"));
  const gz = readFileSync(join(SINTETICA, "red.bin.gz"));
  await assert.rejects(cargar({ ...m, sha256: "0".repeat(64) }, gz), /SHA-256/);
});

test("el paquete sin comprimir (como queda dentro del APK) también se carga, con su SHA-256", async () => {
  const m = leerJson(join(SINTETICA, "red.json"));
  const bin = readFileSync(join(SINTETICA, "red.bin"));
  const info = await cargar(m, bin);
  assert.equal(info.paradas, m.paradas.ids.length);
  await assert.rejects(cargar({ ...m, sha256: "0".repeat(64) }, bin), /SHA-256/);
});

test("carga, búsqueda, plan y explicación coinciden con los casos sintéticos", async () => {
  const m = leerJson(join(SINTETICA, "red.json"));
  const info = await cargar(m, readFileSync(join(SINTETICA, "red.bin.gz")));
  assert.equal(info.paradas, m.paradas.ids.length);
  const casos = leerJson(join(SINTETICA, "casos.json")).casos;

  const busq = casos.find((c) => c.id === "busqueda: 'mercado'");
  const r = atender({ tipo: "buscar", texto: "mercado" });
  // Lo que compara el oráculo, sin el campo extra de presentación (lineas_vista)
  assert.deepEqual({ normalizado: r.normalizado,
    grupos: r.grupos.map(({ paradas, nombre, lineas }) => ({ paradas, nombre, lineas })) }, busq.esperado);
  assert.deepEqual(r.grupos[0].lineas_vista.map((l) => l.nombre), ["L8"]);

  const lineas = atender({ tipo: "lineas" });
  assert.deepEqual(lineas.map((l) => l.nombre), ["L1", "L2", "L3", "L4", "L5", "L6", "L7", "L8"]);
  const l8 = lineas.find((l) => l.nombre === "L8");
  assert.deepEqual(atender({ tipo: "recorridos", linea: l8.indice }).map((x) => x.paradas.map((p) => p.id)),
    [["M1", "M3", "M2"]]);

  const base = casos.find((c) => c.id === "A-D base");
  const plan = atender({ tipo: "planificar", origen: { paradas: base.entrada.origen.paradas, nombre: "A" },
    destino: { paradas: base.entrada.destino.paradas, nombre: "D" }, fecha: base.entrada.fecha,
    hora: base.entrada.hora, opciones: base.entrada.opciones });
  const esperado = base.esperado.itinerarios;
  assert.equal(plan.itinerarios.length, esperado.length);
  plan.itinerarios.forEach((it, i) => {
    const t = esperado[i].tramos;
    assert.equal(it.salida, t[0].salida);
    assert.equal(it.llegada, t[t.length - 1].llegada);
    assert.equal(it.solo_andando, esperado[i].solo_andando);
  });
  assert.deepEqual(atender({ tipo: "explicar", linea: "L6" }), base.esperado.explicaciones.L6);
  assert.equal(typeof plan.ms, "number");
});

test("sitios: se buscan junto con las paradas y se dan al mapa", async () => {
  await cargar(leerJson(join(SINTETICA, "red.json")), readFileSync(join(SINTETICA, "red.bin.gz")));
  assert.deepEqual(atender({ tipo: "buscar", texto: "muelle" }).sitios, []); // aún sin sitios
  const datos = { formato: 1, fecha: "2026-12-01", tipos: ["mall"], sitios: [[0, 2810000, -1540000, "Centro Comercial El Muelle", []]] };
  assert.equal(await cargarSitios(gzipSync(JSON.stringify(datos))), 1);
  const r = atender({ tipo: "buscar", texto: "el muelle" });
  assert.equal(r.sitios[0].nombre, "Centro Comercial El Muelle");
  assert.ok(Array.isArray(r.grupos));
  assert.equal(atender({ tipo: "sitios_mapa" }).features.length, 1);
  await assert.rejects(cargarSitios(gzipSync(JSON.stringify({ formato: 9 }))), /otra versión/);
});

test("un punto (GPS o mapa) como origen: rutas con el tramo andando aproximado", async () => {
  await cargar(leerJson(join(SINTETICA, "red.json")), readFileSync(join(SINTETICA, "red.bin.gz")));
  const pedir = (punto) => atender({ tipo: "planificar", origen: { punto, nombre: "Mi ubicación" },
    destino: { paradas: [3], nombre: "D" }, fecha: "2026-11-24", hora: 7 * 3600 + 55 * 60, opciones: {} });
  const plan = pedir([28.1, -15.403]);
  assert.ok(plan.itinerarios.length > 0);
  for (const it of plan.itinerarios.filter((x) => !x.solo_andando)) {
    assert.equal(it.andando_aprox, true);
    assert.equal(it.tramos[0].aprox, true);
    assert.ok(it.tramos.slice(1).every((t) => !t.aprox));
  }
  assert.equal(pedir([28.5, -15.9]).origen.sin_paradas, true);
  assert.throws(() => pedir([NaN, 0]), /Coordenadas/);
});

test("avisos de fecha: festivo deducido y fuera de rango", async () => {
  const m = leerJson(join(SINTETICA, "red.json"));
  await cargar(m, readFileSync(join(SINTETICA, "red.bin.gz")));
  const caso = { origen: { paradas: [0] }, destino: { paradas: [3] }, hora: 8 * 3600, opciones: {} };
  const festivo = atender({ tipo: "planificar", ...caso, fecha: "2027-01-06" }).avisos;
  assert.equal(festivo.fuera_de_rango, false);
  assert.ok(festivo.textos.some((t) => t.includes("deducido")), festivo.textos.join(" | "));
  // Fuera del calendario exportado (2026-01-01 a 2027-01-31): el router no puede calcular
  assert.throws(() => atender({ tipo: "planificar", ...caso, fecha: "2028-06-01" }), /fuera del calendario/);
});

// Suite rápida (python -m pipeline.pruebas): sin los tests del paquete real de datos/app
const RAPIDA = process.env.PRUEBAS_RAPIDAS === "1";
const REAL = join(RAIZ, "datos", "app");
test("paquete real: carga desde red.bin.gz y plan de Teatro a Isla Perdida", {
  skip: RAPIDA ? "suite rápida" : existsSync(join(REAL, "referencia", "casos_reales.json")) ? false : "sin paquete real",
}, async () => {
  const info = await cargar(leerJson(join(REAL, "red.json")), readFileSync(join(REAL, "red.bin.gz")));
  assert.ok(info.paradas > 500);
  const caso = leerJson(join(REAL, "referencia", "casos_reales.json")).casos.find((c) => c.id === "Teatro-Isla Perdida");
  const plan = atender({ tipo: "planificar", origen: { paradas: caso.entrada.origen.paradas, nombre: "Teatro" },
    destino: { paradas: caso.entrada.destino.paradas, nombre: "Isla Perdida" }, fecha: caso.entrada.fecha,
    hora: caso.entrada.hora, opciones: {} });
  assert.deepEqual(plan.itinerarios.map((it) => it.lineas.map((l) => l.nombre).join(" > ")),
    caso.esperado.itinerarios.map((it) => it.resumen.split(" | ")[0]));
});

test("paquete real: la ruta del mapa lleva el mismo «Sal a las ...» que la lista (empieza andando)", {
  skip: RAPIDA ? "suite rápida" : existsSync(join(REAL, "trazos.bin.gz")) ? false : "sin paquete real",
}, async () => {
  await cargar(leerJson(join(REAL, "red.json")), readFileSync(join(REAL, "red.bin.gz")));
  await cargarTrazos(leerJson(join(REAL, "trazos.json")), readFileSync(join(REAL, "trazos.bin.gz")));
  const caso = leerJson(join(REAL, "referencia", "casos_reales.json")).casos.find((c) => c.id === "Teatro-Isla Perdida");
  // Desde un punto público (Parque Doramas): andar hasta la parada y después la guagua
  const plan = atender({ tipo: "planificar", origen: { punto: [28.1225, -15.4286], nombre: "Parque Doramas" },
    destino: { paradas: caso.entrada.destino.paradas, nombre: "Isla Perdida" }, fecha: caso.entrada.fecha, hora: caso.entrada.hora, opciones: {} });
  const i = plan.itinerarios.findIndex((it) => it.salir && !it.solo_andando);
  assert.ok(i >= 0, "alguna ruta empieza andando y luego va en guagua");
  const ruta = atender({ tipo: "mapa", ruta: i });
  // Mismo texto, aviso y hora (la de la cuenta atrás) que la lista
  assert.deepEqual(ruta.salir, plan.itinerarios[i].salir);
  assert.ok(Number.isFinite(ruta.salir.hora));
  assert.match(ruta.salir.texto, /^(Sal a las \d\d:\d\d|Vas justo: sal ya)$/);
  assert.equal(ruta.tramos[0].tipo, "andar");
});

test("paquete real: camino a pie desde la posición (seguimiento andando), igual que el del plan", {
  skip: RAPIDA ? "suite rápida" : existsSync(join(REAL, "peatonal.bin.gz")) ? false : "sin paquete real",
}, async () => {
  await cargar(leerJson(join(REAL, "red.json")), readFileSync(join(REAL, "red.bin.gz")));
  await cargarPeatonal(readFileSync(join(REAL, "peatonal.bin.gz")));
  await cargarTrazos(leerJson(join(REAL, "trazos.json")), readFileSync(join(REAL, "trazos.bin.gz")));
  const caso = leerJson(join(REAL, "referencia", "casos_reales.json")).casos.find((c) => c.id === "Teatro-Isla Perdida");
  // Desde un punto público (Parque Doramas) hasta la parada de subida de una ruta que empieza andando
  const doramas = [28.1225, -15.4286];
  const plan = atender({ tipo: "planificar", origen: { punto: doramas, nombre: "Parque Doramas" },
    destino: { paradas: caso.entrada.destino.paradas, nombre: "Isla Perdida" }, fecha: caso.entrada.fecha, hora: caso.entrada.hora, opciones: {} });
  const i = plan.itinerarios.findIndex((it) => it.salir && !it.solo_andando);
  const ruta = atender({ tipo: "mapa", ruta: i });
  const subida = ruta.tramos[1].paradas[0];
  const c = atender({ tipo: "camino_pie", lat: doramas[0], lon: doramas[1], parada: subida.id });
  assert.deepEqual([c.puntos[0], c.puntos.at(-1)], [doramas, [subida.lat, subida.lon]]);
  assert.ok(Math.abs(c.segundos - ruta.tramos[0].segundos) <= 1, `${c.segundos} s y ${ruta.tramos[0].segundos} s`);
  // Hasta un punto libre (el último tramo andando: hasta el destino), aquí el de la parada
  const p = atender({ tipo: "camino_pie", lat: doramas[0], lon: doramas[1], hasta: [subida.lat, subida.lon] });
  assert.deepEqual([p.puntos[0], p.puntos.at(-1)], [doramas, [subida.lat, subida.lon]]);
  assert.ok(Math.abs(p.segundos - c.segundos) <= 60, `${p.segundos} s y ${c.segundos} s`);
  // Hasta un punto a más de corte_m en recta (Tejeda; sin recorrer el grafo), o una parada que no existe: sin camino
  assert.equal(atender({ tipo: "camino_pie", lat: doramas[0], lon: doramas[1], hasta: [27.995, -15.6] }), null);
  assert.equal(atender({ tipo: "camino_pie", lat: doramas[0], lon: doramas[1], parada: "NO:EXISTE" }), null);
});

test("paquete real: «También» con otra primera guagua para la misma conexión (la 9 para la 44 de la 12, 20/01/2027)", {
  skip: RAPIDA ? "suite rápida" : existsSync(join(REAL, "red.bin.gz")) ? false : "sin paquete real",
}, async () => {
  await cargar(leerJson(join(REAL, "red.json")), readFileSync(join(REAL, "red.bin.gz")));
  // Del Hospital Insular al C.C. Alisios
  const [o, d] = ["MUN:96", "MUN:729"].map((id) => atender({ tipo: "lugar_ids", ids: [id] }));
  const v = atender({ tipo: "planificar", origen: { paradas: o.paradas, nombre: "o" }, destino: { paradas: d.paradas, nombre: "d" },
    fecha: "2027-01-20", hora: 12 * 3600 + 10 * 60, opciones: {} });
  const r12 = v.itinerarios.find((it) => it.lineas.map((l) => l.nombre).join(">") === "12>44");
  assert.ok(r12, v.itinerarios.map((it) => it.lineas.map((l) => l.nombre).join(">")).join(" | "));
  assert.deepEqual(r12.tambien.map((a) => [a.linea.nombre, a.parada]), [["9", null]]);
  // Reglas: otra línea, sale antes que la 1.ª guagua de la ruta; como mucho 2, de la más tardía
  for (const it of v.itinerarios) {
    const primera = it.tramos.find((t) => t.tipo === "guagua");
    assert.ok(it.tambien.length <= 2);
    for (const a of it.tambien) assert.ok(a.linea.nombre !== primera?.linea.nombre && a.hora < primera.salida, JSON.stringify(a));
    assert.deepEqual(it.tambien.map((a) => a.hora), it.tambien.map((a) => a.hora).sort((x, y) => y - x));
  }
});
