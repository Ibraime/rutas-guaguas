"""Exporta los sitios con nombre que se pueden buscar en la app (fase 5, adelanto de 5.8).

Lee el extracto de OpenStreetMap (datos/crudo/osm) y se queda con los sitios de Gran Canaria
(recorte [osm] bbox) de las categorías de CATEGORIAS: hospitales, centros comerciales,
clínicas, farmacias, hoteles, estaciones, puertos, aeropuertos, playas, museos, mercados,
ayuntamientos u oficinas públicas, parques grandes, universidades e institutos, estadios y
polideportivos, y teatros y auditorios.

- Un sitio dibujado como punto usa ese punto.
- Un sitio dibujado como área (edificio o recinto, p. ej. un centro comercial) usa una de las
  entradas de su contorno si OSM las tiene (la principal antes que el resto) y, si no, un
  punto DENTRO del área (no el centroide, que en un área con forma de L puede caer fuera).
- Aeropuertos: el área es enorme (pistas incluidas); se usa el punto de su terminal
  (aeroway=terminal con nombre, a 3 km o menos) y su nombre queda como alternativo.
- Nombres: `name` y los alternativos que traiga (`alt_name`, `official_name`, `short_name`,
  `loc_name`, `name:es`), sin repetir.
- Si el nombre lleva entre paréntesis el operador del sitio (sus etiquetas `network` u `operator`)
  y ese operador no está en los datos de la app, se quita: con sus líneas fuera, no dice nada.
- Si el mismo sitio está como punto y como área (mismo tipo y nombre a menos de 150 m), se
  queda uno: el área con entrada, luego el área, luego el punto.

Salida: datos/app/sitios.json.gz (JSON comprimido; coordenadas x 1e5, ~1 m):
    {"formato": 1, "fecha": "...", "tipos": [...], "sitios": [[tipo, lat, lon, nombre, [alternativos]], ...],
     "fondo_oculto": [id, ...]}

"fondo_oculto": ids de los sitios del fondo del mapa (capa "pois" de datos/mapa, tipos de
FONDO_OCULTO) que ya están en la capa propia: mismo nombre sin tildes ni mayúsculas y a
FONDO_OCULTO_M o menos de un sitio propio (FONDO_OCULTO_RADIO para los tipos grandes, como el
aeropuerto, cuyo punto en el fondo y el nuestro pueden estar a más de 1 km). El mapa del móvil no los pinta, para que no salgan
2 veces. Sin fondo de mapa, la lista va vacía.

Datos © colaboradores de OpenStreetMap (ODbL).

Uso: python -m pipeline.exportar_sitios
"""

from __future__ import annotations

import argparse
import gzip
import json
import math
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

from pipeline import operadores
from pipeline.config import cargar_config, ruta_proyecto
from pipeline.descargar_osm import ultimo_extracto
from pipeline.extraer_mapa import puntos_del_mapa
from pipeline.raptor_ref.geo import haversine_m, normalizar

FORMATO = 1
E5 = 1e5
NOMBRES_ALTERNATIVOS = ("alt_name", "official_name", "short_name", "loc_name", "name:es")
# Entradas que no sirven para llegar a pie (de peor a mejor el resto: ver _prioridad_entrada)
ENTRADAS_NO = {"no", "service", "exit", "emergency", "garage", "staircase", "loading_dock"}
DUPLICADO_M = 150.0
# Tipos del fondo (capa "pois" de Protomaps) con equivalente propio: los mismos que FONDO_OCULTO
# de app/src/sitios.js (lo comprueba un test)
FONDO_OCULTO = ("beach", "marina", "ferry_terminal", "aerodrome", "museum", "townhall", "park",
                "university", "stadium", "theatre", "zoo", "library", "post_office", "school", "attraction")
FONDO_OCULTO_M = 200.0
# Radio propio de los tipos del fondo cuyo punto cae lejos del nuestro (recinto grande)
# (los "Los Azulejos" del fondo son 4 puntos en unos 400 m; el propio es 1)
FONDO_OCULTO_RADIO = {"aerodrome": 2000.0, "attraction": 1000.0}

Etiquetas = dict[str, str]


@dataclass
class Categoria:
    """Categoría de sitio: clave (la del mapa, "kind" de Protomaps), nombre y condición."""

    clave: str
    nombre: str
    es: Callable[[Etiquetas], bool]


def _tag(clave: str, *valores: str) -> Callable[[Etiquetas], bool]:
    """Condición "clave = uno de los valores".

    Parámetros:
        clave: etiqueta de OSM.
        valores: valores aceptados.
    """
    return lambda t: t.get(clave) in valores


AREA = "_m2"   # etiqueta añadida al leer: superficie del área en m2 (los nodos no la llevan)
ESTACION_M2_MIN = 1000.0
MARINA_M2_MIN = 10000.0
TERMINAL_MAX_M = 3000.0


