// Demostración del seguimiento en ruta (botón "Ver demostración" de la pantalla de fuentes): la
// misma ruta siempre (la 49 del Auditorio al Intercambiador Santa Catalina), calculada con los
// datos de la app, y posiciones INVENTADAS sobre su recorrido a las horas del horario, a x20.
// No usa ningún trayecto grabado ni el GPS. Sin guardar
// horas de paso, sin viaje en curso, sin GPS en segundo plano ni notificaciones (ver enruta.js).

export const DEMO = {
  origen: "MUN:927",      // Auditorio
  destino: "MUN:20",      // Intercambiador Santa Catalina
  linea: "49",
  hora: 17 * 3600 + 40 * 60,
  ritmo: 20,              // 22 min de viaje en poco más de 1 min
  antes_s: 60,            // esperando en la parada antes de la salida
  parado_s: 15,           // parada en el destino al llegar (para que el seguimiento vea la llegada)
  velocidad_ms: 7,        // entre paradas, a unos 25 km/h; el resto del tiempo, parada
};

const R = 6371000;

/**
 * Distancia aproximada en metros entre 2 puntos [lat, lon] (equirrectangular: tramos cortos).
 * @param {number[]} a [lat, lon].
 * @param {number[]} b [lat, lon].
 * @returns {number}
 */
function metros(a, b) {
  const rad = Math.PI / 180, x = (b[1] - a[1]) * rad * Math.cos(((a[0] + b[0]) / 2) * rad), y = (b[0] - a[0]) * rad;
  return Math.hypot(x, y) * R;
}

/**
 * Fechas en las que probar la demostración: de lunes a viernes, desde hoy (o el primer día de los
 * datos) dentro del rango de los datos; si hoy ya está fuera, las últimas del rango. Como mucho 10
 * (un festivo sin la línea a esa hora se salta con la siguiente).
 * @param {string} hoy fecha local de hoy (AAAA-MM-DD).
 * @param {{desde: string, hasta: string}} rango fechas válidas de los datos.
 * @returns {string[]}
 */
export function fechasDemo(hoy, rango) {
  const dia = (f) => new Date(`${f}T12:00:00Z`);
  const iso = (d) => d.toISOString().slice(0, 10);
  const laborable = (d) => d.getUTCDay() >= 1 && d.getUTCDay() <= 5;
  const r = [];
  const adelante = hoy <= rango.hasta;
  let d = dia(adelante ? (hoy < rango.desde ? rango.desde : hoy) : rango.hasta);
  while (r.length < 10 && iso(d) >= rango.desde && iso(d) <= rango.hasta) {
    if (laborable(d)) r.push(iso(d));
    d.setUTCDate(d.getUTCDate() + (adelante ? 1 : -1));
  }
  return r;
}

/**
 * Posiciones inventadas de la demostración sobre el tramo en guagua de una ruta (rutaMapa): una
 * por segundo. Espera en la parada de subida, va de parada en parada a DEMO.velocidad_ms (más
 * deprisa si no le da tiempo) y llega a cada una a su hora; al final, se queda parada en el destino.
 * @param {object} ruta ruta del mapa con un solo tramo, en guagua ({puntos, paradas: [{hora, vertice}]}).
 * @param {string} fecha fecha de la consulta (AAAA-MM-DD): las horas son de ese día, en hora local.
 * @param {object} [o] DEMO (antes_s, parado_s, velocidad_ms).
 * @returns {Array<{lat: number, lon: number, precision: number, velocidad: number, rumbo: null, ms: number}>}
 */
