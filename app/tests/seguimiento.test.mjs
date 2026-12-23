// Tests del seguimiento en ruta (app/src/seguimiento.js): rutas inventadas en línea recta y,
// con el paquete real, la demostración (el de un viaje de verdad, en viaje_real.test.mjs).

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  RECALCULAR_PRECISION_M, UMBRALES, avanzar, avisoActual, claveRuta, comprobarSilencio, conCaminoPie, cortarEn, desvioAPie, cuentaSalida, estadoInicial, fechaISO, fechasDeRuta, finDelViaje, guardarSeguimiento, haciendoRuta, horasMetas, horaDePaso, leerSeguimiento, motivoSinRecalcular, prepararRuta, proyectar, puntoEnLinea, reanudar, rutaActiva, segundosDelDia, sumarDias, textoMinutos, vistaSeguimiento,
} from "../src/seguimiento.js";
import { recorrer } from "./apoyo.mjs";

const AQUI = dirname(fileURLToPath(import.meta.url));
const LAT = 28.1, M_LON = 111320 * Math.cos((LAT * Math.PI) / 180);
/** Longitud a `m` metros al este de -15.45. */
const lon = (m) => -15.45 + m / M_LON;

/**
 * Ruta inventada hacia el este: andar 0-100 m, guagua 100-1100 m (paradas cada 250 m, 1 min
 * entre ellas, primera a las 10:00), y opcionalmente otra guagua desde 1100 m a las 10:06.
 * @param {boolean} [dos] con una segunda guagua (trasbordo en la misma parada).
 */
function rutaInventada(dos = false) {
  const guagua = (m0, n, h0, nombre) => {
    const puntos = [], paradas = [];
    for (let i = 0; i <= 4 * (n - 1); i++) puntos.push([LAT, lon(m0 + i * 62.5)]);
    for (let q = 0; q < n; q++) paradas.push({ id: `P${m0 + q}`, nombre: `${nombre} ${q}`, lat: LAT, lon: lon(m0 + q * 250), hora: h0 + q * 60, vertice: q * 4 });
    return { tipo: "guagua", linea: { nombre }, salida: h0, llegada: h0 + (n - 1) * 60, puntos, paradas, rectas: [] };
  };
  const tramos = [{ tipo: "andar", segundos: 80, salida: 35900, llegada: 35980, puntos: [[LAT, lon(0)], [LAT, lon(100)]] },
    guagua(100, 5, 36000, "A")];
  if (dos) tramos.push(guagua(1100, 3, 36360, "B"));
  return { tramos, origen: "o", destino: "d" };
}

/** Posición a `m` metros al este, a la hora t, con velocidad v (m/s) y precisión 5 m. */
const en = (m, t, v = null, precision = 5) => ({ lat: LAT, lon: lon(m), precision, t, velocidad: v });

test("proyección sobre el recorrido, prolongado antes de la subida, y hora de paso interpolada", () => {
  const geo = prepararRuta(rutaInventada());
  const [x, y] = geo.xy([LAT + 10 / 110574, lon(400)]);
  const p = proyectar(geo.tramos[1], x, y);
  assert.ok(Math.abs(p.s - 300) < 0.5 && Math.abs(p.d - 10) < 0.5);
  const [x0, y0] = geo.xy([LAT, lon(80)]);
  assert.ok(Math.abs(proyectar(geo.tramos[1], x0, y0, true).s + 20) < 0.5);   // 20 m antes de la parada
  assert.equal(proyectar(geo.tramos[1], x0, y0).s, 0);
  assert.equal(horaDePaso([{ t: 10, s: 0 }, { t: 20, s: 100 }], 25), 12.5);
  assert.equal(horaDePaso([{ t: 10, s: 30 }, { t: 20, s: 100 }], 25), null);
  const c = cortarEn(rutaInventada().tramos[1].puntos, geo.tramos[1].acum, 100);
  assert.equal(c.i, 1);
  assert.ok(Math.abs(c.punto[1] - lon(200)) < 1e-9);
});

test("fases, subida con 2 posiciones rápidas, paradas pasadas a 20 m y los 2 avisos de bajada", () => {
  const geo = prepararRuta(rutaInventada());
  const pos = [en(0, 35900, 1.3), en(50, 35940, 1.3), en(95, 35975, 0)];
  let { e } = recorrer(geo, pos);
  assert.equal(vistaSeguimiento(geo, e).fase, "esperando");
  // Precisión peor de 50 m: se ignora
  assert.equal(avanzar(geo, e, en(600, 36000, 10, 80)).estado, e);
  // 1 sola posición rápida no basta
  ({ e } = recorrer(geo, [en(100, 36010, 0), en(130, 36013, 10)], e));
  assert.equal(e.subido, false);
  const viaje = [];
  for (let t = 36014, m = 140; m <= 1100; t += 3, m += 30) viaje.push(en(m, t, 10));
  viaje.push(en(1100, t0(viaje) + 3, 0));
  const r = recorrer(geo, viaje, e);
  e = r.e;
  // "Prepárate": lo primero es pasar la antepenúltima (600 m) con la posición de 620 m (a 400 m
  // de la última se llega en 710 m, y su hora prevista es las 10:04, más tarde). "Toca el
  // timbre": al pasar la penúltima (850 m), con la posición de 890 m
  const tm = (m) => viaje.find((p) => (p.lon - lon(0)) * M_LON >= m - 0.5).t;
  assert.deepEqual(r.avisos.map((a) => [a.tipo, a.nombre, a.motivo, a.t]),
    [["preparate", "A 4", "antepenultima", tm(620)], ["timbre", "A 4", "penultima", tm(890)]]);
  const v = vistaSeguimiento(geo, e);
  assert.equal(v.fase, "llegado");
  assert.deepEqual(Object.keys(v.paradas).filter((k) => v.paradas[k].pasada), ["1:0", "1:1", "1:2", "1:3", "1:4"]);
  // Hora interpolada: la parada de 350 m se cruza a 36014 + (350 - 140) / 10 s
  assert.equal(v.paradas["1:1"].real, 36035);
  assert.equal(v.paradas["1:1"].dif, Math.round((36035 - 36060) / 60));
});