def _m2(t: Etiquetas) -> float:
    """Superficie (m2) añadida al leer un área; 0 si es un punto.

    Parámetros:
        t: etiquetas (con AREA si es un área).
    """
    return float(t.get(AREA, 0) or 0)


def _estacion(t: Etiquetas) -> bool:
    """Estación de guaguas o intercambiador: amenity=bus_station con "estación", "intercambiador"
    o "transbordo" en el nombre, o de 1.000 m2 o más (fuera paradas de cabecera como Castillo de
    La Luz, cocheras como La Pardilla y las guaguas de las navieras).
    """
    if t.get("amenity") != "bus_station":
        return False
    n = normalizar(t.get("name") or t.get("name:es") or "")
    return any(p in n for p in ("estacion", "intercambiador", "transbordo")) or _m2(t) >= ESTACION_M2_MIN


def _puerto(t: Etiquetas) -> bool:
    """Terminal de barcos, puerto o puerto deportivo grande (10.000 m2 o más)."""
    return (t.get("amenity") == "ferry_terminal" or t.get("landuse") == "harbour"
            or (t.get("leisure") == "marina" and _m2(t) >= MARINA_M2_MIN))


def _aeropuerto(t: Etiquetas) -> bool:
    """Aeropuerto o aeródromo civil (fuera la base aérea)."""
    return t.get("aeroway") == "aerodrome" and t.get("landuse") != "military" and "military" not in t


def _oficina(t: Etiquetas) -> bool:
    """Ayuntamiento u oficina de la administración."""
    return t.get("amenity") == "townhall" or t.get("office") == "government"


CENTRO_COMERCIAL = ("centro comercial ", "c c ")   # "C.C." y "C. C." quedan así al normalizar
CENTRO_COMERCIAL_M2_MIN = 10000.0
ACADEMIAS = ("academia", "autoescuela", "idiomas", "english")


def _centro_comercial(t: Etiquetas) -> bool:
    """Centro comercial: shop=mall; building=retail, landuse=retail, shop=supermarket o
    shop=department_store cuyo nombre empieza por "Centro Comercial", "C.C." o "C. C." (en
    department_store, también "... Centro Comercial");
    shop=department_store con "Mall" o "Shopping" en el nombre o que es El Corte Inglés (por
    el nombre o por brand); o landuse=retail con nombre de CENTRO_COMERCIAL_M2_MIN o más."""
    nombre = t.get("name") or t.get("name:es") or ""
    n = normalizar(nombre)
    if t.get("shop") == "mall":
        return n not in NO_CENTRO_COMERCIAL
    if not nombre:
        return False
    empieza_cc = (n + " ").startswith(CENTRO_COMERCIAL)
    if t.get("shop") == "department_store":
        # "La Ciel Centro Comercial" lleva el prefijo al final: también cuenta
        return (empieza_cc or "centro comercial" in n or any(p in n.split() for p in ("mall", "shopping"))
                or EL_CORTE_INGLES in (n, normalizar(t.get("brand") or "")))
    comercial = t.get("building") == "retail" or t.get("landuse") == "retail" or t.get("shop") == "supermarket"
    return comercial and empieza_cc or (t.get("landuse") == "retail" and _m2(t) >= CENTRO_COMERCIAL_M2_MIN)


EL_CORTE_INGLES = "el corte ingles"
# Etiquetados shop=mall en OSM que se quitan a mano: MAKRO es un
# almacén mayorista (Monopol, que estuvo aquí, es un centro comercial pequeño de Triana)
NO_CENTRO_COMERCIAL = {"makro"}
# Elementos de OSM que se quitan a mano: El Corte Inglés de Telde,
# un punto suelto shop=department_store
NO_SITIO_OSM = {"n11504519493"}
# Nombre propio de sitios que en OSM se llaman igual; el de OSM pasa a alternativo.
# Mesa y López son 2 puntos (2 edificios) que luego se juntan en 1.
NOMBRE_OSM = {
    "n3237667079": "El Corte Inglés Mesa y López",
    "n3237667080": "El Corte Inglés Mesa y López",
    "w31508327": "El Corte Inglés Siete Palmas",
}


def cambios_a_mano(sitios: list[Sitio]) -> list[Sitio]:
    """Quita los sitios de NO_SITIO_OSM y pone el nombre de NOMBRE_OSM (el de OSM, a alternativo).

    Parámetros:
        sitios: leídos de OSM (antes de deduplicar).
    """
    salida = []
    for s in sitios:
        if s.osm in NO_SITIO_OSM:
            continue
        nuevo = NOMBRE_OSM.get(s.osm)
        if nuevo and nuevo != s.nombre:
            s.alternativos = [s.nombre, *(a for a in s.alternativos if normalizar(a) != normalizar(s.nombre))]
            s.nombre = nuevo
        salida.append(s)
    return salida


