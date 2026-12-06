"""Tests de pipeline/exportar_sitios.py (funciones puras, con datos inventados; sin osmium ni red)."""

import gzip
import json

import re
from pathlib import Path

from pipeline.exportar_sitios import (
    AREA, CATEGORIAS, FONDO_OCULTO, Sitio, codificar, deduplicar, nombres, ocultos_del_fondo, punto_de_area,
    quitar_parques_de_hotel, quitar_repetidos_de_otro_tipo, quitar_salas_de_teatro, superficie_m2, usar_terminales,
)
from pipeline.extraer_mapa import _zxy, id_tesela, puntos_de_tesela


def _categoria(t: dict) -> str | None:
    """Clave de la primera categoría exportada que cumple unas etiquetas (como hace el lector).

    Parámetros:
        t: etiquetas.
    """
    return next((c.clave for c in CATEGORIAS if c.es(t)), None)


def _cuadrado(lat: float, lon: float, lado: float = 0.001, primer_id: int = 1) -> list[tuple[int, float, float]]:
    """Anillo cerrado cuadrado [(id, lat, lon), ...] con esquina en (lat, lon).

    Parámetros:
        lat, lon: esquina suroeste.
        lado: lado en grados.
        primer_id: id del primer nodo.
    """
    p = [(lat, lon), (lat, lon + lado), (lat + lado, lon + lado), (lat + lado, lon)]
    anillo = [(primer_id + i, a, b) for i, (a, b) in enumerate(p)]
    return anillo + [anillo[0]]


def test_categorias_centro_comercial_dibujado_como_area_de_comercio():
    # Caso de los 9 centros comerciales que no salían en el fondo: landuse=retail + shop=mall
    assert _categoria({"landuse": "retail", "shop": "mall", "name": "CC Inventado"}) == "mall"
    assert _categoria({"building": "retail", "shop": "mall"}) == "mall"
    assert _categoria({"amenity": "hospital"}) == "hospital"
    assert [c.clave for c in CATEGORIAS][:5] == ["hospital", "mall", "clinic", "pharmacy", "hotel"]
    # Institutos (IES) en "universidad"; los demás colegios, en "colegio"; academias, en ninguna
    assert _categoria({"amenity": "school", "name": "IES Inventado"}) == "universidad"
    assert _categoria({"amenity": "school", "name": "CEIP Inventado"}) == "colegio"
    assert _categoria({"amenity": "school", "name": "Academia Inventada"}) is None
    assert _categoria({"amenity": "college", "name": "Academia Inventada"}) is None
    assert len({c.clave for c in CATEGORIAS}) == len(CATEGORIAS) == 22


def test_centros_comerciales_que_faltaban():
    """Los 7 que faltaban (La Ballena, La Ciel, El Portón, Tafira, Boulevard Faro, Boulevard Oasis,
    Parque Atlántico), con sus etiquetas reales, y los que no deben entrar."""
    cat = _categoria
    assert cat({"shop": "department_store", "building": "retail", "name": "Centro Comercial La Ballena"}) == "mall"
    assert cat({"shop": "department_store", "name": "La Ciel Centro Comercial"}) == "mall"
    assert cat({"building": "retail", "name": 'Centro Comercial "El Portón"'}) == "mall"
    assert cat({"shop": "supermarket", "building": "yes", "name": "Centro Comercial Tafira"}) == "mall"
    assert cat({"landuse": "retail", "name": "C. C. Boulevard Faro"}) == "mall"
    assert cat({"landuse": "retail", "name": "C.C. Inventado"}) == "mall"
    assert cat({"landuse": "retail", "name": "Centro Comercial Boulevard Oasis"}) == "mall"
    assert cat({"landuse": "retail", "name": "Centro Comercial Parque Atlántico"}) == "mall"
    assert cat({"landuse": "retail", "name": "Zona Comercial Grande", AREA: "12000"}) == "mall"
    assert cat({"landuse": "retail", "name": "Zona Comercial Pequeña", AREA: "8000"}) is None
    assert cat({"shop": "supermarket", "name": "Supermercado Inventado"}) is None
    assert cat({"amenity": "taxi", "name": "C.C. Cita"}) is None          # parada de taxis
    assert cat({"shop": "department_store"}) is None                       # sin nombre