/** Hora de la última posición. */
function t0(ps) { return ps.at(-1).t; }

test("penúltima a 120 m de la última: \"Toca el timbre\" solo después de pasarla; cada aviso 1 sola vez", () => {
  const ruta = rutaInventada();
  // La penúltima (850 m) pasa a 980 m: a 120 m de la última (1100 m)
  ruta.tramos[1].paradas[3] = { ...ruta.tramos[1].paradas[3], lon: lon(980), vertice: 14 };
  ruta.tramos[1].puntos[14] = [LAT, lon(980)];
  const geo = prepararRuta(ruta);
  assert.ok(geo.tramos[1].paradas[4].s - geo.tramos[1].paradas[3].s <= 150);
  const ps = [en(100, 36000, 0), en(120, 36002, 10), en(140, 36004, 10)];
  for (let m = 170, t = 36007; m <= 1060; m += 30, t += 3) ps.push(en(m, t, 10));
  const { avisos, e } = recorrer(geo, ps);
  const tm = (m) => ps.find((p) => (p.lon - lon(0)) * M_LON >= m - 0.5).t;
  // Prepárate al pasar la antepenúltima (600 m); el timbre, con la 1.ª posición a 20 m pasada la
  // penúltima (980 m), aunque a 400 m de la última se llegó mucho antes
  assert.deepEqual(avisos.map((a) => [a.tipo, a.motivo, a.t]), [["preparate", "antepenultima", tm(620)], ["timbre", "penultima", tm(1010)]]);
  assert.ok(e.pasadas["1:3"] !== undefined && e.avisados["1:timbre"] && e.avisados["1:preparate"]);
  // Antes de pasarla, nada de timbre, ni aunque se esté a 40 m de ella y a 160 m de la última
  const antes = recorrer(geo, ps.filter((p) => (p.lon - lon(0)) * M_LON < 990));
  assert.deepEqual(antes.e.pasadas["1:3"], undefined);
  assert.deepEqual(antes.avisos.map((a) => a.tipo), ["preparate"]);
  // Con la antepenúltima a 725 m: "Prepárate" por la distancia (710 m, a 390 m de la última)
  const r3 = rutaInventada();
  r3.tramos[1].paradas[2] = { ...r3.tramos[1].paradas[2], lon: lon(725), vertice: 10 };
  const g3 = prepararRuta(r3);
  const salto = [en(100, 36000, 0), en(120, 36002, 10), en(140, 36004, 10), en(590, 36049, 10), en(710, 36061, 10), en(860, 36076, 10)];
  assert.deepEqual(recorrer(g3, salto).avisos.map((a) => [a.tipo, a.motivo, a.t]), [["preparate", "distancia", 36061]]);
  // Por la hora: parado lejos de la última, 60 s antes de su hora prevista (10:04 sin desfase conocido)
  const g2 = prepararRuta(rutaInventada());
  const lento = [en(100, 36000, 0), en(120, 36002, 10), en(140, 36004, 10), en(160, 36179, 0), en(161, 36180, 0)];
  const r2 = recorrer(g2, lento);
  assert.deepEqual(r2.avisos.map((a) => [a.tipo, a.motivo, a.t]), [["preparate", "hora", 36180]]);
});

test("pérdida de señal: solo cerca de la última, yendo hacia ella; si vuelve la señal sigue con el tramo siguiente", () => {
  const geo = prepararRuta(rutaInventada(true));
  const ps = [en(100, 36000, 0), en(120, 36002, 10), en(140, 36004, 10)];
  for (let m = 170, t = 36007; m <= 860; m += 30, t += 3) ps.push(en(m, t, 10));
  const { e } = recorrer(geo, ps);   // última posición a 860 m: 240 m de la última parada (1100 m)
  const fin = ps.at(-1).t;
  const e2 = comprobarSilencio(geo, e, fin + 60);
  assert.notEqual(e2, e);
  assert.equal(e2.k, 2);
  assert.deepEqual(Object.keys(e2.sin_senal), ["1:3", "1:4"]);   // la penúltima (850 m) aún no contaba: hacen falta 870 m
  // Vuelve la señal en la parada de la B: espera, sube y avanza con normalidad
  const vuelta = [en(1100, fin + 120, 0), en(1130, fin + 123, 10), en(1160, fin + 126, 10), en(1400, fin + 150, 10)];
  const { e: e3 } = recorrer(geo, vuelta, e2);
  assert.equal(e3.k, 2);
  assert.equal(e3.subido, true);
  assert.ok("2:1" in e3.pasadas && e3.pasadas["2:0"] !== null);
  // Lejos de la última (más de 300 m) no se da por alcanzada
  const { e: lejos } = recorrer(geo, ps.slice(0, 15));
  assert.equal(comprobarSilencio(geo, lejos, ps[14].t + 600), lejos);
  // Parado (sin ir hacia ella) tampoco
  const { e: parado } = recorrer(geo, [...ps, en(860, fin + 3, 0)]);
  assert.equal(comprobarSilencio(geo, parado, fin + 600), parado);
});