def nombre_base(tipo: str, nombre: str) -> str:
    """Nombre normalizado para juntar repetidos; en centros comerciales, sin "Centro Comercial",
    "C.C." ni "CC" delante ("El Tablero" y "Centro Comercial El Tablero" son el mismo).

    Parámetros:
        tipo: categoría del sitio.
        nombre: nombre.
    """
    n = normalizar(nombre)
    if tipo == "mall":
        for p in (*CENTRO_COMERCIAL, "cc "):
            if n.startswith(p) and len(n) > len(p):
                return n[len(p):]
    return n


def _universidad(t: Etiquetas) -> bool:
    """Universidad, instituto de secundaria (IES) o centro de FP (CIFP); fuera academias privadas."""
    n = normalizar(t.get("name") or t.get("name:es") or "")
    if any(p in n for p in ACADEMIAS):
        return False
    if t.get("amenity") == "university":
        return True
    return t.get("amenity") in ("school", "college") and (
        n.startswith(("ies ", "instituto de educacion secundaria", "cifp ", "centro integrado de formacion profesional")))


def _deporte(t: Etiquetas) -> bool:
    """Estadio, o polideportivo/pabellón/ciudad deportiva por el nombre (fuera gimnasios y clubes)."""
    if t.get("leisure") == "stadium":
        return True
    n = normalizar(t.get("name") or t.get("name:es") or "")
    return (t.get("leisure") == "sports_centre"
            and any(p in n for p in ("polideportivo", "pabellon", "estadio", "ciudad deportiva", "complejo deportivo",
                                     "centro deportivo", "piscina municipal", "campo municipal"))
            and not any(p in n for p in ("gimnasio", "gym", "fitness", "crossfit", "padel", "club")))


SIGLAS_COLEGIO = {"ceip", "ceo", "cpeips", "ceips"}
# Colegios que no cumplen la regla de siglas (C.P., C.E.P., privados e internacionales) y que
# se incluyen a mano por su nombre en OSM
SI_COLEGIO = {normalizar(n) for n in (
    "C.P. Buenavista I", "C.P. Federico García Lorca", "C.P. Islas Baleares", "C.P. Pepe Dámaso",
    "C.P. Santiago Ramón y Cajal", "C.E.P. Doramas", "C.E.P. Gutierrez de Rubalcava",
    "CPDEM The American School of Las Palmas", "CPDEP Escuela Noruega Gran Canaria", "Canterbury School",
    "Canterbury School (San Lorenzo)", "Claret", "La Salle - Fundación Antúnez", "La Salle Arucas",
    "Liceo Francés Internacional de Gran Canaria", "The British School of Gran Canaria", "Svenska skolan",
    "Oakley College", "Jaime Balmes", "Centro Privado de Educación Infantil, Primaria y Secundaria Sagrada Familia",
    "Centro Privado de Enseñanza Sagrado Corazón de Jesús", "Centro Privado de Enseñanza Santo Domingo Savio",
    "Centro Privado de Educación Secundaria Nuestra Señora del Pilar",
    "Centro Concertado de ESO y Bachillerato Santa Catalina", "La Providencia", "Los Ángeles",
    "San Miguel Arcángel", "Marpe Altavista II", "Garoé", "Doctor Hernández Benítez", "Las Rehoyas",
    "Oasis De Maspalomas", "Cueva del Sol")}


def _colegio(t: Etiquetas) -> bool:
    """Colegio: amenity=school cuyo nombre lleva CEIP, CEO, CPEIPS, CEIPS (también con puntos,
    "C.E.I.P.") o "Colegio", con isced:level de 1 a 3, o que está en SI_COLEGIO. Los IES y CIFP van antes, en
    "universidad", así que no se repiten aquí."""
    if t.get("amenity") != "school":
        return False
    n = normalizar(t.get("name") or t.get("name:es") or "")
    # "c e i p" (de "C.E.I.P.") -> "ceip": se juntan las letras sueltas seguidas
    juntas = re.sub(r"\b(\w)\s(?=\w\b)", r"\1", n)
    # "Centro de Educación Infantil y Primaria" es CEIP escrito entero
    if n in SI_COLEGIO or SIGLAS_COLEGIO & set(juntas.split()) or "colegio" in n or "educacion infantil y primaria" in n:
        return True
    return any(1 <= int(d) <= 3 for d in re.findall(r"\d", t.get("isced:level") or ""))


# "Escenario": nombre genérico; Pueblo Canario: conjunto arquitectónico con un escenario, no un teatro
NO_TEATRO = {"escenario", "pueblo canario"}
SALA_M = 150.0   # una "Sala ..." a esta distancia o menos de un teatro o auditorio es una sala suya


