// Aviso para actualizar los datos (caducidad.js): por antigüedad y por el fin del rango.

import assert from "node:assert/strict";
import { test } from "node:test";

import { avisoDatos, formaDeUso } from "../src/caducidad.js";

const info = (generado, hasta, aviso_datos = { antiguos_dias: 30, fin_dias: 14 }) =>
  ({ generado: `${generado}T21:08:31+00:00`, rango: { desde: generado, hasta }, aviso_datos });

test("datos recientes y lejos del fin: sin aviso", () => {
  assert.equal(avisoDatos(info("2026-12-05", "2027-12-31"), "2026-12-06"), null);
  assert.equal(avisoDatos(info("2026-12-05", "2027-12-31"), "2027-01-04"), null); // 30 días justos
});

test("más días de los de config: aviso discreto con los días", () => {
  const a = avisoDatos(info("2026-12-05", "2027-12-31"), "2027-01-08");
  assert.equal(a.fuerte, false);
  assert.match(a.texto, /^Datos de hace 34 días: conviene actualizarlos/);
  assert.match(a.texto, /actualizar_movil\.bat/);
  // Con otro número de días en config.toml
  assert.equal(avisoDatos(info("2026-12-05", "2027-12-31", { antiguos_dias: 60, fin_dias: 14 }), "2027-01-08"), null);
});

test("cerca del fin del rango: aviso fuerte, aunque los datos sean recientes", () => {
  const a = avisoDatos(info("2027-12-20", "2027-12-31"), "2027-12-21");
  assert.deepEqual(a.fuerte, true);
  assert.match(a.texto, /acaban el 31\/12\/2027 \(en 10 días\)/);
  assert.match(avisoDatos(info("2027-12-20", "2027-12-31"), "2027-12-30").texto, /\(en 1 día\)/);
  assert.match(avisoDatos(info("2027-12-20", "2027-12-31"), "2027-12-31").texto, /\(hoy\)/);
  assert.equal(avisoDatos(info("2027-12-01", "2027-12-31"), "2027-12-16"), null); // 15 días: aún no
});

test("pasado el fin del rango: aviso fuerte", () => {
  const a = avisoDatos(info("2026-12-05", "2027-12-31"), "2028-01-02");
  assert.equal(a.fuerte, true);
  assert.match(a.texto, /^Los horarios cargados acabaron el 31\/12\/2027/);
});

test("en la web, cómo se actualiza es distinto (sin cable)", () => {
  const a = avisoDatos(info("2026-12-05", "2027-12-31"), "2027-01-08", "web");
  assert.match(a.texto, /servir_app/);
  assert.doesNotMatch(a.texto, /cable/);
});

test("en una web publicada para cualquiera no se pide actualizar nada", () => {
  const textos = [["2027-12-31", "2027-01-08"], ["2027-01-10", "2027-01-08"], ["2027-01-01", "2027-01-08"]]
    .map(([hasta, hoy]) => avisoDatos(info("2026-12-05", hasta), hoy, "publica").texto);
  assert.match(textos[0], /^Datos de hace 34 días: los horarios pueden haber cambiado\. Esta demostración no se actualiza sola/);
  assert.match(textos[1], /acaban el 10\/01\/2027 \(en 2 días\)\. Esta demostración/);
  assert.match(textos[2], /acabaron el 01\/01\/2027\. Esta demostración/);
  for (const t of textos) assert.doesNotMatch(t, /PC|servir_app|\.bat|cable/);
});

test("forma de uso: nativa, web propia (este equipo o ts.net) o publicada", () => {
  assert.equal(formaDeUso(true, "localhost"), "nativa");
  for (const h of ["127.0.0.1", "localhost", "equipo.red.ts.net"]) assert.equal(formaDeUso(false, h), "web");
  for (const h of ["alguien.github.io", "ts.net.example.com", "localhost.example.com", "ts.net"]) assert.equal(formaDeUso(false, h), "publica");
});

test("sin valores en el manifiesto (paquete antiguo): 30 y 14 días", () => {
  assert.equal(avisoDatos(info("2026-12-05", "2027-12-31", undefined), "2027-01-04"), null);
  assert.equal(avisoDatos(info("2026-12-05", "2027-12-31", null), "2027-01-05").fuerte, false);
});
