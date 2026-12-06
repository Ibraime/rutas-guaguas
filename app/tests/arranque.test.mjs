// Texto de los tiempos del arranque (pantalla "i").

import assert from "node:assert/strict";
import { test } from "node:test";

import { textoArranque } from "../src/arranque.js";

const SIN_MAPA = { librerias: null, estilo: null, fondo_leido: null, fondo: null };

test("arranque: listo, pasos de los datos y, si se ha abierto, el mapa", () => {
  assert.equal(textoArranque(null, SIN_MAPA), "Sin medir.");
  const app = { modulos: 300, listo: 1240, datos: { inicio: 180, leer_red: 90, red: 610, sitios: 820, peatonal: 950, total: 960 } };
  assert.equal(textoArranque(app, SIN_MAPA), "Buscar, listo a 1,2 s de abrir la app (JS cargado a 300 ms). "
    + "Datos: 960 ms (red leída 90 ms, red 610 ms, sitios 820 ms, grafo peatonal 950 ms), empezando a 180 ms.");
  assert.match(textoArranque(app, { librerias: 300, estilo: 700, fondo_leido: 1500, fondo: null }), / Mapa, la primera vez: librerías 300 ms, mapa 700 ms, fondo leído 1,5 s\.$/);
  // Sin grafo peatonal (o si falló): ese paso no sale
  assert.match(textoArranque({ modulos: 200, listo: 900, datos: { ...app.datos, peatonal: null } }, SIN_MAPA), /sitios 820 ms\), /);
});