def _teatro(t: Etiquetas) -> bool:
    """Teatro, auditorio o centro cultural con escenario (amenity=theatre o concert_hall), fuera
    anfiteatros y gradas (espectáculos de parques temáticos, el de un colegio) y nombres genéricos
    ("Escenario") y el Pueblo Canario (NO_TEATRO). Las salas de un auditorio se quitan después
    (quitar_salas_de_teatro)."""
    n = normalizar(t.get("name") or t.get("name:es") or "")
    return (t.get("amenity") in ("theatre", "concert_hall") and "anfiteatro" not in n
            and t.get("theatre:type") != "amphi" and t.get("leisure") != "bleachers"
            and n not in NO_TEATRO)


def _plaza(t: Etiquetas) -> bool:
    """Plaza: place=square, zona peatonal (highway=pedestrian + area=yes) o parque o jardín cuyo
    nombre empieza por "Plaza" (la Plaza de España es leisure=garden); las calles peatonales
    "Plaza ..." dibujadas como línea, al leer."""
    n = normalizar(t.get("name") or t.get("name:es") or "")
    if n.startswith(("calle ", "avenida ")):     # una calle peatonal no es una plaza
        return False
    return (t.get("place") == "square" or (t.get("highway") == "pedestrian" and t.get("area") == "yes")
            or (t.get("leisure") in ("park", "garden") and n.startswith(("plaza", "plazoleta"))))


# Lugares de interés elegidos a mano entre los tourism=attraction
LUGARES = {normalizar(n) for n in (
    "Antigua residencia de Sanmao", "Barranco de Las Vacas", "Bufadero de La Garita", "Cactualdea",
    "Camello Safari Duna Oasis", "Castillo de Mata", "Catedral de Santa Ana", "Centro Cultural CICCA",
    "Charco San Lorenzo", "Cuatro Puertas", "Dedo de Dios", "Gabinete Literario",
    "Iglesia de San Francisco de Borja y Seminario Conciliar", "La Fortaleza", "Los Azulejos",
    "Los Charcones De Bañaderos", "Molino de Agua de Fataga", "Ocean Fun Park", "Palacete Rodríguez Quegles",
    "Parque Botánico de Maspalomas", "Playa de los Charcones", "Roque prieto pools", "Vegueta")}


def _lugar(t: Etiquetas) -> bool:
    """Lugar de interés: tourism=attraction con uno de los nombres de LUGARES."""
    return t.get("tourism") == "attraction" and normalizar(t.get("name") or t.get("name:es") or "") in LUGARES


PARQUE_M2_MIN = 5000.0


def _parque(t: Etiquetas) -> bool:
    """Parque de PARQUE_M2_MIN o más (fuera plazas pequeñas y áreas de descanso) cuyo nombre no
    empieza por "Hotel" (el jardín de un hotel no es un parque al que ir). Los que caen dentro
    del área de un hotel se quitan después (quitar_parques_de_hotel)."""
    return (t.get("leisure") == "park" and _m2(t) >= PARQUE_M2_MIN
            and not normalizar(t.get("name") or t.get("name:es") or "").startswith("hotel"))


# Las que se exportan, todas en el buscador y en el mapa (app/src/sitios.js). La primera que
# cumple un sitio es la suya.
CATEGORIAS = [
    Categoria("hospital", "Hospital", _tag("amenity", "hospital")),
    Categoria("mall", "Centro comercial", _centro_comercial),
    Categoria("clinic", "Clínica o centro de salud", _tag("amenity", "clinic")),
    Categoria("pharmacy", "Farmacia", _tag("amenity", "pharmacy")),
    Categoria("hotel", "Hotel", _tag("tourism", "hotel")),
    Categoria("estacion", "Estación de guaguas", _estacion),
    Categoria("puerto", "Puerto", _puerto),
    Categoria("aeropuerto", "Aeropuerto", _aeropuerto),
    Categoria("playa", "Playa", _tag("natural", "beach")),
    Categoria("museo", "Museo", _tag("tourism", "museum")),
    Categoria("mercado", "Mercado", _tag("amenity", "marketplace")),
    Categoria("oficina", "Ayuntamiento u oficina pública", _oficina),
    Categoria("parque", "Parque", _parque),
    Categoria("universidad", "Universidad o instituto", _universidad),
    Categoria("deporte", "Estadio o polideportivo", _deporte),
    Categoria("teatro", "Teatro o auditorio", _teatro),
    Categoria("plaza", "Plaza", _plaza),
    Categoria("zoologico", "Zoo", _tag("tourism", "zoo")),
    Categoria("biblioteca", "Biblioteca", _tag("amenity", "library")),
    Categoria("correos", "Correos", _tag("amenity", "post_office")),
    Categoria("colegio", "Colegio", _colegio),
    Categoria("lugar", "Lugar de interés", _lugar),
]