test("medianoche: una ruta de 23:50 a 00:20 se sigue los 2 días, con la hora pasada de 24 h", () => {
  const ruta = rutaInventada();
  const desplazar = (h) => h + (23 * 3600 + 50 * 60) - 36000;
  ruta.tramos[0] = { ...ruta.tramos[0], salida: desplazar(35900), llegada: desplazar(35980) };
  ruta.tramos[1] = { ...ruta.tramos[1], salida: desplazar(36000), llegada: desplazar(36240) + 26 * 60,
    paradas: ruta.tramos[1].paradas.map((p, q) => ({ ...p, hora: desplazar(36000) + q * 450 })) };
  assert.equal(ruta.tramos[1].paradas[4].hora, 86400 + 20 * 60);
  assert.deepEqual(fechasDeRuta(ruta, "2026-12-31"), { salida: "2026-12-31", llegada: "2027-01-01" });
  assert.deepEqual(["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"].map((h) => rutaActiva(ruta, "2026-12-31", h)), [false, true, true, false]);
  // Con la hora: hasta el final del día de llegada (con la llegada a las 00:20, aún queda todo el día)
  assert.equal(finDelViaje(ruta), 2 * 86400);
  assert.deepEqual([86400 + 3600, 2 * 86400 - 1, 2 * 86400].map((s) => rutaActiva(ruta, "2026-12-31", s < 2 * 86400 ? "2027-01-01" : "2027-01-02", s)), [true, true, false]);
  assert.equal(sumarDias("2026-12-31", 1), "2027-01-01");
  // Las horas del GPS después de medianoche, desde las 00:00 del día de la consulta
  const t = (h, m) => segundosDelDia("2026-12-31", new Date(2026, 11, 31 + (h < 12 ? 1 : 0), h, m).getTime());
  assert.equal(t(0, 10), 86400 + 600);
  const geo = prepararRuta(ruta);
  const ps = [en(100, t(23, 50), 0), en(120, t(23, 50) + 2, 10), en(140, t(23, 50) + 4, 10)];
  for (let m = 170, s = t(0, 5); m <= 1100; m += 30, s += 30) ps.push(en(m, s, 10));
  const { e } = recorrer(geo, ps);
  const v = vistaSeguimiento(geo, e);
  assert.equal(v.paradas["1:3"].dif, Math.round((v.paradas["1:3"].real - ruta.tramos[1].paradas[3].hora) / 60));
  assert.ok(v.paradas["1:3"].real > 86400 && Math.abs(v.paradas["1:3"].dif) < 30);
  // Guardado: el 01/01 la ruta consultada el 31/12 se conserva (llega ese día); el 02/01, no
  const { llegada } = fechasDeRuta(ruta, "2026-12-31");
  const g = guardarSeguimiento(null, "2026-12-31", "r", e, "2026-12-31", llegada);
  assert.ok(leerSeguimiento(guardarSeguimiento(g, "2027-01-01", "otra", e, "2027-01-01"), "2026-12-31", "r"));
  assert.equal(leerSeguimiento(guardarSeguimiento(g, "2027-01-02", "otra", e, "2027-01-02"), "2026-12-31", "r"), null);
});

test("llegada a las 23:55: el viaje puede seguir hasta la 1:55, con un retraso; a las 21:00, hasta la medianoche", () => {
  const ruta = (llegada) => ({ tramos: [{ salida: llegada - 600, llegada }] }), tarde = ruta(86400 - 300);
  assert.equal(finDelViaje(tarde), 86400 + 6900);
  assert.deepEqual([[0, "2026-12-30"], [86000, "2026-12-31"], [86400 + 120, "2027-01-01"], [86400 + 6900, "2027-01-01"]]
    .map(([s, hoy]) => rutaActiva(tarde, "2026-12-31", hoy, s)), [false, true, true, false]);
  assert.equal(finDelViaje(ruta(21 * 3600)), 86400);
  assert.equal(rutaActiva(ruta(21 * 3600), "2026-12-31", "2027-01-01", 86400 + 120), false);
});

test("tramo de 1 parada: solo \"Toca el timbre\", al detectar la subida; de 2 paradas: \"Prepárate\" al subir", () => {
  /** Ruta inventada con la guagua recortada a n paradas. */
  const corta = (n) => {
    const ruta = rutaInventada();
    ruta.tramos[1].paradas = ruta.tramos[1].paradas.slice(0, n);
    ruta.tramos[1].puntos = ruta.tramos[1].puntos.slice(0, 4 * (n - 1) + 1);
    return prepararRuta(ruta);
  };
  const subida = [en(100, 36000, 0), en(120, 36002, 10), en(140, 36004, 10)];
  const resto = [en(170, 36007, 10), en(250, 36015, 10), en(380, 36028, 10), en(500, 36040, 10), en(600, 36052, 0)];
  assert.deepEqual(recorrer(corta(2), [...subida, ...resto.slice(0, 2)]).avisos.map((a) => [a.tipo, a.nombre, a.t]), [["timbre", "A 1", 36004]]);
  assert.deepEqual(recorrer(corta(3), [...subida, ...resto]).avisos.map((a) => [a.tipo, a.motivo, a.t]),
    [["preparate", "antepenultima", 36004], ["timbre", "penultima", 36028]]);
});

test("predicción: desfase del tramo, horas previstas, llegada y aviso de trasbordo", () => {
  const geo = prepararRuta(rutaInventada(true));
  // Unos 2 min tarde en la guagua A: llega a las 10:06:15 y la B sale a las 10:06
  const ps = [en(100, 36170, 0), en(120, 36172, 10), en(140, 36174, 10)];
  for (let m = 170, t = 36177; m <= 400; m += 30, t += 3) ps.push(en(m, t, 10));
  const { e } = recorrer(geo, ps);
  const v = vistaSeguimiento(geo, e);
  assert.equal(v.fase, "en_guagua");
  const d = v.desfase[1];
  assert.equal(d, 36195 - 36060);   // la parada de 350 m se cruza a 36177 + 180 / 10
  assert.equal(v.paradas["1:4"].prevista, 36240 + d);
  assert.equal(v.trasbordo, true);
  assert.equal(v.llegada, geo.tramos.at(-1).llegada);   // la llegada depende de la B, que no ha cambiado
  // Sin la B: la llegada se mueve con el desfase
  const g1 = prepararRuta(rutaInventada());
  const v1 = vistaSeguimiento(g1, recorrer(g1, ps).e);
  assert.equal(v1.llegada, g1.tramos.at(-1).llegada + v1.desfase_llegada);
  assert.ok(v1.desfase_llegada > 0 && !v1.trasbordo);
});

