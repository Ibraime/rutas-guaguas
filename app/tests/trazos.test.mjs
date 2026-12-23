// Datos de la vista de ruta en el mapa: recorte de recorridos, caminos a pie y colores.
// Con un paquete hecho a mano y, si existe, con el real.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

import { coloresDeRuta, seParecen, textoSobre } from "../src/colores.js";
import { PRIORIDAD, ROCE, enLinea, encimaAutomatica, etiquetasDeRuta, iconoParadas, flechasDeLinea, flechasDeRuta, lineasDeRuta, marcasDeRuta, paradasDeRuta, puntosAndar, recorridoLineaGeojson, rocesDeRuta } from "../src/dibujo.js";
import { haversineM } from "../src/geo.js";
import { crearRed } from "../src/paquete.js";
import { leerPeatonal, nodosDeParadas } from "../src/peatonal.js";
import { lugarDeCoordenadas, lugarDeParadas, opciones, parametrosDe, planificar } from "../src/planificador.js";
import { caminoAPie, crearTrazos, indiceCaminos, recorridosDeLinea, rutaMapa, trazoGuagua } from "../src/trazos.js";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// Línea con 4 paradas (0..3); entre la 1 y la 2 el recorrido da un rodeo; hasta la 3, recta.
const RED = {
  stop_ids: ["A", "B", "C", "D"], stop_nombres: ["Uno", "Dos", "Tres", "Cuatro"],
  stop_lat: [28.1, 28.1, 28.1, 28.1], stop_lon: [-15.4, -15.39, -15.38, -15.37],
  ruta_paradas_ini: [0], ruta_paradas: [0, 1, 2, 3], ruta_estimada: [0, 1, 1, 1], viaje_horas_ini: [0],
  llegadas: [100, 200, 300, 400], salidas: [100, 210, 310, 400],
};
const TZ = {
  viaje_trazo: [0], trazo_ini: [0], trazo_n: [5], trazo_lat0: [2810000], trazo_lon0: [-1540000],
  punto_dlat: [0, 0, 500, -500, 0], punto_dlon: [0, 1000, 500, 500, 1000],
  trazo_paradas_ini: [0], parada_vertice: [0, 1, 3, 4], parada_recta: [0, 0, 0, 1],
  camino_clave: [0 * 65536 + 2, 1 * 65536 + 3], camino_ini: [0, 2], camino_n: [2, 1],
  camino_dlat: [10, 20, 5], camino_dlon: [30, 40, 6],
};

test("el recorrido se recorta entre la subida y la bajada, con todas las paradas y sus horas", () => {
  const r = trazoGuagua(TZ, RED, { viaje: 0, ruta: 0, pos_subida: 1, pos_bajada: 2, dia: 0 });
  assert.deepEqual(r.puntos, [[28.1, -15.39], [28.105, -15.385], [28.1, -15.38]]);
  assert.deepEqual(r.paradas.map((p) => [p.id, p.hora, p.estimada, p.vertice]), [["B", 210, true, 0], ["C", 300, true, 2]]);
  assert.deepEqual(r.rectas, []);
});

test("los tramos sin recorrido conocido salen marcados y las horas de otro día se desplazan", () => {
  const r = trazoGuagua(TZ, RED, { viaje: 0, ruta: 0, pos_subida: 0, pos_bajada: 3, dia: -1 });
  assert.deepEqual(r.rectas, [[3, 4]]);
  assert.deepEqual(r.paradas.map((p) => p.hora), [100 - 86400, 200 - 86400, 300 - 86400, 400 - 86400]);
  assert.equal(r.puntos.length, 5);
});