@dataclass
class Sitio:
    """Sitio encontrado: categoría, punto, nombres y de dónde sale el punto."""

    tipo: str
    lat: float
    lon: float
    nombre: str
    alternativos: list[str] = field(default_factory=list)
    origen: str = "nodo"          # nodo | entrada | dentro | terminal
    osm: str = ""                 # n123 / w123 / r123 (solo para el informe)


def sin_operador_ajeno(nombre: str, t: Etiquetas, propios: set[str]) -> str:
    """El nombre sin "(operador)" si es el del propio sitio y no está en los datos de la app.

    Parámetros:
        nombre: nombre del sitio ("Estación de X (Otra Empresa)").
        t: etiquetas del elemento; el operador es el de `network` u `operator`.
        propios: nombres normalizados de los operadores que sí están (operadores_propios()).
    """
    ajenos = {normalizar(v) for k in ("network", "operator") for v in (t.get(k) or "").split(";")} - propios - {""}
    limpio = re.sub(r"\s*\(([^()]*)\)", lambda m: "" if normalizar(m[1]) in ajenos else m[0], nombre).strip()
    return limpio or nombre


def operadores_propios() -> set[str]:
    """Nombres normalizados (id, completo y corto) de los operadores que hay en los datos de la app."""
    return {normalizar(n) for op in operadores.todos() for n in (op.id, op.nombre, op.corto)}


def nombres(t: Etiquetas, propios: set[str] | None = None) -> tuple[str, list[str]] | None:
    """Nombre principal y alternativos distintos (normalizados) de unas etiquetas, o None sin nombre.

    Parámetros:
        t: etiquetas del elemento.
        propios: ver sin_operador_ajeno() (None = operadores_propios()).
    """
    propios = operadores_propios() if propios is None else propios
    nombre = sin_operador_ajeno((t.get("name") or t.get("name:es") or "").strip(), t, propios)
    if not nombre:
        return None
    vistos, alt = {normalizar(nombre)}, []
    for k in NOMBRES_ALTERNATIVOS:
        for v in (t.get(k) or "").split(";"):   # OSM separa varios valores con ";"
            v = sin_operador_ajeno(v.strip(), t, propios)
            if v and normalizar(v) not in vistos:
                vistos.add(normalizar(v))
                alt.append(v)
    return nombre, alt


def _prioridad_entrada(valor: str) -> int:
    """Orden de preferencia de una entrada (menor es mejor; -1 = no sirve).

    Parámetros:
        valor: etiqueta entrance=*.
    """
    if valor in ENTRADAS_NO:
        return -1
    return {"main": 0, "yes": 1}.get(valor, 2)


def punto_de_area(anillos: list[list[tuple[int, float, float]]], entradas: dict[int, str]) -> tuple[float, float, str]:
    """Punto para llegar a un área: una entrada de su contorno o, si no hay, un punto dentro.

    Parámetros:
        anillos: anillos exteriores, cada uno [(id de nodo, lat, lon), ...].
        entradas: id de nodo -> valor de entrance=* (solo nodos con esa etiqueta).
    Devuelve:
        (lat, lon, "entrada" | "dentro").
    """
    from shapely.geometry import MultiPolygon, Polygon

    poligonos = [Polygon([(lon, lat) for _, lat, lon in a]) for a in anillos if len(a) >= 4]
    forma = poligonos[0] if len(poligonos) == 1 else MultiPolygon(poligonos)
    if not forma.is_valid:
        forma = forma.buffer(0)
    dentro = forma.representative_point()
    candidatas = []
    for a in anillos:
        for nid, lat, lon in a:
            p = _prioridad_entrada(entradas.get(nid, "no"))
            if p >= 0:
                # Entre las del mismo tipo, la más cercana al interior (no una puerta lateral lejana)
                candidatas.append((p, math.hypot(lat - dentro.y, lon - dentro.x), lat, lon))
    if candidatas:
        _, _, lat, lon = min(candidatas)
        return lat, lon, "entrada"
    return dentro.y, dentro.x, "dentro"


def superficie_m2(anillos: list[list[tuple[int, float, float]]]) -> float:
    """Superficie aproximada (m2) de los anillos exteriores de un área (proyección local plana).

    Parámetros:
        anillos: anillos exteriores, cada uno [(id de nodo, lat, lon), ...].
    """
    total = 0.0
    for a in anillos:
        if len(a) < 4:
            continue
        lat0 = a[0][1]
        xy = [(lon * 111320.0 * math.cos(math.radians(lat0)), lat * 110574.0) for _, lat, lon in a]
        # Fórmula del área de Gauss (lazada)
        total += abs(sum(x1 * y2 - x2 * y1 for (x1, y1), (x2, y2) in zip(xy, xy[1:] + xy[:1]))) / 2
    return total