test("reanudar a mitad de trayecto, guardar por ruta y fecha y borrar los días anteriores", () => {
  const geo = prepararRuta(rutaInventada(true));
  // Parado junto a la calle de la guagua, más allá de su subida (un andén de al lado, la casa): no
  // se va en ella; ni con una posición sin velocidad (el 1.º punto no tiene uno anterior)
  assert.equal(reanudar(geo, estadoInicial(), en(700, 36200, 0)).k, 0);
  assert.equal(reanudar(geo, estadoInicial(), en(700, 36200)).k, 0);
  // Sin velocidad del GPS, la calculada con la anterior (lo movido seguro, sin el error de las 2)
  const ant = (m, p) => ({ ...estadoInicial(), ant: { t: 36190, x: geo.xy([LAT, lon(m)])[0], y: geo.xy([LAT, lon(m)])[1], p } });
  assert.equal(reanudar(geo, ant(600, 5), en(700, 36200)).k, 1);           // 100 m - 10 m de error, en 10 s: 32 km/h
  assert.equal(reanudar(geo, ant(600, 40), en(700, 36200, null, 40)).k, 0); // 100 m - 80 m, en 10 s: 7 km/h
  // Si ya han llegado posiciones con la velocidad del GPS, una sin ella (wifi, bajo tierra) no se calcula
  assert.equal(reanudar(geo, { ...ant(600, 5), con_velocidad: true }, en(700, 36200)).k, 0);
  // Esperando en la parada bajo tierra (estación de Santa Catalina): posiciones del wifi sin
  // velocidad que saltan por el recorrido no son ir en la guagua; con la del GPS, sí
  let w = avanzar(geo, estadoInicial(), en(90, 35950, 1)).estado;
  w = avanzar(geo, w, en(105, 35960, 0)).estado;
  assert.deepEqual([w.k, w.subido], [1, false]);
  for (const [m, t] of [[400, 35965], [700, 35970], [1000, 35975]]) w = avanzar(geo, w, en(m, t)).estado;
  assert.deepEqual([w.k, w.subido, w.rapidas], [1, false, 0]);
  for (const [m, t] of [[300, 36020], [400, 36030]]) w = avanzar(geo, w, en(m, t, 10)).estado;
  assert.equal(w.subido, true);
  const e = reanudar(geo, estadoInicial(), en(700, 36200, 8));
  assert.equal(e.k, 1);
  assert.equal(e.subido, true);
  assert.deepEqual(Object.keys(e.pasadas), ["1:0", "1:1", "1:2"]);   // 100, 350 y 600 m
  assert.equal(e.pasadas["1:1"], null);
  // En la parada de subida (aún no se ha subido): no cambia nada
  const e0 = estadoInicial();
  assert.equal(reanudar(geo, e0, en(105, 36000)), e0);
  const clave = claveRuta(rutaInventada(true));
  assert.equal(clave, "a|A@P100@36000|B@P1100@36360");
  const viejo = { "2027-01-17": { x: { k: 0 } }, "2027-01-21": { y: { k: 1 } } };
  const g = guardarSeguimiento(viejo, "2027-01-20", clave, e, "2027-01-20");
  assert.deepEqual(Object.keys(g).sort(), ["2027-01-20", "2027-01-21"]);
  assert.deepEqual(leerSeguimiento(g, "2027-01-20", clave).pasadas, e.pasadas);
  assert.equal(leerSeguimiento(g, "2027-01-19", clave), null);
  assert.equal(leerSeguimiento({ "2027-01-20": { [clave]: "basura" } }, "2027-01-20", clave), null);
  const e2 = estadoInicial(leerSeguimiento(g, "2027-01-20", clave));
  assert.equal(e2.k, 1);
  assert.equal(segundosDelDia("2027-01-20", new Date(2027, 0, 20, 11, 20, 30).getTime()), 11 * 3600 + 20 * 60 + 30);
});

// Suite rápida (python -m pipeline.pruebas): sin los tests del paquete real de datos/app
const RAPIDA = process.env.PRUEBAS_RAPIDAS === "1";
const APP = join(AQUI, "..", "..", "datos", "app");

