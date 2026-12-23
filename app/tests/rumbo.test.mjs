// Rumbo del cono de la posición (rumbo.js): alpha a rumbo, giro de pantalla, rumbo del GPS,
// suavizado con el salto 359 -> 0, cuándo redibujar y el último rumbo al dejar de haber lecturas.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  QUIETO_MS, crearCierreRumbo, diferencia, hayQueRedibujar, rumboAMostrar, rumboDeAlpha, rumboDelGps, suavizar,
} from "../src/rumbo.js";

test("alpha del sensor a rumbo: 360 - alpha", () => {
  assert.equal(rumboDeAlpha(0), 0);      // arriba del móvil al norte
  assert.equal(rumboDeAlpha(90), 270);   // alpha crece al girar a la izquierda: oeste
  assert.equal(rumboDeAlpha(270), 90);   // este
  assert.equal(rumboDeAlpha(359), 1);
  assert.equal(rumboDeAlpha(null), null);
  assert.equal(rumboDeAlpha(undefined), null);
  assert.equal(rumboDeAlpha(NaN), null);
});

test("corrección por la orientación de la pantalla", () => {
  // Móvil girado a la izquierda (apaisado, ángulo 90): la parte de arriba del móvil mira al
  // oeste (alpha 90) y lo de arriba de la pantalla (su borde derecho) mira al norte
  assert.equal(rumboDeAlpha(90, 90), 0);
  assert.equal(rumboDeAlpha(0, 90), 90);
  assert.equal(rumboDeAlpha(0, 270), 270);
  assert.equal(rumboDeAlpha(10, 180), 170);
  assert.equal(rumboDeAlpha(0, NaN), 0);
});

test("rumbo del GPS solo si lo hay y se va a más de 1 m/s", () => {
  assert.equal(rumboDelGps(45, 1.5), 45);
  assert.equal(rumboDelGps(45, 1), null);    // 1 m/s no basta: tiene que ser MAYOR
  assert.equal(rumboDelGps(45, 0.3), null);
  assert.equal(rumboDelGps(45, null), null);
  assert.equal(rumboDelGps(null, 5), null);
  assert.equal(rumboDelGps(NaN, 5), null);
  assert.equal(rumboDelGps(-90, 5), 270);
});

test("suavizado por el camino corto, también en el salto 359 -> 0", () => {
  assert.equal(diferencia(359, 1), 2);
  assert.equal(diferencia(1, 359), -2);
  assert.equal(diferencia(10, 190), 180);
  assert.equal(suavizar(null, 370), 10);
  assert.equal(suavizar(350, 10, 0.5), 0);   // no 180
  assert.equal(suavizar(10, 350, 0.5), 0);
  const x = suavizar(358, 2, 0.25);          // 1/4 de 4 grados por el norte
  assert.ok(Math.abs(x - 359) < 1e-9, String(x));
  let r = 300;
  for (let i = 0; i < 50; i++) r = suavizar(r, 20);
  assert.ok(Math.abs(diferencia(r, 20)) < 0.01); // converge cruzando el norte
});

test("redibujar solo con 2 grados de cambio y como mucho 10 veces por segundo", () => {
  assert.equal(hayQueRedibujar(10, 11.9, 500), false);
  assert.equal(hayQueRedibujar(10, 12, 500), true);
  assert.equal(hayQueRedibujar(359, 1, 500), true);    // 2 grados cruzando el norte
  assert.equal(hayQueRedibujar(359, 0.5, 500), false);
  assert.equal(hayQueRedibujar(10, 50, 99), false);    // menos de 100 ms
  assert.equal(hayQueRedibujar(10, 50, 100), true);
  assert.equal(hayQueRedibujar(null, 50, 0), true);    // aparece el cono
  assert.equal(hayQueRedibujar(50, null, 0), true);    // desaparece
  assert.equal(hayQueRedibujar(null, null, 1000), false);
});

test("sin lecturas durante 500 ms se dibuja el último rumbo aunque cambie menos de 2 grados", () => {
  // Reloj falso: cola de temporizadores que el test hace avanzar
  let ahora = 0, sig = 1;
  const cola = new Map();
  const programar = (f, ms) => { cola.set(sig, { f, cuando: ahora + ms }); return sig++; };
  const cancelar = (id) => cola.delete(id);
  const avanzar = (ms) => {
    ahora += ms;
    for (const [id, t] of [...cola]) if (t.cuando <= ahora) { cola.delete(id); t.f(); }
  };
  // Simula mapa.js: suaviza, redibuja con el umbral y avisa al cierre de cada lectura
  let suave = null, dibujado = null, msDibujado = -1000;
  const dibujos = [];
  const pintar = (r) => { dibujado = r; msDibujado = ahora; dibujos.push(Math.round(r * 10) / 10); };
  const cierre = crearCierreRumbo((r) => { if (dibujado !== r) { suave = r; pintar(r); } }, programar, cancelar);
  const lectura = (r) => {
    suave = suavizar(suave, r);
    if (hayQueRedibujar(dibujado, suave, ahora - msDibujado)) pintar(suave);
    cierre.lectura(r);
  };
  assert.equal(QUIETO_MS, 500);
  lectura(100);                 // aparece el cono
  avanzar(200); lectura(101);   // 100,3: menos de 2 grados, no se dibuja
  avanzar(200); lectura(101);   // 100,5: tampoco
  assert.deepEqual(dibujos, [100]);
  avanzar(499);                 // aún no han pasado 500 ms desde la última lectura
  assert.deepEqual(dibujos, [100]);
  avanzar(1);                   // 500 ms sin lecturas: el último rumbo, 101
  assert.deepEqual(dibujos, [100, 101]);
  avanzar(5000);                // no se repite
  assert.deepEqual(dibujos, [100, 101]);
  lectura(101); avanzar(600);   // mismo rumbo ya dibujado: no se redibuja
  assert.deepEqual(dibujos, [100, 101]);
  lectura(102); cierre.parar(); avanzar(600);  // al parar el GPS, nada pendiente
  assert.deepEqual(dibujos, [100, 101]);
  lectura(null); avanzar(600);  // sin rumbo: no hay cierre
  assert.equal(cola.size, 0);
});

test("fuente: el sensor si hay lectura reciente; si no, el GPS; si no, sin cono", () => {
  assert.equal(rumboAMostrar({ rumbo: 90, ms: 1000 }, 180, 2500), 90);
  assert.equal(rumboAMostrar({ rumbo: 90, ms: 1000 }, 180, 3500), 180); // sensor callado 2,5 s
  assert.equal(rumboAMostrar({ rumbo: null, ms: 1000 }, 180, 1000), 180);
  assert.equal(rumboAMostrar(null, null, 0), null);
});