def usar_terminales(sitios: list[Sitio], terminales: list[tuple[float, float, str]]) -> None:
    """Aeropuertos dibujados como área (sin entrada): toman el punto de su terminal más cercana a
    TERMINAL_MAX_M o menos, y su nombre como alternativo (in situ). Un punto dentro del área de
    un aeropuerto puede caer en la pista, lejos de donde se llega.

    Parámetros:
        sitios: todos los encontrados.
        terminales: (lat, lon, nombre) de los aeroway=terminal con nombre.
    """
    for s in sitios:
        if s.tipo != "aeropuerto" or s.origen != "dentro":
            continue
        cerca = [(haversine_m(s.lat, s.lon, la, lo), la, lo, n) for la, lo, n in terminales]
        cerca = [c for c in cerca if c[0] <= TERMINAL_MAX_M]
        if cerca:
            _, s.lat, s.lon, n = min(cerca)
            s.origen = "terminal"
            if normalizar(n) not in {normalizar(x) for x in [s.nombre, *s.alternativos]}:
                s.alternativos.append(n)


def _dentro_de(lat: float, lon: float, anillo: list[tuple[float, float]]) -> bool:
    """True si el punto cae dentro del polígono (rayo hacia el este, regla par-impar).

    Parámetros:
        lat, lon: punto.
        anillo: [(lat, lon)] del contorno (cerrado o no).
    """
    dentro = False
    for (la1, lo1), (la2, lo2) in zip(anillo, anillo[1:] + anillo[:1]):
        if (la1 > lat) != (la2 > lat) and lon < lo1 + (lat - la1) * (lo2 - lo1) / (la2 - la1):
            dentro = not dentro
    return dentro


def quitar_parques_de_hotel(sitios: list[Sitio], hoteles: list[list[tuple[float, float]]]) -> list[Sitio]:
    """Quita los parques cuyo punto cae dentro del área de un hotel (tourism=hotel, con o sin nombre).

    Parámetros:
        sitios: todos los encontrados.
        hoteles: contornos [(lat, lon)] de las áreas de hotel.
    """
    cajas = [(min(p[0] for p in h), max(p[0] for p in h), min(p[1] for p in h), max(p[1] for p in h), h)
             for h in hoteles if len(h) >= 3]

    def de_hotel(s: Sitio) -> bool:
        """True si el sitio cae en alguna de las áreas."""
        return any(s1 <= s.lat <= n1 and o1 <= s.lon <= e1 and _dentro_de(s.lat, s.lon, h) for s1, n1, o1, e1, h in cajas)

    return [s for s in sitios if s.tipo != "parque" or not de_hotel(s)]


def quitar_salas_de_teatro(sitios: list[Sitio]) -> list[Sitio]:
    """Quita los teatros "Sala ..." a SALA_M o menos de otro teatro o auditorio que no es una sala
    (la Sala Sinfónica y la de Cámara del Auditorio Alfredo Kraus): ya se llega por el edificio.

    Parámetros:
        sitios: todos los encontrados.
    """
    es_sala = lambda s: normalizar(s.nombre).startswith("sala ")  # noqa: E731
    edificios = [s for s in sitios if s.tipo == "teatro" and not es_sala(s)]
    return [s for s in sitios if s.tipo != "teatro" or not es_sala(s)
            or not any(haversine_m(s.lat, s.lon, e.lat, e.lon) <= SALA_M for e in edificios)]


def quitar_repetidos_de_otro_tipo(sitios: list[Sitio], tipos: tuple[str, ...] = ("plaza", "lugar")) -> list[Sitio]:
    """Quita las plazas y los lugares de interés que ya están con otra categoría (mismo nombre a
    DUPLICADO_M o menos; p. ej. una plaza dibujada también como parque grande, o una playa que
    también es tourism=attraction).

    Parámetros:
        sitios: ya deduplicados.
        tipos: tipos que ceden ante cualquier otro.
    """
    otros: dict[str, list[Sitio]] = {}
    for s in sitios:
        if s.tipo not in tipos:
            for n in {normalizar(x) for x in [s.nombre, *s.alternativos]}:
                otros.setdefault(n, []).append(s)
    return [s for s in sitios if s.tipo not in tipos
            or not any(haversine_m(s.lat, s.lon, o.lat, o.lon) <= DUPLICADO_M for o in otros.get(normalizar(s.nombre), []))]


