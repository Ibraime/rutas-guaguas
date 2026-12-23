// Rutas que se pasan de largo y vuelven, como "12 + 2" (bajarseAntes y quitarPasadasDeLargo de
// planificador.js). Los mismos casos, en tests/test_pasadas_de_largo.py. Red de los casos sintetica_vuelta: la
// L1 va de A (8:00) a C (8:10) por B (8:05) y la L9 vuelve de C a N, entre B y C. El destino está en N o en un
// punto junto a ella, a 2 min andando de B. Por la tarde (15:00), lo mismo con un plan B: la L10, que llega
// junto a C, y la L9 siguiente.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";

import { crearRed, llegada, paradaDeRuta, salida } from "../src/paquete.js";
import { leerPeatonal, nodosDeParadas } from "../src/peatonal.js";
import {
  bajarseAntes, lugarDeCoordenadas, lugarDeParadas, opciones, parametrosDe, planificar, quitarPasadasDeLargo, seleccionar, segundosAlDestino,
} from "../src/planificador.js";
import { DIA, Itinerario, Tramo } from "../src/raptor.js";
import { SINTETICA } from "./apoyo.mjs";

const PUNTO_N = [28.1001, -15.3886], T_A = 8 * 3600, T_B = T_A + 300, T_C = T_A + 600, MARTES = "2026-11-24";

/**
 * Red sintetica_vuelta con su grafo peatonal.
 * @param {boolean} [conCamino] con el camino conocido entre B y N (si no, solo la recta x factor).
 * @returns {object} red.
 */
