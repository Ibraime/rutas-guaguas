// Lógica del router dentro del Web Worker, sin depender del Worker (se prueba en Node).
// Mensajes: cargar, info, buscar, lugar_ids, lineas, recorridos, planificar, mapa, ruta_demo, explicar,
// sitios_mapa, paradas_mapa, salidas, recorrido_linea, camino_pie. Ver worker.js.

import { crearRed } from "./paquete.js";
import { haversineM, segundosAndando } from "./geo.js";
import { caminoDesde, enganchePunto, leerPeatonal, nodosDeParadas } from "./peatonal.js";
import {
  buscarParadas, explicarLinea, lugarDeCoordenadas, lugarDeParadas, opciones, parametrosDe, planificar, salidaConMargen,
  textoSalida,
} from "./planificador.js";
import { paradasGeojson, proximasSalidas, ultimasDelDia } from "./salidas.js";
import { buscarSitios, crearIndiceSitios, fondoOcultoDe, sitiosGeojson } from "./sitios.js";
import { crearTrazos, recorridosDeLinea, rutaMapa } from "./trazos.js";
import { alternativasDe, itinerarioVista, lineasDeGrupo, listaLineas, planVista, recorridosLinea, tarjetasDe } from "./vista.js";

let red = null;
let ultimoPlan = null; // para "explicar" y "mapa" sin volver a calcular
let consulta = 0;      // número de ultimoPlan: "mapa" lo trae para no dibujar una ruta de otra búsqueda
let variantes = new Map(); // "ruta/hora" -> itinerario de ultimoPlan a otra hora (tarjetas), para "mapa"
let trazos = null;     // recorridos del mapa: se cargan al abrir el primero
let sitios = [];       // sitios del buscador y del mapa (vacío si no se han publicado)
let fondoOculto = [];  // ids de los sitios del fondo del mapa que repiten uno propio (sitios.js)

/**
 * SHA-256 en hexadecimal (Web Crypto, disponible en Workers y en Node).
 * @param {ArrayBuffer} datos bytes.
 * @returns {Promise<string>}
 */