def deduplicar(sitios: list[Sitio]) -> list[Sitio]:
    """Quita los repetidos: mismo tipo y nombre (nombre_base) a menos de DUPLICADO_M (área con
    entrada > área > punto). Los lugares de interés con el mismo nombre se juntan en 1 aunque
    estén lejos (Los Azulejos son 5 elementos). El nombre del que se quita, si es distinto,
    pasa a alternativo del que se queda.

    Parámetros:
        sitios: todos los encontrados.
    """
    preferencia = {"terminal": 0, "entrada": 0, "dentro": 1, "nodo": 2}
    elegidos: list[Sitio] = []
    for s in sorted(sitios, key=lambda s: (preferencia[s.origen], s.tipo, s.nombre, s.osm)):
        clave = (s.tipo, nombre_base(s.tipo, s.nombre))
        igual = next((e for e in elegidos if (e.tipo, nombre_base(e.tipo, e.nombre)) == clave
                      and (s.tipo == "lugar" or haversine_m(e.lat, e.lon, s.lat, s.lon) < DUPLICADO_M)), None)
        if igual is not None:
            if normalizar(s.nombre) not in {normalizar(x) for x in [igual.nombre, *igual.alternativos]}:
                igual.alternativos.append(s.nombre)
            continue
        elegidos.append(s)
    return sorted(elegidos, key=lambda s: (s.tipo, normalizar(s.nombre), s.lat, s.lon))


def ocultos_del_fondo(sitios: list[Sitio], fondo: list[dict[str, Any]], radio_m: float = FONDO_OCULTO_M) -> list[int]:
    """Ids de los sitios del fondo que repiten uno propio (ver docstring del módulo).

    Cuentan el nombre principal y los alternativos del sitio propio; el del fondo es su "name".

    Parámetros:
        sitios: sitios propios.
        fondo: puntos de la capa "pois" del fondo (extraer_mapa.puntos_del_mapa).
        radio_m: distancia máxima entre los 2 (salvo los tipos de FONDO_OCULTO_RADIO).
    """
    por_nombre: dict[str, list[Sitio]] = {}
    for s in sitios:
        for n in {normalizar(n) for n in [s.nombre, *s.alternativos]}:
            por_nombre.setdefault(n, []).append(s)
    ids = set()
    for p in fondo:
        if p.get("kind") not in FONDO_OCULTO or not isinstance(p.get("name"), str) or p.get("id") is None:
            continue
        radio = FONDO_OCULTO_RADIO.get(p["kind"], radio_m)
        if any(haversine_m(p["lat"], p["lon"], s.lat, s.lon) <= radio for s in por_nombre.get(normalizar(p["name"]), [])):
            ids.add(p["id"])
    return sorted(ids)


def codificar(sitios: list[Sitio], categorias: list[Categoria], fecha: str, fondo_oculto: list[int] | None = None) -> bytes:
    """JSON comprimido con gzip (sin fecha de compresión: mismo contenido, mismos bytes).

    Parámetros:
        sitios: sitios ya deduplicados.
        categorias: categorías exportadas (su orden da el índice de "tipo").
        fecha: fecha del extracto de OSM.
        fondo_oculto: ids del fondo que no se pintan (ocultos_del_fondo).
    """
    tipos = [c.clave for c in categorias]
    datos = {"formato": FORMATO, "fecha": fecha, "tipos": tipos,
             "sitios": [[tipos.index(s.tipo), round(s.lat * E5), round(s.lon * E5), s.nombre, s.alternativos] for s in sitios],
             "fondo_oculto": fondo_oculto or []}
    texto = json.dumps(datos, ensure_ascii=False, separators=(",", ":"))
    return gzip.compress(texto.encode("utf-8"), 9, mtime=0)


