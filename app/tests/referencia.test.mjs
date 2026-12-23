// El router en JS debe dar EXACTAMENTE lo mismo que el de Python (el oráculo) en todos los
// casos de referencia de pipeline/casos_referencia.py.
// Ejecutar: node --test app/tests/   (o, dentro de app/: npm test)

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

import { divmod } from "../src/geo.js";
import { crearRed } from "../src/paquete.js";
import { desdePunto, leerPeatonal, nodosDeParadas } from "../src/peatonal.js";
import {
  buscarParadas, domina, explicarLinea, lugarDeCoordenadas, lugarDeParadas, nombreLinea, opciones, parametrosDe, planificar,
  seleccionar,
} from "../src/planificador.js";
import { Itinerario, Tramo } from "../src/raptor.js";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CONJUNTOS = [
  ["sintética", join(RAIZ, "tests", "datos", "referencia", "sintetica"), "casos.json"],
  ["sintética con márgenes", join(RAIZ, "tests", "datos", "referencia", "sintetica_margenes"), "casos.json"],
  ["sintética con 2 operadores", join(RAIZ, "tests", "datos", "referencia", "sintetica_operadores"), "casos.json"],
  ["sintética con empate", join(RAIZ, "tests", "datos", "referencia", "sintetica_empate"), "casos.json"],
  ["sintética con accesos", join(RAIZ, "tests", "datos", "referencia", "sintetica_accesos"), "casos.json"],
  ["sintética con grafo peatonal", join(RAIZ, "tests", "datos", "referencia", "sintetica_peatonal"), "casos.json"],
  ["sintética con una guagua que vuelve", join(RAIZ, "tests", "datos", "referencia", "sintetica_vuelta"), "casos.json"],
  ["real", join(RAIZ, "datos", "app"), join("referencia", "casos_reales.json")],
];

/**
 * Lee un paquete (red.json + red.bin y, si el manifiesto lo trae, peatonal.bin.gz) del disco.
 * @param {string} carpeta carpeta del paquete.
 * @returns {object} red.
 */