def test_plazas_zoos_bibliotecas_correos_y_teatros():
    cat = _categoria
    assert cat({"place": "square", "name": "Plaza Inventada"}) == "plaza"
    assert cat({"highway": "pedestrian", "area": "yes", "name": "Plaza Peatonal"}) == "plaza"
    assert cat({"highway": "pedestrian", "name": "Calle Peatonal"}) is None    # línea: solo "Plaza ..." (al leer)
    assert cat({"leisure": "park", "name": "Plazoleta Inventada", AREA: "300"}) == "plaza"
    assert cat({"leisure": "park", "name": "Plaza Grande", AREA: "8000"}) == "parque"   # parque grande: ya está
    assert cat({"tourism": "zoo", "name": "Zoo Inventado"}) == "zoologico"
    assert cat({"amenity": "library", "name": "Biblioteca Inventada"}) == "biblioteca"
    assert cat({"amenity": "post_office", "name": "Correos"}) == "correos"
    # Teatros: Centro Cultural Guaires (amenity=theatre sin "teatro" en el nombre) sí
    assert cat({"amenity": "theatre", "name": "Centro Cultural Guaires", "building": "yes"}) == "teatro"
    assert cat({"amenity": "theatre", "name": "Pueblo Canario"}) is None
    assert cat({"amenity": "theatre", "name": "Escenario"}) is None
    assert cat({"amenity": "theatre", "name": "Show de rapaces", "theatre:type": "amphi", "leisure": "bleachers"}) is None


def test_quitar_salas_de_teatro_y_plazas_repetidas():
    """Las salas de un auditorio a 150 m o menos se quitan (la de 200 m, no); las plazas que
    ya están con otra categoría (mismo nombre a 150 m o menos), también."""
    kraus = Sitio("teatro", 28.0, -15.5, "Auditorio Inventado")
    sala = Sitio("teatro", 28.0009, -15.5, "Sala Sinfónica")          # 100 m
    lejos = Sitio("teatro", 28.0018, -15.5, "Sala Insular de Teatro")  # 200 m
    otro = Sitio("museo", 28.0009, -15.5, "Sala de Arte")
    assert quitar_salas_de_teatro([kraus, sala, lejos, otro]) == [kraus, lejos, otro]
    mercado = Sitio("mercado", 28.0, -15.5, "Mercado de San Mateo")
    plaza_rep = Sitio("plaza", 28.0005, -15.5, "Mercado de San Mateo")
    plaza = Sitio("plaza", 28.0005, -15.5, "Plaza Inventada")
    assert quitar_repetidos_de_otro_tipo([mercado, plaza_rep, plaza]) == [mercado, plaza]
    playa = Sitio("playa", 28.0, -15.6, "Playa Inventada")
    lugar_rep = Sitio("lugar", 28.0005, -15.6, "Playa Inventada")
    assert quitar_repetidos_de_otro_tipo([playa, lugar_rep]) == [playa]


def test_centros_comerciales_department_store_solo_con_nombre_de_centro():
    """shop=department_store: solo con "Centro Comercial"/"C.C." delante, "Mall" o "Shopping" en
    el nombre, o El Corte Inglés (nombre o brand); las tiendas grandes, fuera."""
    cat = _categoria
    ds = {"shop": "department_store"}
    assert cat({**ds, "name": "C.C. Inventado"}) == "mall"
    assert cat({**ds, "name": "Inventado Mall"}) == "mall"
    assert cat({**ds, "name": "Inventado Shopping Center"}) == "mall"
    assert cat({**ds, "name": "El Corte Inglés"}) == "mall"
    assert cat({**ds, "name": "Siete Palmas", "brand": "El Corte Inglés"}) == "mall"
    for nombre in ("Tatoo Shop", "equivalenza", "stock encuentro", "Casa Margot", "M&S Outlet", "MAKRO",
                   "Decasa", "11", "Smallville"):
        assert cat({**ds, "name": nombre}) is None, nombre
    assert cat({"shop": "mall", "name": "MAKRO", "building": "supermarket"}) is None
    assert cat({"shop": "mall", "building": "retail", "name": "Monopol"}) == "mall"