export function posicionesDemo(ruta, fecha, o = DEMO) {
  const tramo = ruta.tramos.find((t) => t.tipo === "guagua");
  const { puntos, paradas } = tramo;
  // Distancia acumulada por el recorrido hasta cada vértice
  const acum = [0];
  for (let i = 1; i < puntos.length; i++) acum.push(acum[i - 1] + metros(puntos[i - 1], puntos[i]));
  /** Punto del recorrido a `d` metros del principio. */
  const en = (d) => {
    let i = 1;
    while (i < acum.length - 1 && acum[i] < d) i++;
    const tramoM = acum[i] - acum[i - 1], u = tramoM > 0 ? Math.min(1, Math.max(0, (d - acum[i - 1]) / tramoM)) : 0;
    return [puntos[i - 1][0] + u * (puntos[i][0] - puntos[i - 1][0]), puntos[i - 1][1] + u * (puntos[i][1] - puntos[i - 1][1])];
  };
  const [a, m, d] = fecha.split("-").map(Number);
  const ms = (s) => new Date(a, m - 1, d, 0, 0, s).getTime(); // segundos del día (pueden pasar de 86400)
  const pos = [];
  const poner = (dist, s, v) => {
    const [lat, lon] = en(dist);
    pos.push({ lat, lon, precision: 5, velocidad: v, rumbo: null, ms: ms(s) });
  };
  const t0 = paradas[0].hora;
  for (let s = t0 - o.antes_s; s < t0; s++) poner(0, s, 0);
  for (let q = 0; q + 1 < paradas.length; q++) {
    const d0 = acum[paradas[q].vertice], d1 = acum[paradas[q + 1].vertice];
    const ta = paradas[q].hora, tb = paradas[q + 1].hora, dt = tb - ta;
    // Parada hasta que le toca salir y después a la velocidad de la demostración (o la que haga
    // falta), para llegar a la siguiente a su hora. El seguimiento da por pasadas la parada de subida,
    // la antepenúltima y la penúltima al ALEJARSE de ellas: desde esas, sin esperar, a velocidad
    // constante todo el tramo (si esperase en ellas, se marcarían tarde)
    const sinEspera = q === 0 || q >= paradas.length - 3;
    const viaje = dt > 0 ? (sinEspera ? dt : Math.min(dt, Math.max(1, Math.round((d1 - d0) / o.velocidad_ms)))) : 0;
    const v = viaje > 0 ? (d1 - d0) / viaje : 0;
    for (let s = ta; s < tb; s++) {
      const salida = tb - viaje;
      if (s < salida) poner(d0, s, 0);
      else poner(d0 + ((s - salida) / viaje) * (d1 - d0), s, v);
    }
  }
  const tf = paradas.at(-1).hora, df = acum[paradas.at(-1).vertice];
  for (let s = tf; s <= tf + o.parado_s; s++) poner(df, s, 0);
  return pos;
}

/**
 * Fuente de posiciones de la demostración, con la forma de las de ubicacion.js (usarFuenteSimulada):
 * entrega las posiciones a `ritmo` veces la velocidad real.
 * @param {object[]} posiciones de posicionesDemo().
 * @param {string} fecha fecha de la consulta.
 * @param {number} [ritmo] veces más rápido (DEMO.ritmo).
 * @returns {{fecha: string, velocidad: number, demo: true, aFecha: function(string): void,
 *   seguir: function(function(object): void): function(): void}}
 */
export function crearFuenteDemo(posiciones, fecha, ritmo = DEMO.ritmo) {
  let i = 0; // sigue donde iba si el mapa apaga y vuelve a encender el GPS (p. ej. al cambiar el tema)
  return {
    fecha,
    velocidad: ritmo,
    demo: true,
    /** La fecha ya es la de la consulta: no hay nada que trasladar. */
    aFecha() {},
    /**
     * Entrega las posiciones hasta el final o hasta llamar a la función devuelta.
     * @param {function(object): void} alCambiar recibe cada posición.
     * @returns {function(): void}
     */
    seguir(alCambiar) {
      let parado = false, temporizador = null;
      const siguiente = () => {
        if (parado || i >= posiciones.length) return;
        alCambiar(posiciones[i]);
        i++;
        if (i < posiciones.length) temporizador = setTimeout(siguiente, (posiciones[i].ms - posiciones[i - 1].ms) / ritmo);
      };
      temporizador = setTimeout(siguiente, 0);
      return () => { parado = true; clearTimeout(temporizador); };
    },
  };
}