test("recorrido de una línea desde una parada (tarjeta de parada): entero, con la parada marcada", () => {
  // 2 rutas de la línea 0 con el mismo trazado (se dibuja una vez); la línea 1 no tiene rutas
  const red = { ...RED, ruta_paradas_ini: [0, 0], ruta_linea: [0, 0], ruta_n_paradas: [4, 4], ruta_viajes_ini: [0, 1],
    viaje_destino: ["Cuatro", "Cuatro"] };
  const tz = { ...TZ, viaje_trazo: [0, 0] };
  const [r, ...resto] = recorridosDeLinea(tz, red, 0, [1]);
  assert.equal(resto.length, 0);
  assert.deepEqual([r.destino, r.aqui, r.vertices, r.puntos.length], ["Cuatro", 1, [0, 1, 3, 4], 5]);
  // Parada final: no sale nada de ella, así que se enseña el recorrido que acaba ahí
  assert.equal(recorridosDeLinea(tz, red, 0, [3])[0].aqui, 3);
  // Filtro por destino (fila de salidas); si no coincide ninguno, todos
  assert.equal(recorridosDeLinea(tz, red, 0, [1], "Cuatro").length, 1);
  assert.equal(recorridosDeLinea(tz, red, 0, [1], "Otro").length, 1);
  assert.deepEqual(recorridosDeLinea(tz, red, 1, [1]), []);
  // GeoJSON: lo anterior a la parada aparte (tenue) y las paradas sobre la línea
  const g = recorridoLineaGeojson([r], "#E2001A");
  assert.deepEqual(g.lineas.features.map((f) => [f.properties.antes, f.geometry.coordinates.length]), [[true, 2], [false, 4]]);
  assert.deepEqual(g.paradas.features.map((f) => [f.properties.tipo, f.properties.antes]),
    [["parada", true], ["aqui", false], ["parada", false], ["parada", false]]);
  assert.deepEqual(g.paradas.features[2].geometry.coordinates, [r.puntos[3][1], r.puntos[3][0]]);
  // Desde la primera parada no hay trozo anterior
  assert.equal(recorridoLineaGeojson([{ ...r, aqui: 0 }], "#000000").lineas.features.length, 1);
});

test("índice de caminos: claves desde sus diferencias e inicios desde los puntos", () => {
  // Claves por encima de 2^31 (parada 40000): no deben desbordar
  const claves = [2, 65536 + 3, 40000 * 65536 + 7, 65535 * 65536 + 65535];
  const dclave = Uint32Array.from(claves, (c, k) => c - (k ? claves[k - 1] : 0));
  const r = indiceCaminos(dclave, Uint16Array.from([2, 1, 5, 3]));
  assert.deepEqual([...r.camino_clave], claves);
  assert.deepEqual([...r.camino_ini], [0, 2, 3, 8]);
  const vacio = indiceCaminos(new Uint32Array(0), new Uint16Array(0));
  assert.equal(vacio.camino_clave.length, 0);
});

test("camino a pie en los 2 sentidos, y null si no se conoce", () => {
  const ida = caminoAPie(TZ, RED, 0, 2);
  assert.deepEqual(ida, [[28.1001, -15.3997], [28.1003, -15.3993]]);
  assert.deepEqual(caminoAPie(TZ, RED, 2, 0), [...ida].reverse());
  assert.equal(caminoAPie(TZ, RED, 1, 3).length, 1);
  assert.equal(caminoAPie(TZ, RED, 0, 1), null);
  assert.equal(caminoAPie(TZ, RED, 2, 3), null);
});

test("los trazos de otros horarios se rechazan (los índices de viaje no coincidirían)", () => {
  assert.throws(() => crearTrazos({ red_sha256: "x" }, new ArrayBuffer(0), { manifiesto: { sha256: "y" } }), /no son de estos horarios/);
});

test("colores: el de la línea, y otro si se repite o se parece a uno anterior", () => {
  assert.deepEqual(coloresDeRuta(["E2001A", "009EE0"]), ["E2001A", "009EE0"]);
  const otro = coloresDeRuta(["1D5C8C", "1D5C8C", "1D5C8C"]);
  assert.equal(otro[0], "1D5C8C");
  for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) assert.equal(seParecen(otro[i], otro[j]), false, otro.join());
  assert.equal(coloresDeRuta(["no es un color"])[0], "5F6368");
  assert.equal(textoSobre("F9A825"), "000000");
  assert.equal(textoSobre("1D5C8C"), "FFFFFF");
});

// Ruta con 2 guaguas (la 2.ª, con un trozo en recta) y, si `andar`, un tramo a pie al final
const guagua = (nombre, puntos, horas, rectas = []) => ({ tipo: "guagua", linea: { nombre }, puntos, rectas, llegada: horas.at(-1),
  paradas: horas.map((hora, i) => ({ lat: puntos[i][0], lon: puntos[i][1], hora, estimada: nombre[0] === "X" })) });