async function sha256(datos) {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", datos));
  return Array.from(h, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Descomprime gzip con DecompressionStream (Chrome 80+, Node 18+). Si los bytes no empiezan por
 * la firma de gzip (1f 8b), ya vienen sin comprimir y se devuelven tal cual: en el APK de la app
 * nativa, el empaquetado de Android descomprime los .gz de assets (y les quita la extensión).
 * La integridad la comprueba siempre el SHA-256 del contenido sin comprimir.
 * @param {ArrayBuffer|Uint8Array} gz bytes (comprimidos o no).
 * @returns {Promise<ArrayBuffer>}
 */
async function descomprimir(gz) {
  const b = gz instanceof Uint8Array ? gz : new Uint8Array(gz);
  if (!(b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b)) return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  const flujo = new Blob([gz]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(flujo).arrayBuffer();
}

/**
 * Número de la última búsqueda hecha (el que devuelve "planificar" en `consulta`).
 * @returns {number}
 */
export function consultaActual() {
  return consulta;
}

/**
 * True si los recorridos del mapa ya están cargados.
 * @returns {boolean}
 */
export function hayTrazos() {
  return trazos !== null;
}

/**
 * Carga los recorridos del mapa (trazos.json + trazos.bin.gz) para la red cargada.
 * @param {object} manifiesto contenido de trazos.json.
 * @param {ArrayBuffer|Uint8Array} gz contenido de trazos.bin.gz.
 */
export async function cargarTrazos(manifiesto, gz) {
  if (!red) throw new Error("Datos no cargados");
  const binario = await descomprimir(gz);
  if ((await sha256(binario)) !== manifiesto.sha256) {
    throw new Error("Los recorridos descargados no coinciden con su manifiesto (SHA-256): vuelve a descargarlos");
  }
  trazos = crearTrazos(manifiesto, binario, red);
}

/**
 * Carga el grafo peatonal (peatonal.bin.gz) de la red cargada: caminos reales desde y hasta los
 * puntos libres. Sin él (o si falla), esos tramos van en línea recta x factor.
 * @param {ArrayBuffer|Uint8Array} gz contenido de peatonal.bin.gz.
 * @returns {Promise<{nodos: number, ms: {descomprimir_sha256: number, decodificar: number}}>} nodos y milisegundos de cada paso.
 */
export async function cargarPeatonal(gz) {
  if (!red) throw new Error("Datos no cargados");
  const esperado = red.manifiesto.peatonal?.sha256;
  if (!esperado) throw new Error("El paquete no trae grafo peatonal");
  const t0 = performance.now();
  const binario = await descomprimir(gz);
  if ((await sha256(binario)) !== esperado) {
    throw new Error("El grafo peatonal descargado no coincide con el manifiesto (SHA-256)");
  }
  const t1 = performance.now();
  const g = leerPeatonal(binario);
  red.peatonal = g;
  red.peatonal_nodo = nodosDeParadas(g, red.stop_ids);
  ultimoPlan = null;
  return { nodos: g.x.length, ms: { descomprimir_sha256: t1 - t0, decodificar: performance.now() - t1 } };
}

/**
 * Carga los sitios del buscador y del mapa (sitios.json.gz). Si fallan, la app sigue sin ellos.
 * @param {ArrayBuffer|Uint8Array} gz contenido de sitios.json.gz.
 * @returns {Promise<number>} cuántos se han cargado.
 */
export async function cargarSitios(gz) {
  const texto = new TextDecoder().decode(await descomprimir(gz));
  const datos = JSON.parse(texto);
  sitios = crearIndiceSitios(datos);
  fondoOculto = fondoOcultoDe(datos);
  return sitios.length;
}

/**
 * Carga el paquete: descomprime red.bin.gz, comprueba su SHA-256 contra el manifiesto
 * (un fichero corrupto o de otra versión daría rutas absurdas) y crea la red.
 * @param {object} manifiesto contenido de red.json.
 * @param {ArrayBuffer|Uint8Array} gz contenido de red.bin.gz.
 * @returns {Promise<object>} info del paquete y tiempos.
 */
export async function cargar(manifiesto, gz) {
  const t0 = performance.now();
  const binario = await descomprimir(gz);
  const t1 = performance.now();
  if ((await sha256(binario)) !== manifiesto.sha256) {
    throw new Error("Los datos descargados no coinciden con su manifiesto (SHA-256): vuelve a descargarlos");
  }
  const t2 = performance.now();
  red = crearRed(manifiesto, binario);
  ultimoPlan = null;
  trazos = null;
  return { ...info(), ms: { descomprimir: t1 - t0, sha256: t2 - t1, crear_red: performance.now() - t2 } };
}

/**
 * Datos del paquete para la interfaz: rango de fechas, fuentes, parámetros...
 * @returns {object}
 */
export function info() {
  if (!red) throw new Error("Datos no cargados");
  const m = red.manifiesto;
  return { generado: m.generado, rango: m.rango, fuentes: m.fuentes, parametros: m.parametros,
    festivos: m.festivos, vacaciones: m.vacaciones, avisos_fecha: m.avisos_fecha,
    operadores: Object.values(red.operadores).filter((o) => o.principal || red.linea_operador.includes(o.id)),
    paradas: red.stop_ids.length, lineas: red.linea_ids.length, aviso_datos: m.aviso_datos ?? null };
}

/**
 * Lugar de una consulta: un punto (GPS o mapa) o un grupo de paradas.
 * @param {object} l {punto: [lat, lon]} o {paradas}, con su nombre.
 * @param {object} p parámetros.
 * @returns {object} lugar del planificador.
 */
function lugarDe(l, p) {
  if (!l.punto) return lugarDeParadas(red, l.paradas, l.nombre ?? "");
  const [lat, lon] = l.punto;
  if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) throw new Error("Coordenadas no válidas");
  return lugarDeCoordenadas(red, lat, lon, l.nombre ?? "", p);
}

/**
 * Atiende un mensaje de la página.
 * @param {object} msg {tipo, ...datos}.
 * @returns {object} resultado (serializable con postMessage).
 */
export function atender(msg) {
  if (!red) throw new Error("Datos no cargados");
  switch (msg.tipo) {
    case "info":
      return info();
    case "buscar": {
      // Además de lo que da el oráculo (paradas, nombre, lineas), las líneas con su color
      const r = buscarParadas(red, msg.texto);
      for (const g of r.grupos) {
        g.lineas_vista = lineasDeGrupo(red, g.paradas);
        g.ids = g.paradas.map((s) => red.stop_ids[s]);
        g.nombres_distintos = new Set(g.paradas.map((s) => red.stop_nombres[s])).size;
      }
      return { ...r, sitios: buscarSitios(sitios, msg.texto) };
    }
    case "lugar_ids": {
      // Lugar guardado en la URL (stop_id, que no cambian al reexportar los datos).
      // Las paradas que ya no existan se ignoran.
      const indice = new Map(red.stop_ids.map((id, i) => [id, i]));
      const paradas = msg.ids.map((id) => indice.get(id)).filter((i) => i !== undefined);
      return { paradas, ids: paradas.map((s) => red.stop_ids[s]) };
    }
    case "lineas":
      return listaLineas(red);
    case "recorridos":
      return recorridosLinea(red, msg.linea);
    case "planificar": {
      const t0 = performance.now();
      const p = parametrosDe(red.manifiesto.parametros);
      const o = lugarDe(msg.origen, p), d = lugarDe(msg.destino, p);
      ultimoPlan = planificar(red, o, d, msg.fecha, msg.hora, p, opciones(msg.opciones));
      consulta++;
      const v = planVista(red, ultimoPlan, p);
      // "Última del día" (solo en pantalla, como "Sal a las": no cambia ninguna ruta)
      v.itinerarios.forEach((iv, i) => { iv.ultimas = ultimasDelDia(red, ultimoPlan.itinerarios[i], msg.fecha); });
      // Horas de cada tarjeta, con la ruta de cada hora ya lista para pintar
      variantes = new Map();
      v.tarjetas = tarjetasDe(red, ultimoPlan, p).map((t, k) => ({ ...t, horas: t.horas.map((h) => ({ ...h,
        opciones: h.opciones.map(({ ruta, it }) => {
          variantes.set(`${ruta}/${h.hora}`, it);
          const iv = { ...itinerarioVista(red, it, ultimoPlan, p), tambien: alternativasDe(red, it, ultimoPlan),
            ultimas: ultimasDelDia(red, it, msg.fecha), hora_guagua: h.hora };
          if (t.plan_b) iv.plan_b = `tarjeta ${k}`;
          // Una salida que ya ha pasado no lleva "Vas justo: sal ya"
          if (it.salida < ultimoPlan.hora) iv.salir = null;
          return { ruta, it: iv };
        }) })) }));
      // Las rutas de una misma tarjeta de plan B van en un solo grupo de la lista (grupos.js)
      v.tarjetas.forEach((t, k) => { if (t.plan_b) for (const i of t.rutas) v.itinerarios[i].plan_b = `tarjeta ${k}`; });
      return { ...v, consulta, ms: performance.now() - t0 };
    }
    case "mapa": {
      if (!ultimoPlan) throw new Error("No hay ninguna consulta que dibujar");
      if (msg.consulta !== undefined && msg.consulta !== consulta) throw new Error("Esa ruta es de una búsqueda anterior: ábrela otra vez desde la lista");
      if (!trazos) throw new Error("Recorridos del mapa no cargados");
      // Con "Sal a las ..." (o "Vas justo: sal ya") si empieza andando, para la lista bajo el mapa
      // msg.hora: la hora elegida en la tarjeta (la de su 1.ª guagua), si no es la del router
      const it = variantes.get(`${msg.ruta}/${msg.hora}`) ?? ultimoPlan.itinerarios[msg.ruta];
      const ruta = rutaMapa(trazos, red, { ...ultimoPlan, itinerarios: [it] }, 0);
      const sal = it.salida < ultimoPlan.hora ? null : salidaConMargen(red, it, ultimoPlan.hora, parametrosDe(red.manifiesto.parametros));
      return sal ? { ...ruta, salir: { texto: textoSalida(sal), justo: sal.justo, hora: sal.hora } } : ruta;
    }
    case "ruta_demo": {
      // Demostración (demo.js): la ruta de una sola guagua de esa línea entre 2 paradas, ya lista
      // para el mapa, o null si ese día no sale. No toca ultimoPlan: la búsqueda del usuario sigue
      if (!trazos) throw new Error("Recorridos del mapa no cargados");
      const p = parametrosDe(red.manifiesto.parametros);
      const indice = new Map(red.stop_ids.map((id, i) => [id, i]));
      const parada = (id) => {
        const s = indice.get(id);
        if (s === undefined) throw new Error(`La parada ${id} de la demostración no está en los datos`);
        return lugarDeParadas(red, [s], red.stop_nombres[s]);
      };
      const plan = planificar(red, parada(msg.origen), parada(msg.destino), msg.fecha, msg.hora, p, opciones({}));
      for (let i = 0; i < plan.itinerarios.length; i++) {
        const r = rutaMapa(trazos, red, plan, i);
        if (r.tramos.length === 1 && r.tramos[0].tipo === "guagua" && r.tramos[0].linea.nombre === msg.linea) return r;
      }
      return null;
    }
    case "camino_pie": {
      // Seguimiento andando (desvioAPie de seguimiento.js): camino desde la posición hasta la
      // parada de la guagua siguiente (stop_id) o hasta el final del tramo ([lat, lon]). Solo para
      // la pantalla: no cambia la ruta. null sin grafo peatonal, sin camino o a más de corte_m
      const g = red.peatonal;
      if (!g) return null;
      let destino, fin, hasta;
      if (msg.parada) {
        const s = red.stop_ids.indexOf(msg.parada);
        if (s < 0 || !(red.peatonal_nodo[s] >= 0)) return null;
        destino = { nodos: [red.peatonal_nodo[s]] };
        hasta = fin = [red.stop_lat[s], red.stop_lon[s]];
      } else {
        hasta = msg.hasta;
      }
      // Más lejos que corte_m en recta: ningún camino puede ser más corto. Sin recorrer el grafo
      if (haversineM(msg.lat, msg.lon, hasta[0], hasta[1]) > g.corte_dm / 10) return null;
      // Solo enganchar (sin distancias): caminoDesde recorre el grafo una vez
      destino ??= { pie: enganchePunto(g, hasta[0], hasta[1]) };
      const c = caminoDesde(g, enganchePunto(g, msg.lat, msg.lon), destino);
      if (!c) return null;
      const p = parametrosDe(red.manifiesto.parametros);
      // Hasta una parada, el camino acaba en su calle: se une con ella (como en rutaMapa)
      return { puntos: fin ? [...c.puntos, fin] : c.puntos, segundos: segundosAndando(c.dm / 10, p.velocidad_kmh, 1.0) };
    }
    case "sitios_mapa":
      // "fondo_oculto": miembro extra del GeoJSON, con los ids del fondo que no se pintan
      return { ...sitiosGeojson(sitios), fondo_oculto: fondoOculto };
    case "paradas_mapa":
      return paradasGeojson(red);
    case "salidas": {
      // Tarjeta de una parada del mapa: horas teóricas de las 2 horas siguientes
      const paradas = msg.ids.map((id) => red.stop_ids.indexOf(id)).filter((s) => s >= 0);
      if (!paradas.length) throw new Error("Esa parada no está en los datos");
      return proximasSalidas(red, paradas, msg.fecha, msg.hora);
    }
    case "recorrido_linea": {
      // Tarjeta de parada: recorrido de una línea que pasa por ella (en el mapa)
      const paradas = msg.ids.map((id) => red.stop_ids.indexOf(id)).filter((s) => s >= 0);
      if (!paradas.length) throw new Error("Esa parada no está en los datos");
      return recorridosDeLinea(trazos, red, msg.linea, paradas, msg.destino ?? null);
    }
    case "explicar":
      if (!ultimoPlan) throw new Error("No hay ninguna consulta que explicar");
      return explicarLinea(red, ultimoPlan, msg.linea);
    default:
      throw new Error(`Mensaje desconocido: ${msg.tipo}`);
  }
}