def test_deduplicar_centro_comercial_con_y_sin_prefijo_y_lugares_lejanos():
    a = Sitio("mall", 28.0, -15.5, "El Tablero", origen="dentro")
    b = Sitio("mall", 28.0002, -15.5, "Centro Comercial El Tablero", origen="dentro")
    assert [(s.nombre, s.alternativos) for s in deduplicar([a, b])] == [("Centro Comercial El Tablero", ["El Tablero"])]
    # Lugares con el mismo nombre: 1 aunque estén a kilómetros
    l1 = Sitio("lugar", 28.0, -15.5, "Los Azulejos", origen="dentro")
    l2 = Sitio("lugar", 28.02, -15.5, "Los Azulejos", origen="nodo")
    assert len(deduplicar([l1, l2])) == 1
    # Dos tiendas de El Corte Inglés lejos: siguen siendo 2
    assert len(deduplicar([Sitio("mall", 28.0, -15.5, "El Corte Inglés"), Sitio("mall", 28.04, -15.5, "El Corte Inglés")])) == 2


def test_colegios_plazas_y_lugares_de_interes():
    cat = _categoria
    sc = {"amenity": "school"}
    assert cat({**sc, "name": "CEIP Inventado"}) == "colegio"
    assert cat({**sc, "name": "C.E.I.P. Inventado"}) == "colegio"
    assert cat({**sc, "name": "CEO Inventado"}) == "colegio"
    assert cat({**sc, "name": "CPEIPS Inventado"}) == "colegio"
    assert cat({**sc, "name": "Colegio Inventado"}) == "colegio"
    assert cat({**sc, "name": "Centro de Educación Infantil y Primaria Inventado"}) == "colegio"
    assert cat({**sc, "name": "Escuela Inventada", "isced:level": "0;1"}) == "colegio"
    assert cat({**sc, "name": "Escuela Inventada", "isced:level": "4"}) is None
    assert cat({**sc, "name": "Escuela de Surf Inventada"}) is None
    assert cat({**sc, "name": "Ceodo Inventado"}) is None
    # Lista explícita (SI_COLEGIO): C.P., C.E.P. y privados; CPEI Garabato y las escuelas infantiles, no
    assert cat({**sc, "name": "C.P. Islas Baleares"}) == "colegio"
    assert cat({**sc, "name": "Svenska skolan"}) == "colegio"
    assert cat({**sc, "name": "CPEI Garabato"}) is None
    assert cat({**sc, "name": "Escuela Infantil Oso Baloo"}) is None
    # Plazas: miradores y alamedas sí; "Calle ..." y "Avenida ..." no
    assert cat({"place": "square", "name": "Mirador Inventado"}) == "plaza"
    assert cat({"place": "square", "name": "Alameda Inventada"}) == "plaza"
    assert cat({"place": "square", "name": "Calle Inventada"}) is None
    assert cat({"highway": "pedestrian", "area": "yes", "name": "Avenida Inventada"}) is None
    # Lugares de interés: tourism=attraction y en la lista
    assert cat({"tourism": "attraction", "name": "Cuatro Puertas"}) == "lugar"
    assert cat({"tourism": "attraction", "name": "Vegueta"}) == "lugar"
    assert cat({"tourism": "attraction", "name": "Sala Gabriel Rodó"}) is None
    assert cat({"amenity": "restaurant", "name": "Dedo de Dios"}) is None