const rutaDe = (andar) => ({ tramos: [guagua("24", [[28, -15], [28, -15.1]], [100, 200]),
  guagua("X32", [[28, -15.1], [28, -15.2], [28, -15.3]], [300, 400, 500], [[1, 2]]),
  ...(andar ? [{ tipo: "andar", puntos: [[28, -15.3], [28.01, -15.3]], llegada: 600 }] : [])] });

test("marcas: la bajada de trasbordo, la última y el destino son distintas", () => {
  assert.deepEqual(marcasDeRuta(rutaDe(false)), { bajadas: [{ tipo: "trasbordo", siguiente: "X32" }, { tipo: "destino", siguiente: null }],
    destino: { lat: 28, lon: -15.3, hora: 500, estimada: true, aparte: false } });
  const m = marcasDeRuta(rutaDe(true));
  assert.deepEqual(m.bajadas.map((x) => x.tipo), ["trasbordo", "bajada"]);
  assert.deepEqual(m.destino, { lat: 28.01, lon: -15.3, hora: 600, estimada: true, aparte: true });
  const pie = marcasDeRuta({ tramos: [{ tipo: "andar", puntos: [[28, -15], [28, -15.1]], llegada: 50 }] });
  assert.deepEqual(pie, { bajadas: [], destino: { lat: 28, lon: -15.1, hora: 50, estimada: false, aparte: true } });
});

test("etiquetas: destino, trasbordo, última bajada y subidas, por ese orden de prioridad", () => {
  const ruta = rutaDe(true), es = etiquetasDeRuta(ruta, marcasDeRuta(ruta), (s, e) => `${e ? "≈" : ""}${s}`);
  assert.deepEqual(es.map((e) => [e.tipo, e.lineas.join(" ")]), [["meta", "Destino ≈600"], ["trasbordo", "Baja aquí 200, cambia a la X32"],
    ["bajada", "Baja aquí ≈500"], ["subida", "Sube 100"], ["subida", "Sube ≈300"]]);
  assert.deepEqual(es.map((e) => e.corto), ["Destino", "Cambia a la X32", "Baja aquí", "Sube", "Sube"]);
  assert.ok(PRIORIDAD.destino < PRIORIDAD.trasbordo && PRIORIDAD.meta < PRIORIDAD.trasbordo && PRIORIDAD.trasbordo < PRIORIDAD.bajada && PRIORIDAD.bajada < PRIORIDAD.subida);
  const directa = rutaDe(false);
  assert.deepEqual(etiquetasDeRuta(directa, marcasDeRuta(directa), String).map((e) => e.tipo), ["destino", "trasbordo", "subida", "subida"]);
});

test("GeoJSON: coordenadas [lon, lat], trozos en recta aparte y cada guagua acaba en su bajada", () => {
  const ruta = rutaDe(true), fs = lineasDeRuta(ruta, ["E2001A", "009EE0"]).features;
  assert.deepEqual(fs.map((f) => f.properties), [{ tipo: "guagua", color: "#E2001A", tramo: 0 },
    { tipo: "guagua", color: "#009EE0", tramo: 1 }, { tipo: "recta", color: "#009EE0", tramo: 1 }, { tipo: "andar" }]);
  assert.deepEqual(fs.map((f) => f.geometry.coordinates), [[[-15, 28], [-15.1, 28]], [[-15.1, 28], [-15.2, 28]],
    [[-15.2, 28], [-15.3, 28]], [[-15.3, 28], [-15.3, 28.01]]]);
  const ps = paradasDeRuta(ruta, ["E2001A", "009EE0"], marcasDeRuta(ruta)).features;
  assert.deepEqual(ps.map((f) => f.properties.tipo), ["subida", "trasbordo", "subida", "intermedia", "bajada", "meta"]);
});