def leer_sitios(pbf: Path, bbox: list[float], categorias: list[Categoria]) -> list[Sitio]:
    """Sitios con nombre de las categorías dentro del recorte (sin deduplicar).

    Parámetros:
        pbf: extracto de OSM.
        bbox: [sur, oeste, norte, este].
        categorias: qué buscar.
    """
    import osmium  # solo hace falta al exportar (los tests de las funciones de arriba no lo necesitan)

    sur, oeste, norte, este = bbox
    dentro = lambda lat, lon: sur <= lat <= norte and oeste <= lon <= este  # noqa: E731

    def categoria(t: Etiquetas) -> Categoria | None:
        """Primera categoría que cumple el elemento."""
        return next((c for c in categorias if c.es(t)), None)

    class Lector(osmium.SimpleHandler):
        """Nodos con categoría, entradas (nodos entrance=*) y áreas con categoría."""

        def __init__(self) -> None:
            super().__init__()
            self.sitios: list[Sitio] = []
            self.entradas: dict[int, str] = {}
            self.areas: list[tuple[Categoria, Etiquetas, str, list]] = []
            self.terminales: list[tuple[float, float, str]] = []
            self.hoteles: list[list[tuple[float, float]]] = []

        def node(self, n: Any) -> None:
            """Sitio dibujado como punto, o entrada de un edificio."""
            if "entrance" in n.tags:
                self.entradas[n.id] = n.tags["entrance"]
            t = dict(n.tags)
            if t.get("aeroway") == "terminal" and t.get("name") and n.location.valid():
                self.terminales.append((n.location.lat, n.location.lon, t["name"]))
            c = categoria(t) if "name" in t or "name:es" in t else None
            if c and n.location.valid() and dentro(n.location.lat, n.location.lon):
                nom = nombres(t)
                if nom:
                    self.sitios.append(Sitio(c.clave, n.location.lat, n.location.lon, nom[0], nom[1], "nodo", f"n{n.id}"))

        def way(self, w: Any) -> None:
            """Calle peatonal "Plaza ..." dibujada como línea (no área): su nodo del medio."""
            t = w.tags
            if (t.get("highway") != "pedestrian" or t.get("area") == "yes" or w.is_closed()
                    or not any(c.clave == "plaza" for c in categorias)):
                return
            nom = nombres(dict(t))
            if not nom or not normalizar(nom[0]).startswith(("plaza", "plazoleta")):
                return
            try:
                medio = w.nodes[len(w.nodes) // 2]
                lat, lon = medio.lat, medio.lon
            except osmium.InvalidLocationError:
                return
            if dentro(lat, lon):
                self.sitios.append(Sitio("plaza", lat, lon, nom[0], nom[1], "nodo", f"w{w.id}"))

        def area(self, a: Any) -> None:
            """Sitio dibujado como área (vía cerrada o multipolígono)."""
            t = dict(a.tags)
            if t.get("tourism") == "hotel":      # para quitar los "parques" que son jardines de hotel
                self.hoteles += [[(nr.location.lat, nr.location.lon) for nr in anillo] for anillo in a.outer_rings()]
            if "name" not in t and "name:es" not in t:
                return
            anillos = [[(nr.ref, nr.location.lat, nr.location.lon) for nr in anillo] for anillo in a.outer_rings()]
            if t.get("aeroway") == "terminal" and t.get("name") and anillos:
                la, lo, _ = punto_de_area(anillos, self.entradas)
                self.terminales.append((la, lo, t["name"]))
            t[AREA] = str(round(superficie_m2(anillos)))  # algunas categorías dependen del tamaño
            c = categoria(t)
            if not c:
                return
            if anillos and any(dentro(lat, lon) for _, lat, lon in anillos[0]):
                self.areas.append((c, t, f"{'w' if a.from_way() else 'r'}{a.orig_id()}", anillos))

    lector = Lector()
    lector.apply_file(str(pbf), locations=True)
    sitios = lector.sitios
    for c, t, osm, anillos in lector.areas:
        nom = nombres(t)
        lat, lon, origen = punto_de_area(anillos, lector.entradas)
        sitios.append(Sitio(c.clave, lat, lon, nom[0], nom[1], origen, osm))
    usar_terminales(sitios, lector.terminales)
    return cambios_a_mano(quitar_salas_de_teatro(quitar_parques_de_hotel(sitios, lector.hoteles)))


def main() -> int:
    """Exporta datos/app/sitios.json.gz y muestra cuántos sitios hay de cada categoría."""
    argparse.ArgumentParser(description=__doc__.splitlines()[0]).parse_args()
    config = cargar_config()
    extracto = ultimo_extracto(ruta_proyecto(config["rutas"].get("osm_crudo", "datos/crudo/osm")))
    if not extracto:
        print("No hay extracto de OSM: ejecuta python -m pipeline.descargar_osm", file=sys.stderr)
        return 1
    pbf = extracto[0]
    fecha = pbf.name[:10]
    cats = CATEGORIAS
    sitios = quitar_repetidos_de_otro_tipo(deduplicar(leer_sitios(pbf, config["osm"]["bbox"], cats)))
    for c in cats:
        de = [s for s in sitios if s.tipo == c.clave]
        kb = len(codificar(de, cats, fecha)) / 1024
        origenes = {o: sum(s.origen == o for s in de) for o in ("nodo", "entrada", "dentro")}
        print(f"{c.nombre}: {len(de)} sitios, {kb:.1f} KB comprimidos, {origenes}; p. ej. {', '.join(s.nombre for s in de[:: max(1, len(de) // 3)][:3])}")
    mapa = ruta_proyecto(config["mapa"]["carpeta"]) / "gran_canaria.pmtiles"
    ocultos = ocultos_del_fondo(sitios, puntos_del_mapa(mapa)) if mapa.exists() else []
    print(f"Sitios del fondo que no se pintan (repiten uno propio a {FONDO_OCULTO_M:.0f} m o menos; aeropuerto a {FONDO_OCULTO_RADIO['aerodrome']:.0f} m): {len(ocultos)}"
          + ("" if mapa.exists() else f" (no hay {mapa})"))
    salida = ruta_proyecto(config["rutas"]["app"]) / "sitios.json.gz"
    salida.parent.mkdir(parents=True, exist_ok=True)   # en un clon recién hecho aún no existe
    salida.write_bytes(codificar(sitios, cats, fecha, ocultos))
    print(f"{len(sitios)} sitios -> {salida} ({salida.stat().st_size / 1024:.1f} KB)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