test("demostración (demo.js) con la línea real: subida, los 2 avisos y llegada, cada parada a 30 s o menos de su hora", {
  skip: RAPIDA ? "suite rápida" : existsSync(join(APP, "trazos.json")) ? false : "sin paquete real",
}, async () => {
  const { crearRed } = await import("../src/paquete.js");
  const { crearTrazos, rutaMapa } = await import("../src/trazos.js");
  const P = await import("../src/planificador.js");
  const { DEMO, posicionesDemo } = await import("../src/demo.js");
  const json = (f) => JSON.parse(readFileSync(join(APP, f), "utf-8"));
  const bin = (f) => { const b = readFileSync(join(APP, f)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
  const red = crearRed(json("red.json"), bin("red.bin"));
  const tz = crearTrazos(json("trazos.json"), bin("trazos.bin"), red);
  const ix = (id) => red.stop_ids.indexOf(id);
  // Como "ruta_demo" del Worker: la primera ruta de una sola guagua, de esa línea
  const fecha = "2027-01-20";
  const plan = P.planificar(red, P.lugarDeParadas(red, [ix(DEMO.origen)], "o"), P.lugarDeParadas(red, [ix(DEMO.destino)], "d"),
    fecha, DEMO.hora, P.parametrosDe(red.manifiesto.parametros), P.opciones({}));
  const ruta = plan.itinerarios.map((_, i) => rutaMapa(tz, red, plan, i))
    .find((r) => r.tramos.length === 1 && r.tramos[0].tipo === "guagua" && r.tramos[0].linea.nombre === DEMO.linea);
  assert.ok(ruta, `no sale la ${DEMO.linea} directa`);
  const geo = prepararRuta(ruta);
  const pos = posicionesDemo(ruta, fecha).map((p) => ({ ...p, t: segundosDelDia(fecha, p.ms) }));
  const { e, avisos } = recorrer(geo, pos);
  const v = vistaSeguimiento(geo, e);
  assert.equal(v.fase, "llegado");
  assert.deepEqual(avisos.map((a) => a.tipo), ["preparate", "timbre"]);
  ruta.tramos[0].paradas.forEach((pa, q) => {
    const p = v.paradas[`0:${q}`];
    assert.ok(p.pasada && Math.abs(p.real - pa.hora) <= 30, `parada ${q}: ${p.real} frente a ${pa.hora}`);
  });
});

test("simulación (solo desarrollo): las horas del GPX se trasladan a la fecha de la consulta, misma hora del día", async () => {
  const { trasladar } = await import("../desarrollo/simulacion.js");
  const ms = (a, m, d, h, mi, s = 0) => new Date(a, m - 1, d, h, mi, s).getTime();
  assert.equal(trasladar(ms(2026, 12, 14, 11, 20, 30), "2026-12-14", "2026-12-21"), ms(2026, 12, 21, 11, 20, 30));
  assert.equal(trasladar(ms(2026, 12, 14, 11, 20, 30), "2026-12-14", "2026-12-14"), ms(2026, 12, 14, 11, 20, 30));
  // Pasada la medianoche, el día siguiente al de la consulta; y cambio de mes y de año
  assert.equal(trasladar(ms(2026, 12, 15, 0, 10), "2026-12-14", "2026-12-31"), ms(2027, 1, 1, 0, 10));
  // Hacia atrás, y a una fecha de horario de verano: la misma hora del día
  assert.equal(trasladar(ms(2026, 12, 14, 8, 0), "2026-12-14", "2026-07-15"), ms(2026, 7, 15, 8, 0));
});

test("mapa: lo recorrido (hecho) partido en el punto de avance y las paradas pasadas; desfase en texto", async () => {
  const { lineasDeRuta, marcasDeRuta, paradasDeRuta } = await import("../src/dibujo.js");
  const { textoDesfase } = await import("../src/enruta.js");
  const ruta = rutaInventada(true), geo = prepararRuta(ruta);
  // Sin seguimiento, como antes (sin la propiedad)
  assert.ok(lineasDeRuta(ruta, ["E2001A", "009EE0"]).features.every((f) => !("hecho" in f.properties)));
  // Avance: tramo 1 (la guagua A) a 300 m de su inicio
  const corte = { k: 1, ...cortarEn(ruta.tramos[1].puntos, geo.tramos[1].acum, 300) };
  const fs = lineasDeRuta(ruta, ["E2001A", "009EE0"], corte).features.map((f) => [f.properties.tipo, f.properties.hecho, f.geometry.coordinates.length]);
  assert.deepEqual(fs, [["andar", true, 2], ["guagua", true, 6], ["guagua", false, 13], ["guagua", false, 9]]);
  const ps = paradasDeRuta(ruta, ["E2001A", "009EE0"], marcasDeRuta(ruta), new Set(["1:0", "1:1"])).features;
  assert.deepEqual(ps.filter((f) => f.properties.pasada).map((f) => f.properties.parada), [0, 1]);
  assert.ok(ps.every((f) => typeof f.properties.pasada === "boolean"));
  assert.deepEqual([textoDesfase(125), textoDesfase(-130), textoDesfase(20)], ["+2 min", "−2 min", "en hora"]);
});

test("tarjeta del mapa: prepárate, timbre, trasbordo y llegada sin señal, por prioridad", () => {
  // Prepárate desde la antepenúltima (600 m) y timbre desde la penúltima (850 m); al bajar, nada
  const geo = prepararRuta(rutaInventada());
  const ps = [en(100, 36000, 0), en(120, 36002, 10), en(140, 36004, 10)];
  for (let m = 170, t = 36007; m <= 1100; m += 30, t += 3) ps.push(en(m, t, 10));
  ps.push(en(1100, t0(ps) + 3, 0), en(1100, t0(ps) + 30, 0));
  const hasta = (m) => recorrer(geo, ps.filter((p) => (p.lon - lon(0)) * M_LON <= m + 0.5)).e;
  assert.equal(avisoActual(geo, hasta(500)), null);
  assert.deepEqual(avisoActual(geo, hasta(650)), { tipo: "preparate", nombre: "A 4" });
  assert.deepEqual(avisoActual(geo, hasta(950)), { tipo: "timbre", nombre: "A 4" });
  assert.equal(avisoActual(geo, recorrer(geo, ps).e), null);
  // Trasbordo en peligro (2 min tarde en la A); el timbre manda sobre él
  const g2 = prepararRuta(rutaInventada(true));
  const tarde = [en(100, 36170, 0), en(120, 36172, 10), en(140, 36174, 10)];
  for (let m = 170, t = 36177; m <= 950; m += 30, t += 3) tarde.push(en(m, t, 10));
  const corto = recorrer(g2, tarde.filter((p) => (p.lon - lon(0)) * M_LON <= 400)).e;
  assert.deepEqual(avisoActual(g2, corto), { tipo: "trasbordo", nombre: null });
  // La tarjeta enseña la salida de la B (línea y hora del horario), no la llegada al destino
  const vc = vistaSeguimiento(g2, corto);
  assert.deepEqual(vc.sale, { linea: g2.tramos.at(-1).linea, hora: g2.tramos.at(-1).paradas[0].hora });
  assert.ok(vc.sale.linea);
  const tarde2 = recorrer(g2, tarde).e;
  assert.ok(vistaSeguimiento(g2, tarde2).trasbordo);
  assert.equal(avisoActual(g2, tarde2).tipo, "timbre");
  // Llegada sin señal a la última de la A: se ve hasta subir a la B (que, con 3 paradas, ya
  // avisa "Prepárate" al subir: la antepenúltima es la de subida)
  const casi = recorrer(g2, ps.filter((p) => (p.lon - lon(0)) * M_LON <= 860)).e;
  const sin = comprobarSilencio(g2, casi, t0(ps.filter((p) => (p.lon - lon(0)) * M_LON <= 860)) + 60);
  assert.deepEqual(avisoActual(g2, sin), { tipo: "sin_senal", nombre: "A 4" });
  const fin = sin.ant.t;
  const subido = recorrer(g2, [en(1100, fin + 120, 0), en(1130, fin + 123, 10), en(1160, fin + 126, 10)], sin).e;
  assert.deepEqual(avisoActual(g2, subido), { tipo: "preparate", nombre: "B 2" });
});

/** Latitud a `m` metros al norte de LAT. */
const lat = (m) => LAT + m / 110574;

test("punto en la línea: se pega a 30 m o menos (o a la precisión), solo hacia delante, también andando", () => {
  const geo = prepararRuta(rutaInventada());
  // En la guagua, con el avance en 400 m
  const ps = [en(100, 36000, 0), en(120, 36002, 10), en(140, 36004, 10)];
  for (let m = 170, t = 36007; m <= 400; m += 30, t += 3) ps.push(en(m, t, 10));
  const { e } = recorrer(geo, ps);
  assert.equal(vistaSeguimiento(geo, e).fase, "en_guagua");
  const cerca = puntoEnLinea(geo, e, { lat: lat(12), lon: lon(420), precision: 5 });
  assert.ok(Math.abs(cerca.lat - LAT) < 1e-9 && Math.abs(cerca.lon - lon(420)) < 1e-9 && Math.abs(cerca.d - 12) < 0.1);
  // A 40 m: con precisión de 5 m, la real; con precisión de 45 m, pegada
  assert.equal(puntoEnLinea(geo, e, { lat: lat(40), lon: lon(420), precision: 5 }), null);
  assert.ok(puntoEnLinea(geo, e, { lat: lat(40), lon: lon(420), precision: 45 }) !== null);
  // Fuera de la ventana (más de 500 m por delante del avance, o más de 50 m por detrás): la real
  assert.equal(puntoEnLinea(geo, e, { lat: lat(5), lon: lon(1050), precision: 5 }), null);   // s = 950 > 300 + 500 (el tramo empieza en 100 m)
  assert.equal(puntoEnLinea(geo, e, { lat: lat(5), lon: lon(150), precision: 5 }), null);    // s = 50 < 300 - 50
  assert.ok(puntoEnLinea(geo, e, { lat: lat(5), lon: lon(370), precision: 5 }) !== null);    // s = 270: dentro (desde 250)
  // Andando (antes de la parada): sobre el camino a pie dibujado
  const andar = recorrer(geo, [en(30, 35900, 1.3)]).e;
  assert.equal(andar.k, 0);
  const pie = puntoEnLinea(geo, andar, { lat: lat(-8), lon: lon(40), precision: 10 });
  assert.ok(Math.abs(pie.lat - LAT) < 1e-9 && Math.abs(pie.lon - lon(40)) < 1e-9);
  // Al llegar, nada que pegar
  assert.equal(puntoEnLinea(geo, { ...e, fin: true }, { lat: LAT, lon: lon(420), precision: 5 }), null);
});

test("punto en la línea: con la vuelta del recorrido al lado, no salta al otro sentido", () => {
  // Ida hacia el este (0-1000 m) y vuelta hacia el oeste 20 m más al norte (1000-2000 m)
  const ida = Array.from({ length: 11 }, (_, i) => [LAT, lon(i * 100)]);
  const vuelta = Array.from({ length: 11 }, (_, i) => [lat(20), lon(1000 - i * 100)]);
  const puntos = [...ida, ...vuelta];
  const ruta = { tramos: [{ tipo: "guagua", linea: { nombre: "V" }, salida: 36000, llegada: 36600, puntos, rectas: [],
    paradas: [{ id: "a", nombre: "A", lat: LAT, lon: lon(0), hora: 36000, vertice: 0 },
      { id: "b", nombre: "B", lat: lat(20), lon: lon(0), hora: 36600, vertice: 21 }] }], origen: "o", destino: "d" };
  const geo = prepararRuta(ruta);
  const e = { ...estadoInicial(), subido: true, s: 300 };
  // Posición a 15 m al norte de la ida en 300 m: la vuelta queda a 5 m, pero cae fuera de la ventana
  const p = puntoEnLinea(geo, e, { lat: lat(15), lon: lon(300), precision: 5 });
  assert.ok(Math.abs(p.s - 300) < 0.5 && Math.abs(p.lat - LAT) < 1e-9, `en la ida: ${JSON.stringify(p)}`);
  // Ya en la vuelta (avance 1700 m; la vuelta empieza en 1020 tras subir 20 m al norte, así que
  // 300 m al este del origen es s = 1720): se pega a la vuelta, no a la ida (a 5 m)
  const v = puntoEnLinea(geo, { ...e, s: 1700 }, { lat: lat(5), lon: lon(300), precision: 5 });
  assert.ok(Math.abs(v.s - 1720) < 0.5 && Math.abs(v.lat - lat(20)) < 1e-9, `en la vuelta: ${JSON.stringify(v)}`);
});

test("minutos hasta una parada: redondeados; ya en hora o pasada sin llegar, «ahora»", () => {
  const h = 9 * 3600 + 43 * 60;   // 09:43
  assert.equal(textoMinutos(h, h - 4 * 60), "en 4 min");
  assert.equal(textoMinutos(h, h - 3 * 60 - 50), "en 4 min");
  assert.equal(textoMinutos(h, h - 80), "en 1 min");
  assert.equal(textoMinutos(h, h - 20), "ahora");
  assert.equal(textoMinutos(h, h + 120), "ahora");
  // Pasada la medianoche (horas de más de 24 h)
  assert.equal(textoMinutos(86400 + 600, 86400 - 300), "en 15 min");
});

test("motivoSinRecalcular: sin posición o poco precisa no se recalcula", () => {
  assert.match(motivoSinRecalcular(null), /Aún no hay posición/);
  assert.equal(motivoSinRecalcular({ precision: 30 }), "");
  assert.equal(motivoSinRecalcular({ precision: RECALCULAR_PRECISION_M }), "");
  assert.match(motivoSinRecalcular({ precision: 250.4 }), /poco precisa \(±250 m\)/);
  assert.equal(motivoSinRecalcular({ precision: 30, lat: 28.1272, lon: -15.4316 }), "");
  assert.match(motivoSinRecalcular({ precision: 30, lat: 28.4636, lon: -16.2518 }), /fuera de Gran Canaria/);   // Tenerife
});

test("cuenta atrás de «Sal a las»: minutos, ahora y, pasado 1 min, «ya pasó»", () => {
  assert.deepEqual(cuentaSalida(3600, 3600 - 12 * 60), { texto: "en 12 min", paso: false });
  assert.deepEqual(cuentaSalida(3600, 3600), { texto: "ahora", paso: false });
  assert.deepEqual(cuentaSalida(3600, 3660), { texto: "ahora", paso: false });
  assert.deepEqual(cuentaSalida(3600, 3661), { texto: "ya pasó", paso: true });
});

test("haciendoRuta: andando a la parada no; esperando en ella o ya en la guagua sí; al llegar no", () => {
  const geo = prepararRuta(rutaInventada());
  let { e } = recorrer(geo, [en(0, 35900, 1.3)]);
  assert.equal(haciendoRuta(geo, estadoInicial()), false);
  ({ e } = recorrer(geo, [en(50, 35940, 1.3), en(95, 35975, 0)], e));
  assert.equal(vistaSeguimiento(geo, e).fase, "esperando");
  assert.equal(haciendoRuta(geo, e), true);
  const viaje = [];
  for (let t = 36014, m = 140; m <= 1100; t += 3, m += 30) viaje.push(en(m, t, 10));
  viaje.push(en(1100, t0(viaje) + 3, 0));
  ({ e } = recorrer(geo, viaje, e));
  assert.equal(vistaSeguimiento(geo, e).fase, "llegado");
  assert.equal(haciendoRuta(geo, e), false);
});

test("línea que vuelve por una calle paralela a 40 m: no salta a la vuelta ni se salta paradas", () => {
  // Ida al este por y = 0 (0-600 m), giro y vuelta al oeste por y = 40 m (600-100 m). Paradas:
  // 0 m (subida), 300 m y 600 m de la ida, y 300 m y 100 m (bajada) de la vuelta
  const M_LAT = 110574, lat = (y) => LAT + y / M_LAT;
  const puntos = [], vert = {};
  for (let x = 0; x <= 600; x += 50) { if (x % 300 === 0) vert[`i${x}`] = puntos.length; puntos.push([LAT, lon(x)]); }
  for (let x = 600; x >= 100; x -= 50) { if (x === 300 || x === 100) vert[`v${x}`] = puntos.length; puntos.push([lat(40), lon(x)]); }
  const parada = (c, la, x, q) => ({ id: c, nombre: c, lat: la, lon: lon(x), hora: 36000 + q * 60, vertice: vert[c] });
  const paradas = [parada("i0", LAT, 0, 0), parada("i300", LAT, 300, 1), parada("i600", LAT, 600, 2),
    parada("v300", lat(40), 300, 3), parada("v100", lat(40), 100, 4)];
  const geo = prepararRuta({ tramos: [{ tipo: "guagua", linea: { nombre: "L" }, salida: 36000, llegada: 36240, puntos, paradas, rectas: [] }],
    origen: "o", destino: "d" });
  const desviada = (x, t) => ({ lat: lat(25), lon: lon(x), precision: 10, t, velocidad: 10 }); // a 25 m de la ida y 15 m de la vuelta
  let { e } = recorrer(geo, [en(0, 35990, 0), en(0, 36000, 0)]);
  // Arranca por la ida, con posiciones buenas, y sube
  ({ e } = recorrer(geo, [en(30, 36003, 10), en(60, 36006, 10), en(90, 36009, 10), en(120, 36012, 10)], e));
  assert.equal(e.subido, true);
  // Ida con el GPS desviado hacia la vuelta: sigue en la ida (ninguna parada de la vuelta pasada)
  ({ e } = recorrer(geo, [desviada(150, 36015), desviada(180, 36018), desviada(210, 36021), desviada(240, 36024)], e));
  assert.ok(e.s < 300, `avance ${Math.round(e.s)} m (la ida va hasta 600)`);
  assert.deepEqual(Object.keys(e.pasadas).sort(), ["0:0"]);
  // Sin límite (como antes), la 1.ª desviada ya saltaba a la vuelta y daba por pasadas las de la ida
  const sinLimite = { ...UMBRALES, avance_m: Infinity };
  const r = recorrer(geo, [desviada(150, 36015)], recorrer(geo, [en(0, 35990, 0), en(0, 36000, 0), en(30, 36003, 10), en(60, 36006, 10),
    en(90, 36009, 10), en(120, 36012, 10)]).e);
  assert.ok(avanzarCon(geo, r.e, desviada(180, 36018), sinLimite).s > 600);
});

/** Estado tras una posición con otros umbrales. */
function avanzarCon(geo, e, pos, u) {
  return avanzar(geo, e, pos, u).estado;
}

test("horasMetas: próximo trasbordo y destino; prevista con el desfase actual, fija la de la 1.ª parada", () => {
  const geo = prepararRuta(rutaInventada(true)); // A: 10:00-10:04 (tramo 1); B: 10:06-10:08 (tramo 2)
  const e = estadoInicial();
  // Antes de subir: todo el horario
  assert.deepEqual(horasMetas(geo, e), [{ tipo: "trasbordo", prevista: 36240, fija: 36240 }, { tipo: "destino", prevista: 36480, fija: 36480 }]);
  // Primera parada pasada 2 min tarde; luego la A recupera 1 min: la fija se queda con los 2
  const en1 = { ...e, pasadas: { "1:0": 36120 }, desfase: { 1: 60 } };
  assert.deepEqual(horasMetas(geo, en1), [{ tipo: "trasbordo", prevista: 36300, fija: 36360 }, { tipo: "destino", prevista: 36480, fija: 36480 }]);
  // Trasbordo hecho: solo el destino, con el desfase de la B
  const en2 = { ...e, k: 2, pasadas: { "1:0": 36120, "1:4": 36300, "2:0": 36400 }, desfase: { 1: 60, 2: 40 } };
  assert.deepEqual(horasMetas(geo, en2), [{ tipo: "destino", prevista: 36520, fija: 36480 }]);
  // Sin hora en la primera parada (reanudada a mitad): la fija es el horario
  assert.equal(horasMetas(geo, { ...e, pasadas: { "1:0": null }, desfase: { 1: 60 } })[0].fija, 36240);
  // Al llegar, nada
  assert.deepEqual(horasMetas(geo, { ...e, fin: true }), []);
});


test("andando, como un GPS: salirse del camino dibujado pide uno nuevo; con él, se sigue sobre el nuevo", () => {
  const ruta = rutaInventada(), geo = prepararRuta(ruta), e = estadoInicial();
  /** Posición a `m` metros al este y `n` al norte. */
  const fuera = (m, n, t, precision = 5) => ({ lat: LAT + n / 110574, lon: lon(m), precision, t, velocidad: null });
  assert.equal(desvioAPie(geo, e, fuera(50, 20, 35900), -Infinity), false);          // a 20 m: sigue en el camino
  assert.equal(desvioAPie(geo, e, fuera(50, 40, 35900), -Infinity), true);           // a 40 m: fuera
  assert.equal(desvioAPie(geo, e, fuera(50, 40, 35900), 35895), false);              // otra petición hace 5 s
  assert.equal(desvioAPie(geo, e, fuera(50, 40, 35900), 35890), true);               // hace 10 s: ya puede
  assert.equal(desvioAPie(geo, e, fuera(50, 40, 35900, 80), -Infinity), false);      // con mala precisión, no
  assert.equal(desvioAPie(geo, { ...e, k: 1 }, fuera(500, 200, 36100), -Infinity), false); // en guagua, nunca
  assert.equal(desvioAPie(geo, { ...e, fin: true }, fuera(50, 40, 35900), -Infinity), false);

  // Camino nuevo desde (50 m, 40 m al norte) hasta la parada: la ruta original no cambia
  const nuevo = [[LAT + 40 / 110574, lon(50)], [LAT + 40 / 110574, lon(100)], [LAT, lon(100)]];
  const viva = conCaminoPie(ruta, 0, nuevo, 70);
  assert.deepEqual(ruta.tramos[0].puntos, [[LAT, lon(0)], [LAT, lon(100)]]);
  assert.equal(viva.tramos[1], ruta.tramos[1]);
  assert.deepEqual([viva.tramos[0].puntos, viva.tramos[0].segundos, viva.tramos[0].real], [nuevo, 70, true]);
  const g2 = prepararRuta(viva);
  // Misma proyección en metros que la original, aunque el tramo 0 empiece en otro sitio: si no, la
  // posición anterior (para la velocidad) quedaría desplazada (63 m a 500 m del principio)
  const lejos = [LAT + 500 / 110574, lon(50)];
  assert.deepEqual(g2.xy(lejos), geo.xy(lejos));
  assert.deepEqual(prepararRuta(conCaminoPie(viva, 0, [lejos, nuevo.at(-1)], 400)).xy(lejos), geo.xy(lejos));
  assert.equal(desvioAPie(g2, e, fuera(80, 40, 35920), -Infinity), false);           // ya va por el nuevo
  // El seguimiento avanza sobre el nuevo y pasa a esperar la guagua al llegar a la parada
  const r = avanzar(g2, e, fuera(100, 0, 35990, 5));
  assert.equal(r.estado.k, 1);
});

/**
 * Ejecuta una función con la zona horaria de Canarias, sea cual sea la del PC, y deja la que había.
 * @param {function(): void} f función.
 */
function enCanarias(f) {
  const antes = process.env.TZ;
  process.env.TZ = "Atlantic/Canary";
  try {
    f();
  } finally {
    if (antes === undefined) delete process.env.TZ;
    else process.env.TZ = antes;
  }
}

test("segundos del día: la hora del reloj, también en una ruta que cruza la medianoche", () => {
  enCanarias(() => {
    assert.equal(new Date(2027, 6, 1).getTimezoneOffset(), -60);   // la zona se ha aplicado (verano, UTC+1)
    assert.equal(segundosDelDia("2027-03-27", new Date(2027, 2, 27, 18, 0).getTime()), 18 * 3600);
    // Consulta del 27, ya pasada la medianoche: el cambio de hora aún no ha llegado (es a la 1:00)
    assert.equal(segundosDelDia("2027-03-27", new Date(2027, 2, 28, 0, 20).getTime()), 24 * 3600 + 1200);
    assert.equal(segundosDelDia("2027-03-28", new Date(2027, 2, 27, 23, 50).getTime()), -600);
  });
});

test("segundos del día en los domingos de cambio de hora: la hora del reloj, sin 60 min de error", () => {
  enCanarias(() => {
    const casos = [["2027-03-28", [2027, 2, 28, 18, 0]], ["2027-10-31", [2027, 9, 31, 18, 0]],
      // Rutas del sábado que acaban el domingo, después del cambio
      ["2027-03-27", [2027, 2, 28, 3, 30]], ["2027-10-30", [2027, 9, 31, 3, 30]]];
    assert.deepEqual(casos.map(([fecha, d]) => segundosDelDia(fecha, new Date(...d).getTime()) / 3600), [18, 18, 27.5, 27.5]);
    // Los límites del día y del cambio (a la 1:00): 0:00, 0:59:59, 2:00 y 23:59:59 del domingo de marzo
    const seg = [[0, 0, 0], [0, 59, 59], [2, 0, 0], [23, 59, 59]].map((h) => segundosDelDia("2027-03-28", new Date(2027, 2, 28, ...h).getTime()));
    assert.deepEqual(seg, [0, 3599, 7200, 86399]);
    // Octubre: la 1:30 pasa 2 veces; las 2 son la 1:30, y el lunes la cuenta sigue bien desde el domingo
    const dos = [0, 1].map((h) => segundosDelDia("2027-10-31", Date.UTC(2027, 9, 31, h, 30)));
    assert.deepEqual(dos, [5400, 5400]);
    assert.equal(segundosDelDia("2027-10-31", new Date(2027, 10, 1, 0, 10).getTime()), 86400 + 600);
  });
});

test("fecha local de un momento, también a los 2 lados de la medianoche", () => {
  assert.equal(fechaISO(new Date(2027, 0, 5, 0, 0, 0).getTime()), "2027-01-05");
  assert.equal(fechaISO(new Date(2026, 11, 31, 23, 59, 59).getTime()), "2026-12-31");
});