test("las paradas (círculo, etiqueta y destino) se dibujan sobre la línea, no en la acera", () => {
  // Paradas del GTFS unos metros al norte de la línea; vertice = su punto en el recorrido
  const acera = 0.0002;
  const t = { tipo: "guagua", linea: { nombre: "24" }, puntos: [[28, -15], [28, -15.05], [28, -15.1]], rectas: [], llegada: 200,
    paradas: [{ lat: 28 + acera, lon: -15, hora: 100, estimada: false, vertice: 0 },
      { lat: 28 + acera, lon: -15.05, hora: 150, estimada: false, vertice: 1 },
      { lat: 28 + acera, lon: -15.1, hora: 200, estimada: false, vertice: 2 }] };
  const ruta = { tramos: [t] }, marcas = marcasDeRuta(ruta);
  assert.deepEqual(paradasDeRuta(ruta, ["E2001A"], marcas).features.map((f) => f.geometry.coordinates),
    [[-15, 28], [-15.05, 28], [-15.1, 28]]);
  assert.deepEqual(etiquetasDeRuta(ruta, marcas, String).map((e) => [e.tipo, e.lat, e.lon]), [["destino", 28, -15.1], ["subida", 28, -15]]);
  assert.equal(enLinea(t, { lat: 1, lon: 2 })[0], 1); // sin vértice: la parada tal cual
});

test("flechas del sentido: una a mitad de camino entre cada 2 paradas, con su rumbo", () => {
  // Hacia el este 100 m (parada en 0 y en 100 m) y luego hacia el norte 50 m (parada al final)
  const dLon = 100 / (111320 * Math.cos(28 * Math.PI / 180)), dLat = 50 / 110574;
  const t = { tipo: "guagua", puntos: [[28, -15], [28, -15 + dLon / 2], [28, -15 + dLon], [28 + dLat, -15 + dLon]],
    paradas: [{ vertice: 0 }, { vertice: 2 }, { vertice: 3 }] };
  const fs = flechasDeRuta({ tramos: [{ tipo: "andar", puntos: [] }, t] }, new Set(["1:1"])).features;
  assert.deepEqual(fs.map((f) => [f.properties.rumbo, f.properties.hecho]), [[90, true], [0, false]]);
  // La primera, a 50 m (justo en el vértice del medio); la segunda, a 25 m al norte de la parada
  assert.ok(Math.abs(fs[0].geometry.coordinates[0] - (-15 + dLon / 2)) < 1e-9);
  assert.ok(Math.abs(fs[1].geometry.coordinates[1] - (28 + dLat / 2)) < 1e-9);
  // Hacia el oeste, 270; 2 paradas en el mismo vértice, sin flecha
  const oeste = flechasDeRuta({ tramos: [{ tipo: "guagua", puntos: [[28, -15], [28, -15.01]], paradas: [{ vertice: 0 }, { vertice: 0 }, { vertice: 1 }] }] });
  assert.deepEqual(oeste.features.map((f) => f.properties.rumbo), [270]);
  // Recorrido de una línea: solo desde la parada de la tarjeta
  const rec = { puntos: t.puntos, vertices: [0, 2, 3], aqui: 1 };
  assert.deepEqual(flechasDeLinea([rec]).features.map((f) => f.properties.rumbo), [0]);
  assert.equal(flechasDeLinea([{ ...rec, aqui: 0 }]).features.length, 2);
});

test("el recorrido se corta en la bajada aunque la guagua siga y vuelva a pasar cerca", () => {
  // Trazado con una vuelta: A -> B -> (sigue, gira) -> C, que está al lado de B
  const tz = { ...TZ, trazo_n: [6], punto_dlat: [0, 0, 500, 500, -1000, 0], punto_dlon: [0, 1000, 500, -500, 20, 2000],
    parada_vertice: [0, 1, 4, 5], parada_recta: [0, 0, 0, 0] };
  const t = trazoGuagua(tz, RED, { viaje: 0, ruta: 0, pos_subida: 0, pos_bajada: 1, dia: 0 });
  assert.deepEqual(t.puntos, [[28.1, -15.4], [28.1, -15.39]]);
  const g = lineasDeRuta({ tramos: [{ tipo: "guagua", ...t }] }, ["E2001A"]).features;
  assert.deepEqual(g.map((f) => f.geometry.coordinates.at(-1)), [[-15.39, 28.1]]);
});