def test_categorias_nuevas_del_buscador():
    cat = lambda t: _categoria(t)  # noqa: E731
    # Estaciones: por el nombre o por el tamaño; fuera paradas de cabecera y cocheras pequeñas
    assert cat({"amenity": "bus_station", "name": "Estación de Prueba"}) == "estacion"
    assert cat({"amenity": "bus_station", "name": "Intercambiador Inventado"}) == "estacion"
    assert cat({"amenity": "bus_station", "name": "Puerto Inventado", AREA: "1500"}) == "estacion"
    assert cat({"amenity": "bus_station", "name": "Castillo Inventado", AREA: "475"}) is None
    assert cat({"amenity": "bus_station", "name": "Guaguas Inventadas"}) is None
    # Puertos (los deportivos, solo grandes) y aeropuertos civiles
    assert cat({"amenity": "ferry_terminal", "name": "Muelle Inventado"}) == "puerto"
    assert cat({"leisure": "marina", "name": "Marina grande", AREA: "20000"}) == "puerto"
    assert cat({"leisure": "marina", "name": "Pantalán"}) is None
    assert cat({"aeroway": "aerodrome", "name": "Aeropuerto Inventado"}) == "aeropuerto"
    assert cat({"aeroway": "aerodrome", "name": "Base", "landuse": "military"}) is None
    assert cat({"natural": "beach"}) == "playa"
    assert cat({"tourism": "museum"}) == "museo"
    assert cat({"amenity": "marketplace"}) == "mercado"
    assert cat({"amenity": "townhall"}) == "oficina"
    assert cat({"office": "government"}) == "oficina"
    # Parques (5000 m² o más), estadios y teatros, con el filtro estricto
    assert cat({"leisure": "park", AREA: "6000"}) == "parque" and cat({"leisure": "park", AREA: "900"}) is None
    assert cat({"leisure": "park", "name": "Hotel Inventado", AREA: "6000"}) is None   # jardín de hotel
    assert cat({"leisure": "park", "name": "Parque del Hotelero", AREA: "6000"}) == "parque"
    assert cat({"leisure": "stadium", "name": "Estadio Inventado"}) == "deporte"
    assert cat({"leisure": "sports_centre", "name": "Pabellón Inventado"}) == "deporte"
    assert cat({"leisure": "sports_centre", "name": "Club de Pádel Inventado"}) is None
    assert cat({"amenity": "theatre", "name": "Teatro Inventado"}) == "teatro"
    assert cat({"amenity": "theatre", "name": "Anfiteatro Inventado"}) is None


def test_superficie_y_terminal_del_aeropuerto():
    # Cuadrado de 0,001 grados: unos 111 m x 98 m
    assert 10_500 < superficie_m2([_cuadrado(28.0, -15.5)]) < 11_200
    assert superficie_m2([[(1, 28.0, -15.5), (2, 28.0, -15.5)]]) == 0
    aero = Sitio("aeropuerto", 28.0, -15.5, "Aeropuerto Inventado", origen="dentro")
    lejos = Sitio("aeropuerto", 28.5, -15.5, "Aeródromo Lejano", origen="dentro")
    hotel = Sitio("hotel", 28.0, -15.5, "Hotel", origen="dentro")
    usar_terminales([aero, lejos, hotel], [(28.01, -15.5, "Terminal Inventada"), (28.02, -15.5, "Otra")])
    assert (aero.lat, aero.lon, aero.origen, aero.alternativos) == (28.01, -15.5, "terminal", ["Terminal Inventada"])
    assert (lejos.lat, lejos.origen) == (28.5, "dentro")   # a más de 3 km: no se toca
    assert hotel.origen == "dentro"                         # solo aeropuertos


def test_nombres_principal_y_alternativos_sin_repetir():
    assert nombres({}) is None
    assert nombres({"name": "  "}) is None
    assert nombres({"name:es": "Sitio"}) == ("Sitio", [])
    t = {"name": "Centro Comercial Prueba", "alt_name": "CC Prueba;Prueba", "official_name": "centro comercial prueba",
         "short_name": "Prueba", "name:es": "Centro Comercial Prueba"}
    # Repetidos (sin distinguir mayúsculas ni tildes) fuera; varios valores separados por ";"
    assert nombres(t) == ("Centro Comercial Prueba", ["CC Prueba", "Prueba"])


def test_punto_de_area_prefiere_la_entrada_principal():
    anillo = _cuadrado(28.0, -15.5)
    # Sin entradas: un punto dentro del área
    lat, lon, origen = punto_de_area([anillo], {})
    assert origen == "dentro"
    assert 28.0 < lat < 28.001 and -15.5 < lon < -15.499
    # Entradas que no sirven (servicio, emergencias): sigue siendo dentro
    assert punto_de_area([anillo], {1: "service", 2: "emergency"})[2] == "dentro"
    # Con una entrada cualquiera y una principal: la principal
    assert punto_de_area([anillo], {2: "yes", 3: "main"}) == (28.001, -15.499, "entrada")
    assert punto_de_area([anillo], {2: "yes"}) == (28.0, -15.499, "entrada")