function redDeVuelta(conCamino = true) {
  const carpeta = `${SINTETICA}_vuelta`, b = readFileSync(join(carpeta, "red.bin"));
  const red = crearRed(JSON.parse(readFileSync(join(carpeta, "red.json"), "utf-8")), b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  red.peatonal = leerPeatonal(gunzipSync(readFileSync(join(carpeta, "peatonal.bin.gz"))));
  red.peatonal_nodo = nodosDeParadas(red.peatonal, red.stop_ids);
  if (!conCamino) red.acc_real = Array.from(red.acc_real, () => 0);
  return red;
}

const parametros = (red) => parametrosDe(red.manifiesto.parametros);
const destinoDe = (red, punto) => (punto ? lugarDeCoordenadas(red, ...PUNTO_N, "punto", parametros(red))
  : lugarDeParadas(red, [red.stop_ids.indexOf("N")], "N"));
const lineas = (red, its) => its.map((it) => it.guaguas.map((t) => red.linea_nombres[t.linea]).join(" > "));

/**
 * Segundos andando desde B y desde N hasta el punto.
 * @param {object} red red.
 * @returns {number[]}
 */
function andando(red) {
  const alDestino = segundosAlDestino(red, destinoDe(red, true));
  return ["B", "N"].map((s) => alDestino(red.stop_ids.indexOf(s)));
}

/**
 * bajarseAntes() de la ruta A -L1-> C -L9-> N y andando hasta el destino.
 * @param {object} red de redDeVuelta().
 * @param {number} llegaN hora a la que la L9 llega a N (s).
 * @param {object} [o] punto: destino en el punto (si no, en N, sin andar al final); maxTramo: máximo andando del
 *   usuario (s); viaje y dia: viaje de la L1 (0 = 8:00, 1 = 8:08, 4 = 24:20) y su día (-1 = el anterior); sube y
 *   baja: posiciones en la L1; el resto, parámetros que cambian (sust_*).
 * @returns {string|null}
 */
function antes(red, llegaN, { punto = true, maxTramo = 1200, viaje = 0, dia = 0, sube = 0, baja = 2, ...params } = {}) {
  const ruta = Array.from(red.ruta_linea).findIndex((l) => red.linea_nombres[l] === "L1"), v = red.ruta_viajes_ini[ruta] + viaje;
  const [C, N] = ["C", "N"].map((s) => red.stop_ids.indexOf(s)), lleg = llegada(red, v, baja) + dia * DIA;
  const tramos = [new Tramo("guagua", paradaDeRuta(red, ruta, sube), paradaDeRuta(red, ruta, baja), salida(red, v, sube) + dia * DIA, lleg,
    { ruta, linea: red.ruta_linea[ruta], viaje: v, dia, pos_subida: sube, pos_bajada: baja }),
  new Tramo("guagua", C, N, lleg, llegaN, { linea: red.linea_nombres.indexOf("L9") })];
  if (punto) tramos.push(new Tramo("andar", N, -1, llegaN, llegaN + andando(red)[1]));
  return bajarseAntes(red, segundosAlDestino(red, destinoDe(red, punto)), new Itinerario(tramos), { ...parametros(red), ...params }, maxTramo);
}

/**
 * Consulta completa de A al destino.
 * @param {object} red de redDeVuelta().
 * @param {boolean} punto destino en el punto (si no, en N).
 * @param {string} fecha fecha.
 * @param {number} hora hora (s).
 * @param {object} [cambios] opciones que cambian.
 * @returns {object} plan.
 */
function consulta(red, punto, fecha, hora, cambios = {}) {
  return planificar(red, lugarDeParadas(red, [red.stop_ids.indexOf("A")], "A"), destinoDe(red, punto), fecha, hora, parametros(red), { ...opciones(), ...cambios });
}

/**
 * Ruta inventada que sale a las 8:00 (sin red).
 * @param {number[]} ls líneas, en orden.
 * @param {number} llega hora de llegada (s).
 * @param {number} andar segundos andando al final.
 * @returns {Itinerario}
 */
function ruta(ls, llega, andar) {
  const n = ls.length, tramos = ls.map((linea, i) => new Tramo("guagua", i, i + 1, T_A + i, i + 1 < n ? T_A + i + 1 : llega - andar, { linea }));
  return new Itinerario([...tramos, new Tramo("andar", n, -1, llega - andar, llega)]);
}

for (const punto of [true, false]) {
  test(`se quita la que se pasa de largo y sale la que la sustituye, con destino en ${punto ? "un punto" : "una parada"}`, () => {
    const red = redDeVuelta(), plan = consulta(red, punto, MARTES, T_A - 300);
    assert.deepEqual(lineas(red, plan.itinerarios), ["L1"]);
    const fuera = plan.descartadas.filter((d) => d.motivo === "sustituible");
    assert.deepEqual(lineas(red, fuera.map((d) => d.itinerario)), ["L1 > L9"]);
    assert.equal(fuera[0].frente_a, plan.itinerarios[0]);
    assert.equal(red.stop_ids[plan.itinerarios[0].guaguas[0].hasta], "B");
    assert.equal(fuera[0].detalle, "la L9 sobra: bajándose antes de la L1, en Plaza Bravo, se llega andando 2 min, "
      + "11 min antes y 2 min más de andar");
  });
}

test("no se quita fuera de los límites (cada uno, en su último segundo)", () => {
  const red = redDeVuelta(), [deB, deN] = andando(red), justo = T_B + deB - deN - 120, tarde = T_C + 480;
  assert.ok(deB - deN > 0 && deB - deN <= 180);
  assert.ok(antes(red, justo));
  assert.equal(antes(red, justo - 1), null);
  assert.ok(antes(red, tarde, { sust_extra_s: deB - deN }));
  assert.equal(antes(red, tarde, { sust_extra_s: deB - deN - 1 }), null);
  assert.ok(antes(red, tarde, { maxTramo: deB }));
  assert.equal(antes(red, tarde, { maxTramo: deB - 1 }), null);
  assert.ok(antes(red, tarde, { sust_max_s: deB }));
  assert.equal(antes(red, tarde, { sust_max_s: deB - 1 }), null);
});

test("la línea recta no cuenta: sin camino real de B al destino no se quita", () => {
  const red = redDeVuelta(false);
  assert.ok(antes(red, T_C + 480));
  assert.equal(antes(red, T_C + 480, { punto: false }), null);
  assert.ok(lineas(red, consulta(red, false, MARTES, T_A - 300).itinerarios).includes("L1 > L9"));
  red.peatonal_nodo[red.stop_ids.indexOf("B")] = -1;
  assert.equal(antes(red, T_C + 480), null);
});

test("solo valen las paradas entre la de subida y la de bajada", () => {
  const red = redDeVuelta();
  assert.ok(antes(red, T_C + 480, { punto: false }));
  assert.equal(antes(red, T_C + 480, { punto: false, sube: 1 }), null);
  assert.equal(antes(red, T_C + 480, { punto: false, baja: 1 }), null);
});

test("la hora es la de ese viaje en esa parada, también pasada la medianoche", () => {
  const red = redDeVuelta();
  // Bajándose en B se llega 118 s después: como mucho 2 min más tarde que la ruta
  for (const [viaje, dia, enB] of [[0, 0, T_B], [1, 0, T_B + 480], [4, 0, DIA + 1500], [4, -1, 1500]]) {
    assert.ok(antes(red, enB - 2, { punto: false, viaje, dia }), `${viaje} ${dia}`);
    assert.equal(antes(red, enB - 3, { punto: false, viaje, dia }), null, `${viaje} ${dia}`);
  }
  for (const [fecha, hora] of [[MARTES, 86100], ["2026-11-25", 600]]) { // a las 23:55 y a las 0:10
    const plan = consulta(red, false, fecha, hora);
    assert.deepEqual(lineas(red, plan.itinerarios).filter((x) => x), ["L1"]);
    assert.ok(plan.descartadas.some((d) => d.detalle.includes("Plaza Bravo, se llega andando 2 min, 12 min antes")));
  }
});

test("solo se quita si la que la sustituye sale en la lista y dentro de los límites", () => {
  const p = parametros(redDeVuelta()), primera = ruta([5], T_C, 60), vuelta = ruta([12, 2], T_C + 300, 60);
  const quitar = (...its) => quitarPasadasDeLargo(its, p, () => "sobra")[1].map((d) => its.indexOf(d.itinerario));
  assert.deepEqual(quitar(primera, vuelta, ruta([12], T_C + 420, 240)), [1]);
  assert.deepEqual(quitar(primera, vuelta), []);
  assert.deepEqual(quitar(primera, vuelta, ruta([12], T_C + 421, 240)), []); // llega 1 s más tarde del límite
  assert.deepEqual(quitar(primera, vuelta, ruta([12], T_C + 420, 241)), []); // anda 1 s más del límite
  assert.deepEqual(quitar(primera, vuelta, ruta([2], T_C + 300, 60), ruta([25], T_C + 300, 60)), []); // otras líneas
  // Todo andando no es una sustituta
  assert.deepEqual(quitar(primera, vuelta, new Itinerario([new Tramo("andar", -1, -1, T_A, T_C)], true)), []);
  // Lo que diga bajarseAntes() también hace falta
  assert.deepEqual(quitarPasadasDeLargo([primera, vuelta, ruta([12], T_C, 60)], p, () => null)[1], []);
});

test("la única que llega antes no se quita, ni la 1.ª ni después", () => {
  const p = parametros(redDeVuelta()), fuera = (...its) => quitarPasadasDeLargo(its, p, () => "sobra")[1].length;
  const vuelta = ruta([12, 2], T_C, 60), directa = ruta([12], T_C + 1, 60), otra = ruta([5], T_C + 60, 30);
  assert.equal(fuera(vuelta, directa), 0);
  assert.equal(fuera(otra, vuelta, directa), 0);
  assert.equal(fuera(ruta([5], T_C, 90), vuelta, directa), 1);
  assert.equal(fuera(otra, vuelta, ruta([12], T_C, 60)), 1);
});

test("la 1.ª opción se quita como las demás: si sale la que la sustituye", () => {
  const p = parametros(redDeVuelta()), vuelta = ruta([12, 2], T_C, 60), directa = ruta([12], T_C, 120), otra = ruta([5], T_C + 60, 90);
  const [quedan, desc] = quitarPasadasDeLargo([vuelta, otra, directa], p, () => "sobra");
  assert.deepEqual(quedan, [otra, directa]);
  assert.deepEqual(desc.map((d) => [d.itinerario, d.frente_a]), [[vuelta, directa]]);
  assert.deepEqual(quitarPasadasDeLargo([vuelta, otra], p, () => "sobra")[1], []); // sin sustituta
  assert.deepEqual(quitarPasadasDeLargo([vuelta, otra, directa], p, () => null)[1], []);
});

for (const orden of ["andar", "llegada", "trasbordos"]) {
  test(`el plan B parte de la 1.ª que queda, no de la que se quita (orden ${orden})`, () => {
    // L1 > L9 es la que menos anda. Con ella de 1.ª opción, la L10 > L9 no entraría como plan B, por la L9
    const red = redDeVuelta(), hora = 15 * 3600 - 300;
    let plan = consulta(red, false, MARTES, hora, { orden });
    assert.deepEqual(lineas(red, plan.itinerarios.filter((it) => it.guaguas.length)), ["L1", "L10 > L9"]);
    assert.ok(plan.itinerarios[0].guaguas.length);
    const fuera = plan.descartadas.find((d) => d.detalle.includes("bajándose antes"));
    assert.deepEqual(lineas(red, [fuera.itinerario]), ["L1 > L9"]);
    assert.equal(fuera.frente_a, plan.itinerarios[0]);
    // Con un máximo andando de 1 min no hay sustituta: se queda la 1.ª y su plan B no lleva la L9
    plan = consulta(red, false, MARTES, hora, { orden, max_tramo_andar_min: 1 });
    assert.deepEqual(lineas(red, plan.itinerarios), ["L1 > L9"]);
  });
}

test("seleccionar(): el plan B es el de la 1.ª que queda; si la que sobra es la única que llega antes, el suyo", () => {
  const p = parametros(redDeVuelta());
  const elegir = (llega) => seleccionar([ruta([12, 2], T_C, 60), ruta([12], llega, 120)], T_A, p, { ...opciones(), orden: "andar" }, 1200,
    () => null, [ruta([45, 2], T_C + 600, 200), ruta([45, 12], T_C + 600, 210), ruta([45, 17], T_C + 600, 220)], () => false,
    (it) => (it.guaguas[0].linea === 12 ? "sobra" : null))[0].map((it) => it.guaguas.map((t) => t.linea));
  assert.deepEqual(elegir(T_C), [[12], [45, 2], [45, 17]]);
  assert.deepEqual(elegir(T_C + 1), [[12, 2], [45, 17], [12]]);
});

test("de menos a más guaguas: una sustituta no se quita después", () => {
  const p = parametros(redDeVuelta()), una = ruta([1], T_C, 60), dos = ruta([1, 2], T_C + 60, 60), tres = ruta([1, 2, 3], T_C + 120, 60);
  let [quedan, desc] = quitarPasadasDeLargo([una, tres, dos], p, () => "sobra");
  assert.deepEqual(quedan, [una]);
  assert.deepEqual(desc.map((d) => [d.itinerario, d.frente_a]), [[dos, una], [tres, una]]);
  // Si la de 2 se queda (aquí, por lo que dice bajarseAntes()), la sustituta de la de 3 es ella
  desc = quitarPasadasDeLargo([dos, una, tres], p, (it) => (it === dos ? null : "sobra"))[1];
  assert.deepEqual(desc.map((d) => [d.itinerario, d.frente_a]), [[tres, dos]]);
  // La de 3 anda 1 min menos que la de 2: con la de 1 andaría 4 min más
  const lejos = ruta([1], T_C, 240), corta = ruta([1, 2, 3], T_C + 120, 0);
  [quedan, desc] = quitarPasadasDeLargo([lejos, ruta([1, 2], T_C + 60, 60), corta], p, () => "sobra");
  assert.deepEqual(quedan, [lejos, corta]);
  assert.equal(desc.length, 1);
});
