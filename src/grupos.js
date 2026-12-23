// Agrupación de la lista de rutas por la guagua más larga (sin DOM: se prueba en Node).
//
// - "Guagua más larga" de una ruta: aquella en la que más minutos se va montado; en empate, la
//   de más metros. Rutas cuya guagua más larga es el MISMO viaje forman un grupo ("formas de
//   cogerla"). Una ruta toda andando va sola.
// - La cabeza de cada grupo es su primera ruta en el orden actual de la lista; los grupos van en
//   el orden de sus cabezas.
// - Condición: la ruta que llega antes, la de menos trasbordos y la de menos minutos andando se
//   ven siempre sin desplegar nada. Si ninguna de las visibles cumple alguna de ellas, la primera
//   ruta que la cumple sale suelta (fijada) junto a la cabeza de su grupo, y ese grupo pasa a
//   verse sin "Ver más" (si la ruta es la cabeza de un grupo de "Ver más", sube el grupo).
// - Las rutas de plan B de una misma línea (it.plan_b, servicio.js) forman un grupo: 1 tarjeta.
// - Las directas y los planes B se ven siempre: si una directa no es la cabeza de su grupo, sale
//   suelta, y sus grupos nunca se quedan en "Ver más".
// - Se ven los primeros `max` grupos (más los obligados); el resto, con "Ver más".

/** Criterios que siempre se ven: nombre, valor de una ruta y texto de la marca. */
export const CRITERIOS = [
  { clave: "llegada", valor: (it) => it.llegada, texto: "Llega antes" },
  { clave: "trasbordos", valor: (it) => it.trasbordos, texto: "Menos trasbordos" },
  { clave: "andar", valor: (it) => it.andando_s, texto: "Menos andar" },
];

/**
 * Clave de grupo de una ruta: su tarjeta de plan B o el viaje de su guagua más larga (o "andando").
 * @param {object} it itinerario de vista.js (tramos de guagua con viaje, salida, llegada y metros).
 * @returns {string}
 */
export function claveGrupo(it) {
  if (it.plan_b) return it.plan_b;
  const gs = it.tramos.filter((t) => t.tipo === "guagua");
  if (!gs.length) return "andando";
  let mejor = gs[0];
  for (const t of gs.slice(1)) {
    const dt = (t.llegada - t.salida) - (mejor.llegada - mejor.salida);
    if (dt > 0 || (dt === 0 && t.metros > mejor.metros)) mejor = t;
  }
  return `viaje ${mejor.viaje}/${mejor.dia ?? 0}`;
}

/**
 * Agrupa una lista ya ordenada.
 * @param {object[]} its itinerarios en el orden de la lista.
 * @param {number} [max] grupos visibles sin "Ver más".
 * @returns {{grupos: Array<{cabeza: number, resto: number[], fijadas: Array<{indice: number, criterios: string[]}>}>,
 *   visibles: number, condicion: number}}
 *   Índices sobre `its`. `visibles`: grupos que se ven sin "Ver más". `condicion`: criterios que
 *   no cumplía ninguna ruta visible y han obligado a fijar una ruta o subir un grupo (0 si no
 *   hizo falta).
 */
export function agruparRutas(its, max = 10) {
  const porClave = new Map(), grupos = [];
  its.forEach((it, i) => {
    const k = claveGrupo(it);
    if (!porClave.has(k)) {
      const g = { cabeza: i, resto: [], fijadas: [] };
      porClave.set(k, g);
      grupos.push(g);
    } else {
      porClave.get(k).resto.push(i);
    }
  });
  let visibles = Math.min(max, grupos.length), condicion = 0;
  /** Hace que la ruta i se vea: suelta si no es la cabeza de su grupo, y el grupo fuera de "Ver más". */
  const mostrar = (i, texto) => {
    const g = grupos.find((x) => x.cabeza === i || x.resto.includes(i) || x.fijadas.some((f) => f.indice === i));
    if (g.resto.includes(i) && !its[i].plan_b) {
      g.resto = g.resto.filter((x) => x !== i);
      g.fijadas.push({ indice: i, criterios: [texto] });
    }
    // Si estaba en "Ver más", sube justo detrás de los visibles
    const pos = grupos.indexOf(g);
    if (pos >= visibles) {
      grupos.splice(pos, 1);
      grupos.splice(visibles, 0, g);
      visibles++;
    }
  };
  for (const c of CRITERIOS) {
    if (!its.length) break;
    const mejor = Math.min(...its.map(c.valor));
    const vistas = grupos.slice(0, visibles).flatMap((g) => [g.cabeza, ...g.fijadas.map((f) => f.indice),
      ...(its[g.cabeza].plan_b ? g.resto : [])]);
    if (vistas.some((i) => c.valor(its[i]) === mejor)) continue;
    condicion++;
    // La primera de la lista que lo cumple (también la de un grupo de "Ver más")
    mostrar(its.findIndex((it) => c.valor(it) === mejor), c.texto);
  }
  its.forEach((it, i) => {
    if (it.plan_b || it.tramos.filter((t) => t.tipo === "guagua").length === 1) mostrar(i, "Directa");
  });
  return { grupos, visibles, condicion };
}