def test_punto_de_area_multipoligono_y_anillo_mal_cerrado():
    a, b = _cuadrado(28.0, -15.5), _cuadrado(28.01, -15.5, primer_id=10)
    lat, lon, origen = punto_de_area([a, b], {})
    assert origen == "dentro"
    assert (28.0 < lat < 28.001) or (28.01 < lat < 28.011)
    # Contorno que se cruza (pajarita): no es válido, pero da un punto igualmente
    pajarita = [(1, 28.0, -15.5), (2, 28.001, -15.499), (3, 28.0, -15.499), (4, 28.001, -15.5), (1, 28.0, -15.5)]
    assert punto_de_area([pajarita], {})[2] == "dentro"


def test_deduplicar_area_con_entrada_gana_y_lejos_no_se_juntan():
    nodo = Sitio("mall", 28.0, -15.5, "CC Prueba", origen="nodo", osm="n1")
    area = Sitio("mall", 28.0003, -15.5, "CC PRUEBA", origen="dentro", osm="w2")
    entrada = Sitio("mall", 28.0005, -15.5, "cc prueba", origen="entrada", osm="w3")
    lejos = Sitio("mall", 28.1, -15.5, "CC Prueba", origen="nodo", osm="n4")      # 11 km: otro sitio
    otro_tipo = Sitio("hotel", 28.0, -15.5, "CC Prueba", origen="nodo", osm="n5")  # mismo nombre, otro tipo
    r = deduplicar([nodo, area, entrada, lejos, otro_tipo])
    assert sorted(s.osm for s in r) == ["n4", "n5", "w3"]


def test_codificar_formato_y_bytes_estables():
    sitios = [Sitio("pharmacy", 28.123456, -15.654321, "Farmacia Ñ", ["Botica"]), Sitio("hospital", 28.0, -15.0, "Hospital X")]
    b = codificar(sitios, CATEGORIAS, "2026-12-01")
    assert b == codificar(sitios, CATEGORIAS, "2026-12-01")  # sin fecha de compresión
    d = json.loads(gzip.decompress(b).decode("utf-8"))
    assert d["formato"] == 1 and d["fecha"] == "2026-12-01"
    assert d["tipos"][d["sitios"][0][0]] == "pharmacy"
    assert d["sitios"][0] == [3, 2812346, -1565432, "Farmacia Ñ", ["Botica"]]
    assert d["sitios"][1] == [0, 2800000, -1500000, "Hospital X", []]
    assert d["fondo_oculto"] == []
    assert json.loads(gzip.decompress(codificar(sitios, CATEGORIAS, "x", [5, 9])))["fondo_oculto"] == [5, 9]


def test_ocultos_del_fondo_mismo_nombre_y_cerca():
    """Se oculta del fondo solo lo que repite un sitio propio: mismo nombre (sin tildes ni
    mayúsculas, también un alternativo) y a 200 m o menos (el aeropuerto, a 2 km o menos); y solo
    de los tipos de FONDO_OCULTO."""
    propios = [Sitio("parque", 28.0, -15.5, "Parque Doramas", ["Parque de Doramas"]),
               Sitio("aeropuerto", 27.93, -15.39, "Aeropuerto de Gran Canaria")]
    fondo = [
        {"id": 1, "kind": "park", "name": "PARQUE DORAMAS", "lat": 28.0010, "lon": -15.5},     # 111 m
        {"id": 2, "kind": "park", "name": "parque de Dorámas", "lat": 28.0, "lon": -15.5},     # alternativo
        {"id": 3, "kind": "park", "name": "Parque Doramas", "lat": 28.0020, "lon": -15.5},     # 222 m
        {"id": 4, "kind": "restaurant", "name": "Parque Doramas", "lat": 28.0, "lon": -15.5},  # otro tipo
        {"id": 5, "kind": "aerodrome", "name": "Aeropuerto de Gran Canaria", "lat": 27.9382, "lon": -15.39},  # 912 m
        {"id": 6, "kind": "park", "name": "Parque Otro", "lat": 28.0, "lon": -15.5},
        {"id": None, "kind": "park", "name": "Parque Doramas", "lat": 28.0, "lon": -15.5},
        {"id": 8, "kind": "park", "lat": 28.0, "lon": -15.5},
        {"id": 9, "kind": "aerodrome", "name": "Aeropuerto de Gran Canaria", "lat": 27.95, "lon": -15.39},  # 2224 m
        {"id": 10, "kind": "park", "name": "Aeropuerto de Gran Canaria", "lat": 27.9382, "lon": -15.39},  # 912 m, park
    ]
    assert ocultos_del_fondo(propios, fondo) == [1, 2, 5]
    assert ocultos_del_fondo(propios, fondo, radio_m=1000) == [1, 2, 3, 5, 10]