function leerRed(carpeta) {
  const manifiesto = JSON.parse(readFileSync(join(carpeta, "red.json"), "utf-8"));
  const buf = readFileSync(join(carpeta, "red.bin"));
  // Copia a un ArrayBuffer propio: los Buffer de Node pueden empezar a mitad de otro buffer
  const red = crearRed(manifiesto, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  if (manifiesto.peatonal) {
    const bin = gunzipSync(readFileSync(join(carpeta, "peatonal.bin.gz")));
    assert.equal(createHash("sha256").update(bin).digest("hex"), manifiesto.peatonal.sha256, "peatonal.bin.gz de otro paquete");
    red.peatonal = leerPeatonal(bin);
    red.peatonal_nodo = nodosDeParadas(red.peatonal, red.stop_ids);
  }
  return red;
}

/**
 * "HH:MM" con "+d" si es de otro día (formato de _resumen en casos_referencia.py).
 * @param {number} s segundos.
 * @returns {string}
 */
function hhmmResumen(s) {
  const [d, r] = divmod(s, 86400);
  const t = `${String(Math.floor(r / 3600)).padStart(2, "0")}:${String(Math.floor(r % 3600 / 60)).padStart(2, "0")}`;
  return d ? `${t}+${d}` : t;
}

/**
 * Texto legible de un itinerario (como _resumen de Python).
 * @param {object|null} red red (null = líneas como número, casos hechos a mano).
 * @param {Itinerario} it itinerario.
 * @returns {string}
 */
function resumen(red, it) {
  const nombre = red ? (l) => nombreLinea(red, l) : (l) => String(l);
  const lineas = it.guaguas.map((t) => nombre(t.linea)).join(" > ") || "andando";
  return `${lineas} | ${hhmmResumen(it.salida)}-${hhmmResumen(it.llegada)} | trasb ${it.trasbordos} | andar ${it.segundosAndando} s`;
}

const tramoJson = (t) => ({ tipo: t.tipo, desde: t.desde, hasta: t.hasta, salida: t.salida, llegada: t.llegada,
  ruta: t.ruta, linea: t.linea, viaje: t.viaje, dia: t.dia, pos_subida: t.pos_subida, pos_bajada: t.pos_bajada });
const itJson = (red, it) => ({ resumen: resumen(red, it), solo_andando: it.solo_andando,
  linea_forzada: it.linea_forzada, tramos: it.tramos.map(tramoJson) });
const refJson = (red, it) => (it === null ? null : {
  resumen: resumen(red, it),
  firma: it.solo_andando ? "andando" : it.guaguas.map((t) => [t.viaje, t.dia]),
  combinacion: it.solo_andando ? ["andando"] : it.guaguas.map((t) => t.linea),
  salida: it.salida, llegada: it.llegada,
});
const descJson = (red, d) => ({ motivo: d.motivo, detalle: d.detalle, itinerario: refJson(red, d.itinerario),
  frente_a: refJson(red, d.frente_a) });
const lugarJson = (l) => ({ lat: l.lat, lon: l.lon, paradas: l.paradas.map(([s, seg]) => [s, seg]),
  propias: [...l.paradas_propias], lejos: l.lejos.map(([s, seg]) => [s, seg]) });

/**
 * Lugar de la entrada de un caso: por paradas o por coordenadas.
 * @param {object} red red.
 * @param {object} e entrada.origen o entrada.destino.
 * @param {object} p parámetros.
 * @returns {object} lugar.
 */
function lugarDe(red, e, p) {
  return e.paradas ? lugarDeParadas(red, e.paradas, "") : lugarDeCoordenadas(red, e.coords[0], e.coords[1], "", p);
}

/**
 * Ejecuta un caso con el router en JS y devuelve el resultado en el formato de "esperado".
 * @param {object} red red.
 * @param {object} caso caso de referencia.
 * @returns {object}
 */
function ejecutar(red, caso) {
  const e = caso.entrada;
  const p = parametrosDe(red.manifiesto.parametros);
  if (caso.tipo === "busqueda") return buscarParadas(red, e.texto);
  if (caso.tipo === "peatonal") {
    const pie = desdePunto(red.peatonal, e.lat, e.lon), paradas = {};
    red.peatonal_nodo.forEach((n, s) => { if (n >= 0 && pie.dist[n] >= 0) paradas[String(s)] = pie.dist[n]; });
    return { enganche: pie.enganche, fuentes: pie.fuentes, paradas, alcanzados: pie.dist.filter((d) => d >= 0).length };
  }
  if (caso.tipo === "seleccion") {
    const itinerarios = (lista) => lista.map((c) => new Itinerario(c.tramos.map((t) => new Tramo(t.tipo, t.desde, t.hasta,
      t.salida, t.llegada, t)), c.solo_andando, c.linea_forzada));
    const [mostrados, desc] = seleccionar(itinerarios(e.candidatos), e.hora, p, opciones(e.opciones), e.max_tramo_s,
      () => null, itinerarios(e.candidatos_b ?? []));
    return { itinerarios: mostrados.map((it) => refJson(null, it)), descartadas: desc.map((d) => descJson(null, d)) };
  }
  const origen = lugarDe(red, e.origen, p), destino = lugarDe(red, e.destino, p);
  const plan = planificar(red, origen, destino, e.fecha, e.hora, p, opciones(e.opciones));
  const explicaciones = {};
  for (const l of e.explicar) explicaciones[l] = explicarLinea(red, plan, l);
  return {
    origen: lugarJson(origen), destino: lugarJson(destino), modo: plan.modo, ejecuciones: plan.ejecuciones,
    lineas_origen: plan.lineas_origen, lineas_destino: plan.lineas_destino,
    itinerarios: plan.itinerarios.map((it) => itJson(red, it)),
    descartadas: plan.descartadas.map((d) => descJson(red, d)),
    explicaciones,
  };
}

/**
 * Primera diferencia entre 2 valores JSON, como "ruta: obtenido != esperado" (o null).
 * @param {*} a obtenido.
 * @param {*} b esperado.
 * @param {string} ruta ruta actual.
 * @returns {string|null}
 */
function primeraDiferencia(a, b, ruta = "") {
  if (Object.is(a, b)) return null;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return `${ruta}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return `${ruta}: tipos distintos`;
  const claves = new Set([...Object.keys(a), ...Object.keys(b)]);
  if (Array.isArray(a) && a.length !== b.length) return `${ruta}: longitud ${a.length} != ${b.length}`;
  for (const k of claves) {
    const d = primeraDiferencia(a[k], b[k], `${ruta}.${k}`);
    if (d) return d;
  }
  return null;
}

// Suite rápida (python -m pipeline.pruebas): sin los casos del paquete real de datos/app
const RAPIDA = process.env.PRUEBAS_RAPIDAS === "1";

for (const [nombre, carpeta, fichero] of CONJUNTOS) {
  const ruta = join(carpeta, fichero);
  if (RAPIDA && nombre === "real") {
    test(`casos ${nombre}`, { skip: "suite rápida" }, () => {});
    continue;
  }
  if (!existsSync(ruta)) {
    test(`casos ${nombre}`, { skip: "sin casos: ejecuta python -m pipeline.casos_referencia" }, () => {});
    continue;
  }
  const datos = JSON.parse(readFileSync(ruta, "utf-8"));
  const red = leerRed(carpeta);
  test(`casos ${nombre}: el paquete es el de los casos`, () => {
    assert.equal(red.manifiesto.sha256, datos.paquete_sha256);
  });
  for (const caso of datos.casos) {
    test(`${nombre} | ${caso.id}`, () => {
      const obtenido = ejecutar(red, caso);
      const dif = primeraDiferencia(obtenido, caso.esperado);
      assert.equal(dif, null, dif ?? "");
    });
  }
}

test("rutas dominadas (como domina() de Python)", () => {
  const it = (linea, salida, llegada, andar) => new Itinerario([
    new Tramo("andar", -1, 0, salida, salida + andar), new Tramo("guagua", 0, 0, salida + andar, llegada, { linea, viaje: linea })]);
  const a = it(24, 34200, 35940, 120), b = it(31, 34500, 35940, 60), c = it(40, 34800, 35700, 300);
  assert.ok(domina(b, a) && !domina(a, b));
  assert.ok(!domina(b, c) && !domina(c, b) && !domina(b, b));
});