// Suite rápida (python -m pipeline.pruebas): sin los tests del paquete real de datos/app
const RAPIDA = process.env.PRUEBAS_RAPIDAS === "1";
const APP = join(RAIZ, "datos", "app");
test("paquete real: las rutas de los casos se dibujan con recorridos que encajan", {
  skip: RAPIDA ? "suite rápida" : existsSync(join(APP, "trazos.json")) ? false : "sin paquete real",
}, () => {
  const json = (f) => JSON.parse(readFileSync(join(APP, f), "utf-8"));
  const bin = (f) => { const b = readFileSync(join(APP, f)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
  const red = crearRed(json("red.json"), bin("red.bin"));
  const tz = crearTrazos(json("trazos.json"), bin("trazos.bin"), red);
  if (red.manifiesto.peatonal) {
    red.peatonal = leerPeatonal(gunzipSync(readFileSync(join(APP, "peatonal.bin.gz"))));
    red.peatonal_nodo = nodosDeParadas(red.peatonal, red.stop_ids);
  }
  const p = parametrosDe(red.manifiesto.parametros);
  let rutas = 0, guaguas = 0, aPie = 0, reales = 0, lejos = 0, saltos = 0, paradas = 0, desdePunto = 0;
  for (const c of json("referencia/casos_reales.json").casos.filter((x) => x.tipo === "plan")) {
    const lugar = (e) => (e.coords ? lugarDeCoordenadas(red, ...e.coords, "", p) : lugarDeParadas(red, e.paradas, ""));
    const plan = planificar(red, lugar(c.entrada.origen), lugar(c.entrada.destino), c.entrada.fecha, c.entrada.hora, p, opciones(c.entrada.opciones));
    plan.itinerarios.forEach((it, i) => {
      rutas++;
      const r = rutaMapa(tz, red, plan, i);
      assert.equal(r.tramos.length, it.tramos.length);
      r.tramos.forEach((t, k) => {
        if (t.tipo === "andar") {
          aPie++;
          reales += t.real;
          // Con grafo peatonal, desde o hasta un punto: camino real que empieza o acaba en el punto
          const o = it.tramos[k];
          if (red.peatonal && ((o.desde < 0 && c.entrada.origen.coords) || (o.hasta < 0 && c.entrada.destino.coords))) {
            desdePunto++;
            assert.ok(t.real && !t.aprox, `${c.id}: tramo a pie desde o hasta un punto en línea recta`);
            if (o.desde < 0 && c.entrada.origen.coords) assert.deepEqual(t.puntos[0], c.entrada.origen.coords);
            if (o.hasta < 0 && c.entrada.destino.coords) assert.deepEqual(t.puntos.at(-1), c.entrada.destino.coords);
          }
          return;
        }
        guaguas++;
        const o = it.tramos[k];
        assert.equal(t.paradas.length, o.pos_bajada - o.pos_subida + 1);
        assert.equal(t.paradas[0].hora, o.salida);
        assert.equal(t.paradas.at(-1).hora, o.llegada);
        assert.equal(t.paradas.at(-1).id, red.stop_ids[o.hasta]);
        assert.equal(t.paradas.at(-1).vertice, t.puntos.length - 1);
        for (const q of t.paradas) { paradas++; lejos += haversineM(...t.puntos[q.vertice], q.lat, q.lon) > 150; }
      });
      // Tramos seguidos: el siguiente empieza cerca de donde acaba el anterior
      for (let k = 1; k < r.tramos.length; k++) {
        saltos += haversineM(...r.tramos[k - 1].puntos.at(-1), ...r.tramos[k].puntos[0]) > 160;
      }
    });
  }
  // Todos los recorridos: cortado en CUALQUIER parada, acaba en el vértice de esa parada
  const vistos = new Set();
  let cortes = 0;
  for (let r = 0; r < red.ruta_linea.length; r++) {
    for (let v = red.ruta_viajes_ini[r]; v < red.ruta_viajes_ini[r] + red.ruta_n_viajes[r]; v++) {
      const k = tz.viaje_trazo[v];
      if (vistos.has(k)) continue;
      vistos.add(k);
      const entero = trazoGuagua(tz, red, { viaje: v, ruta: r, pos_subida: 0, pos_bajada: red.ruta_n_paradas[r] - 1, dia: 0 });
      for (let q = 1; q < red.ruta_n_paradas[r]; q++) {
        const t = trazoGuagua(tz, red, { viaje: v, ruta: r, pos_subida: q - 1, pos_bajada: q, dia: 0 });
        assert.ok(t.puntos.length > 0 && t.paradas.at(-1).vertice === t.puntos.length - 1, `trazo ${k}, parada ${q}`);
        assert.deepEqual(t.puntos.at(-1), entero.puntos[entero.paradas[q].vertice]);
        cortes++;
      }
    }
  }
  assert.equal(vistos.size, tz.trazo_n.length);
  // Con un solo operador hay menos recorridos y menos casos
  const varios = red.manifiesto.operadores.length > 1, minimo = varios ? 100 : 50;
  assert.ok(cortes > (varios ? 10000 : 1000), `${cortes} cortes`);
  assert.ok(rutas > minimo && guaguas > minimo * 2, `${rutas} rutas, ${guaguas} guaguas`);
  assert.equal(lejos, 0, `${lejos} de ${paradas} paradas a más de 150 m de su recorrido`);
  assert.equal(saltos, 0, "saltos entre tramos");
  assert.ok(reales / aPie > 0.9, `${reales} de ${aPie} tramos a pie con camino real`);
  if (red.peatonal) assert.ok(desdePunto > (varios ? 20 : 5), `${desdePunto} tramos a pie desde o hasta un punto`);
});

test("roces: 2 guaguas por la misma calle sí; el trasbordo en la misma parada, otra calle o poco trozo, no", () => {
  // 0,001 grados de longitud son unos 98 m en Gran Canaria; de latitud, unos 111 m
  const guagua = (...puntos) => ({ tipo: "guagua", puntos });
  const andar = (...puntos) => ({ tipo: "andar", puntos });
  // Ida por una calle (980 m) y vuelta por la misma: se pisan en todo menos los 60 m de cada extremo
  const ida = guagua([28.1, -15.40], [28.1, -15.39]);
  const r = rocesDeRuta({ tramos: [ida, andar([28.1, -15.39], [28.1, -15.39]), guagua([28.1, -15.39], [28.1, -15.40])] });
  assert.equal(r.length, 1);
  assert.deepEqual([r[0].a, r[0].b], [0, 2]);
  assert.ok(r[0].metros > 800 && r[0].metros < 900, `${r[0].metros}`);
  // Bajar y coger otra en la misma parada, hacia el norte: solo se tocan en el trasbordo
  assert.deepEqual(rocesDeRuta({ tramos: [ida, guagua([28.1, -15.39], [28.11, -15.39])] }), []);
  // Calle paralela a 22 m (0,0002 grados de latitud): no se pisan
  assert.deepEqual(rocesDeRuta({ tramos: [ida, guagua([28.1002, -15.39], [28.1002, -15.40])] }), []);
  // Solo 100 m juntas (sin contar los extremos): por debajo de ROCE.minimo
  assert.deepEqual(rocesDeRuta({ tramos: [ida, guagua([28.1, -15.39], [28.1, -15.3918], [28.11, -15.3918])] }), []);
  assert.equal(ROCE.minimo, 150);
  // Una sola guagua: nada
  assert.deepEqual(rocesDeRuta({ tramos: [ida] }), []);
});

test("roces: la de encima sin elegir es la primera aún sin recorrer entera; la elegida lleva arriba", () => {
  assert.equal(encimaAutomatica([0, 2], null), 0);
  assert.equal(encimaAutomatica([0, 2], { k: 0 }), 0);
  assert.equal(encimaAutomatica([0, 2], { k: 1 }), 2);
  assert.equal(encimaAutomatica([0, 2], { k: 3 }), 2);
  const ruta = rutaDe(true), colores = ["E2001A", "009EE0"];
  const arriba = ruta.tramos.findIndex((t, i) => i > 0 && t.tipo === "guagua");
  const fs = lineasDeRuta(ruta, colores, null, arriba).features;
  assert.ok(fs.filter((f) => f.properties.tramo === arriba).every((f) => f.properties.arriba === true));
  assert.ok(fs.filter((f) => f.properties.tramo !== arriba).every((f) => !("arriba" in f.properties)));
  const ps = paradasDeRuta(ruta, colores, marcasDeRuta(ruta), null, arriba).features;
  assert.ok(ps.some((f) => f.properties.arriba) && ps.some((f) => f.properties.tipo !== "meta" && !f.properties.arriba));
});

test("icono de las paradas: subidas y bajadas de la ruta resaltadas, sin repetir; sin ruta, el normal", () => {
  const g = (ids) => ({ tipo: "guagua", paradas: ids.map((id) => ({ id })) });
  const ruta = { tramos: [{ tipo: "andar" }, g(["A", "B", "C"]), g(["C", "D"]), { tipo: "andar" }] };
  assert.deepEqual(iconoParadas(ruta), ["match", ["get", "id"], ["A", "C", "D"], "parada-ruta", "parada-red"]);
  assert.equal(iconoParadas(null), "parada-red");
  assert.equal(iconoParadas({ tramos: [{ tipo: "andar" }] }), "parada-red");
});

test("círculos andando: cada tantos metros, seguidos aunque el tramo esté partido por el avance", () => {
  // Andar 100 m hacia el este (2 vértices intermedios) y una guagua: círculos cada 10 m, el 1.º a 5 m
  const M = 111320 * Math.cos((28.1 * Math.PI) / 180), lonA = (m) => -15.4 + m / M;
  const ruta = { tramos: [{ tipo: "andar", puntos: [[28.1, lonA(0)], [28.1, lonA(33)], [28.1, lonA(70)], [28.1, lonA(100)]] },
    { tipo: "guagua", puntos: [[28.1, lonA(100)], [28.1, lonA(500)]], paradas: [], rectas: [] }] };
  const metros = (f) => Math.round((f.geometry.coordinates[0] + 15.4) * M * 10) / 10;
  const p = puntosAndar(lineasDeRuta(ruta, ["E2001A"]), 10).features;
  assert.deepEqual(p.map(metros), [5, 15, 25, 35, 45, 55, 65, 75, 85, 95]);
  // Partido a 40 m: los mismos puntos (sin hueco ni círculo de más en el corte), los primeros hechos
  const corte = { k: 0, i: 1, punto: [28.1, lonA(40)] };
  const q = puntosAndar(lineasDeRuta(ruta, ["E2001A"], corte), 10).features;
  assert.deepEqual(q.map(metros), [5, 15, 25, 35, 45, 55, 65, 75, 85, 95]);
  assert.deepEqual(q.map((f) => f.properties.hecho), [true, true, true, true, false, false, false, false, false, false]);
  // Sin tramos andando, nada
  assert.deepEqual(puntosAndar(lineasDeRuta({ tramos: [ruta.tramos[1]] }, ["E2001A"]), 10).features, []);
});

test("bajo el dedo: sitios y paradas pegados, del más cercano; paradas del mismo punto y nombre juntas", async () => {
  const { bajoElDedo } = await import("../src/dibujo.js");
  const punto = (x, props) => ({ geometry: { type: "Point", coordinates: [x, 28.1] }, properties: props });
  const cafe = punto(-15.4301, { name: "Tafa Café", kind: "cafe" });
  const ida = punto(-15.4302, { id: "MUN:1", nombre: "Albareda" }), vuelta = punto(-15.4302, { id: "MUN:2", nombre: "Albareda" });
  const d = (f) => Math.abs(f.geometry.coordinates[0] + 15.4302) * 1e5; // px inventados: la parada, en el dedo
  const o = bajoElDedo([cafe, cafe], [ida, vuelta, ida], d);
  assert.deepEqual(o.map((x) => [x.tipo, x.nombre, x.ids ?? null]), [["parada", "Albareda", ["MUN:1", "MUN:2"]], ["sitio", "Tafa Café", null]]);
  // Uno solo: se abre directamente (mapa.js); nada: nada
  assert.equal(bajoElDedo([cafe], [], d).length, 1);
  assert.deepEqual(bajoElDedo([], [], d), []);
  // Como mucho max
  const muchos = Array.from({ length: 9 }, (_, i) => punto(-15.43 - i / 1e5, { name: `S${i}` }));
  assert.equal(bajoElDedo(muchos, [], d, 6).length, 6);
});