def test_fondo_oculto_igual_en_python_y_js():
    js = Path(__file__).resolve().parents[1].joinpath("app", "src", "sitios.js").read_text(encoding="utf-8")
    lista = re.search(r"export const FONDO_OCULTO = \[(.*?)\];", js, re.S).group(1)
    assert tuple(re.findall(r'"(\w+)"', lista)) == FONDO_OCULTO


def _pb_varint(n: int) -> bytes:
    """Varint de protobuf (para montar una tesela de prueba)."""
    out = bytearray()
    while n >= 0x80:
        out.append(n & 0x7F | 0x80)
        n >>= 7
    out.append(n)
    return bytes(out)


def _pb(campo: int, valor) -> bytes:
    """Campo de protobuf: entero (varint) o bytes (con longitud)."""
    if isinstance(valor, int):
        return _pb_varint(campo << 3) + _pb_varint(valor)
    return _pb_varint(campo << 3 | 2) + _pb_varint(len(valor)) + valor


def test_puntos_de_una_tesela_mvt():
    """Un punto en el centro de la tesela 0/0/0 con 2 propiedades: lat 0, lon 0, su id y sus etiquetas."""
    zz = lambda v: (v << 1) ^ (v >> 31)  # noqa: E731  zigzag
    geom = _pb_varint(9) + _pb_varint(zz(2048)) + _pb_varint(zz(2048))  # MoveTo(1) a (2048, 2048)
    elemento = _pb(1, 7) + _pb(2, _pb_varint(0) + _pb_varint(0) + _pb_varint(1) + _pb_varint(1)) + _pb(3, 1) + _pb(4, geom)
    linea = _pb(1, 7) + _pb(3, 2) + _pb(4, b"")  # una línea: se ignora
    capa = (_pb(15, 2) + _pb(1, b"pois") + _pb(2, elemento) + _pb(2, linea) + _pb(3, b"kind") + _pb(3, b"name")
            + _pb(4, _pb(1, b"park")) + _pb(4, _pb(1, "Parque Ñ".encode())) + _pb(5, 4096))
    otra = _pb(1, b"roads") + _pb(2, elemento) + _pb(3, b"kind") + _pb(3, b"name") + _pb(4, _pb(1, b"x")) + _pb(4, _pb(1, b"y"))
    [p] = puntos_de_tesela(_pb(3, otra) + _pb(3, capa), 0, 0, 0, "pois")
    assert p["id"] == 7 and p["kind"] == "park" and p["name"] == "Parque Ñ"
    assert abs(p["lat"]) < 1e-9 and abs(p["lon"]) < 1e-9
    for z, x, y in [(0, 0, 0), (1, 1, 0), (5, 17, 9), (15, 3741, 14123)]:
        assert _zxy(id_tesela(z, x, y)) == (z, x, y)


def test_quitar_parques_dentro_de_un_hotel():
    """Un parque cuyo punto cae en el área de un hotel (aunque el hotel no tenga nombre) se quita;
    el de fuera y los sitios de otro tipo dentro del hotel, no."""
    hotel = [(lat, lon) for _, lat, lon in _cuadrado(28.0, -15.5)]
    dentro = Sitio("parque", 28.0005, -15.4995, "Jardín Inventado")
    fuera = Sitio("parque", 28.0015, -15.4995, "Parque Inventado")
    piscina = Sitio("deporte", 28.0005, -15.4995, "Piscina Inventada")
    assert quitar_parques_de_hotel([dentro, fuera, piscina], [hotel]) == [fuera, piscina]
    assert quitar_parques_de_hotel([dentro], []) == [dentro]
