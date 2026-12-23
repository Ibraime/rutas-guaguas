// Registro del último viaje con avisos (registro_viaje.js): contadores, retraso y texto.
import assert from "node:assert/strict";
import { test } from "node:test";

import { anotarAviso, anotarPosicion, nuevoRegistro, textoRegistro } from "../src/registro_viaje.js";

/** Instante de hoy a una hora local. */
const a = (h, m, s = 0) => new Date(2026, 11, 7, h, m, s).getTime();

test("sin viaje: lo dice", () => {
  assert.equal(textoRegistro(null), "Aún no hay ningún viaje con avisos.");
});

test("cuenta posiciones por fuente y con la app detrás, el mayor retraso y los avisos", () => {
  const r = nuevoRegistro("L12", a(10, 0), true);
  anotarPosicion(r, "mapa", false, a(10, 0, 1), a(10, 0, 2));
  anotarPosicion(r, "fondo", true, a(10, 5), a(10, 5, 1));
  // Congelada: la lectura de las 10:06 llega a las 10:09
  anotarPosicion(r, "fondo", true, a(10, 6), a(10, 9));
  anotarAviso(r, "preparate", "notificacion", true, a(10, 8));
  assert.deepEqual([r.mapa, r.fondo, r.detras, r.retrasoMax, r.ultimaDetras], [1, 2, 2, 180, a(10, 9)]);
  // Sin coordenadas en lo que se guarda
  assert.doesNotMatch(JSON.stringify(r), /lat|lon/);
  r.fin = a(10, 20);
  assert.equal(textoRegistro(r), "L12, desde las 10:00 (avisos encendidos solos) hasta las 10:20. "
    + "Posiciones: 1 del mapa y 2 de segundo plano; 2 con la app detrás (la última a las 10:09). "
    + "Mayor retraso de una posición: 180 s. Avisos: Prepárate a las 10:08 (notificación, app detrás).");
});

test("fases del seguimiento, descartadas, caminos a pie y último error; sin coordenadas", async () => {
  const { anotarError, anotarFase } = await import("../src/registro_viaje.js");
  const r = nuevoRegistro("12", a(11, 50), true);
  anotarFase(r, "andando", a(11, 50));
  anotarFase(r, "andando", a(11, 51));            // la misma: no se repite
  anotarFase(r, "esperando la 12", a(11, 52));
  anotarFase(r, "en la 12", a(12, 0, 30));
  r.malas = 12;
  r.pie = 1;
  anotarError(r, new Error("x is undefined"), a(12, 1));
  anotarError(r, new Error("x is undefined"), a(12, 2));
  assert.doesNotMatch(JSON.stringify(r), /lat|lon/);
  assert.equal(textoRegistro(r), "12, desde las 11:50 (avisos encendidos solos). "
    + "Posiciones: 0 del mapa y 0 de segundo plano; 0 con la app detrás. Descartadas por mala precisión: 12. "
    + "Mayor retraso de una posición: 0 s. Avisos: ninguno. "
    + "Seguimiento: andando 11:50, esperando la 12 11:52, en la 12 12:00. Camino a pie recalculado: 1 vez. "
    + "Error: x is undefined (a las 12:02, 2 veces).");
  // Un registro guardado por una versión anterior (sin esas partes) se sigue leyendo
  const viejo = nuevoRegistro("9", a(11, 0), false);
  for (const c of ["malas", "fases", "pie", "error"]) delete viejo[c];
  assert.match(textoRegistro(viejo), /^9, desde las 11:00\. Posiciones: 0 del mapa .* Avisos: ninguno\.$/);
});
