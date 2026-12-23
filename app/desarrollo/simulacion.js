// SOLO DESARROLLO: simula el GPS con un trayecto .gpx, acelerado (x10 si no se dice otro ritmo), para ver el
// seguimiento en ruta en Chrome en el PC. No se publica nunca (servir_app solo copia app/src/);
// solo lo sirve `servir_app --salida datos/pruebas/... --desarrollo`, leyéndolo de app/desarrollo/
// y el .gpx de app/tests/datos/. Se activa con ?simular=<fichero.gpx> en 127.0.0.1. Al abrir el
// seguimiento, las horas del .gpx se trasladan a la fecha de la consulta (misma hora del día).

const VELOCIDAD = 10; // ritmo por defecto (uso manual); las pruebas piden otro con &ritmo=

/**
 * Fecha local (AAAA-MM-DD) de una hora en ms.
 * @param {number} ms hora (ms desde 1970).
 * @returns {string}
 */
function fechaLocal(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Traslada una hora local del día `desde` al día `hasta`, con la misma hora del día (y el mismo
 * desplazamiento a los puntos que caen pasada la medianoche).
 * @param {number} ms hora (ms desde 1970).
 * @param {string} desde fecha del trayecto (AAAA-MM-DD).
 * @param {string} hasta fecha de la consulta (AAAA-MM-DD).
 * @returns {number} ms trasladados.
 */
export function trasladar(ms, desde, hasta) {
  const dia = (f) => Date.UTC(...f.split("-").map((x, i) => Number(x) - (i === 1 ? 1 : 0)));
  const dias = Math.round((dia(hasta) - dia(desde)) / 86400000);
  const d = new Date(ms);
  d.setDate(d.getDate() + dias); // en hora local: no cambia la hora del día aunque cambie el horario de verano
  return d.getTime();
}

/**
 * Lee un .gpx y prepara una fuente de posiciones simulada.
 * Las horas del .gpx van en UTC, que en invierno es la hora de Canarias: se usan como hora local
 * del PC (sea cual sea su zona), para que cuadren con los horarios.
 * @param {string} url dirección del .gpx.
 * @param {number} [ritmo] cuántas veces más rápido que la realidad (1 a 100; VELOCIDAD por defecto).
 * @returns {Promise<{fecha: string, velocidad: number, aFecha: function(string): void,
 *   seguir: function(function(object): void): function(): void}>} fecha: la del trayecto hasta
 *   llamar a aFecha(fecha de la consulta), que traslada a ella las horas que se entreguen.
 */
export async function fuenteDeGpx(url, ritmo = VELOCIDAD) {
  if (!(ritmo >= 1 && ritmo <= 100)) ritmo = VELOCIDAD;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`No se pudo leer ${url}: ${r.status}`);
  const doc = new DOMParser().parseFromString(await r.text(), "application/xml");
  const puntos = [...doc.getElementsByTagName("trkpt")].map((p) => {
    const d = new Date(p.getElementsByTagName("time")[0].textContent);
    const v = Number(p.getElementsByTagName("speed")[0]?.textContent);
    return { lat: Number(p.getAttribute("lat")), lon: Number(p.getAttribute("lon")), precision: 5, rumbo: null,
      velocidad: Number.isFinite(v) ? v : null,
      ms: new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()).getTime() };
  });
  if (!puntos.length) throw new Error("El .gpx no tiene puntos");
  const original = fechaLocal(puntos[0].ms);
  let i = 0; // sigue donde iba si el GPS se apaga y se enciende (al ocultar la app)
  const fuente = {
    fecha: original,
    velocidad: ritmo,
    /**
     * Traslada las horas del trayecto a la fecha de la consulta (misma hora del día), para que la
     * simulación valga con cualquier paquete de datos.
     * @param {string} fecha fecha de la consulta (AAAA-MM-DD).
     */
    aFecha(fecha) {
      fuente.fecha = fecha;
    },
    /**
     * Entrega las posiciones a su ritmo hasta que se llame a la función devuelta.
     * @param {function(object): void} alCambiar recibe cada posición.
     * @returns {function(): void}
     */
    seguir(alCambiar) {
      let parado = false;
      const siguiente = () => {
        if (parado || i >= puntos.length) return;
        alCambiar({ ...puntos[i], ms: trasladar(puntos[i].ms, original, fuente.fecha) });
        i++;
        if (i < puntos.length) setTimeout(siguiente, (puntos[i].ms - puntos[i - 1].ms) / ritmo);
      };
      setTimeout(siguiente, 0);
      return () => { parado = true; };
    },
  };
  return fuente;
}
