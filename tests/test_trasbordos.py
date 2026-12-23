"""Trasbordos a pie de principio a fin (pipeline/trasbordos_peatonales.py) con un grafo inventado.

El grafo sustituye a grafo_con_paradas() (la lectura de OSM la prueban test_fase3.py y las
demás funciones de osm_red.py) y el extracto es un fichero vacío: solo cuenta su MD5.
"""

from __future__ import annotations

import copy
import csv
import math

import networkx as nx
import pytest
from shapely.geometry import LineString

from pipeline import trasbordos_peatonales as T
from pipeline.config import cargar_config
from pipeline.trazados import decodificar_polilinea, proyector

A_XY, A_LATLON = proyector("EPSG:32628")
X0, Y0 = A_XY(28.10, -15.42)
# Parejas de paradas a 3 km o más unas de otras: (a, b, metros en recta, metros del camino o None)
PAREJAS = [("A1", "A2", 200, 230), ("L1", "L2", 300, 3500), ("R1", "R2", 100, None), ("M1", "M2", 60, 500),
           ("V1", "V2", 50, 900), ("X1", "X2", 50, 901)]


def _grafo(paradas: dict[str, tuple[float, float]]):
    """Lo que devuelve grafo_con_paradas(): un camino por pareja, con una esquina a 20 m de la recta.

    Parámetros:
        paradas: stop_id -> (lat, lon) de las paradas pedidas.
    """
    G = nx.MultiDiGraph()
    for s, ll in paradas.items():
        x, y = A_XY(*ll)
        G.add_node(f"P:{s}", x=x, y=y)
    for a, b, _, metros in PAREJAS:
        if metros is None or a not in paradas or b not in paradas:
            continue
        (xa, ya), (xb, yb) = ((G.nodes[f"P:{s}"]["x"], G.nodes[f"P:{s}"]["y"]) for s in (a, b))
        puntos = [(xa, ya), (xa + 10, ya + 20), (xb, yb)]
        G.add_edge(f"P:{a}", f"P:{b}", length=float(metros), geometry=LineString(puntos))
        G.add_edge(f"P:{b}", f"P:{a}", length=float(metros), geometry=LineString(puntos[::-1]))
    return G, {s: (f"P:{s}", 0.0) for s in paradas}, A_XY, A_LATLON, None


def _escribir_paradas(carpeta, mover: float = 0.0) -> None:
    """Escribe unificado/stops.txt con las parejas de PAREJAS.

    Parámetros:
        carpeta: carpeta gtfs.
        mover: metros al sur que se mueve A2.
    """
    with open(carpeta / "unificado" / "stops.txt", "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(["stop_id", "stop_lat", "stop_lon"])
        for i, (a, b, recta, _) in enumerate(PAREJAS):
            for s, dx in ((a, 0), (b, recta)):
                w.writerow([s, *(f"{c:.7f}" for c in A_LATLON(X0 + 3500 * i + dx, Y0 - (mover if s == "A2" else 0)))])


@pytest.fixture
def entorno(tmp_path, monkeypatch):
    """Carpetas temporales, configuración, y contadores de veces que se carga el grafo y se deciden cruces."""
    for d in ("gtfs/unificado", "crudo/osm", "osm"):
        (tmp_path / d).mkdir(parents=True)
    (tmp_path / "crudo" / "osm" / "2026-12-01.osm.pbf").write_bytes(b"extracto 1")
    (tmp_path / "enlaces.csv").write_text("a,b,metros,nota\nM2,M1,40,pasarela\nM1,NOEXISTE,10,\n", encoding="utf-8")
    config = copy.deepcopy(cargar_config())
    config["rutas"].update(gtfs=str(tmp_path / "gtfs"), crudo=str(tmp_path / "crudo"))
    config["osm"]["carpeta_trabajo"] = str(tmp_path / "osm")
    config["osm"]["peatonal"].update(enlaces=str(tmp_path / "enlaces.csv"), caminos=str(tmp_path / "caminos.csv"),
                                     corte_m=3000, factor_virtual=1.3)
    config["andando"].update(velocidad_kmh=4.5, factor_linea_recta=1.3, radio_acceso_m=800, radio_trasbordo_m=500)
    _escribir_paradas(tmp_path / "gtfs")
    veces = {"grafo": 0, "cruces": []}

    def grafo_con_paradas(config, pbf, paradas, enlaces, antes_de_enganchar=None):
        """Doble de grafo_con_paradas()."""
        veces["grafo"] += 1
        return _grafo(paradas)

    def cruces(pbf, rodeos, paradas, a_xy):
        """Doble de _cruces(): X1-X2 cruza una vía grande; el resto, una calle."""
        veces["cruces"].append(sorted(rodeos))
        return {p: ("excluido", "highway=trunk") if p == ("X1", "X2") else ("virtual", "highway=residential") for p in rodeos}

    monkeypatch.setattr(T, "grafo_con_paradas", grafo_con_paradas)
    monkeypatch.setattr(T, "_cruces", cruces)
    return tmp_path, config, veces


def _filas(carpeta) -> dict[tuple[str, str], dict[str, str]]:
    """(desde, hasta) -> fila de trasbordos_peatonales.csv.

    Parámetros:
        carpeta: carpeta temporal del test.
    """
    with open(carpeta / "gtfs" / "trasbordos_peatonales.csv", encoding="utf-8", newline="") as f:
        return {(r["desde"], r["hasta"]): r for r in csv.DictReader(f)}


def _segundos(metros: float) -> str:
    """Segundos andando a 4,5 km/h, como texto del CSV.

    Parámetros:
        metros: distancia.
    """
    return str(math.ceil(metros / 1.25))


def test_fuente_de_cada_pareja(entorno):
    """Una pareja de cada tipo. Un camino real de más de corte_m no se
    cambia por la recta (sin trasbordo); la recta x factor, solo sin ningún camino."""
    carpeta, config, _ = entorno
    r = T.calcular_trasbordos(config)
    filas = _filas(carpeta)
    assert len(filas) == 2 * len(PAREJAS)
    assert {k[0]: f["fuente"] for k, f in filas.items() if k[0].endswith("1")} == {
        "A1": "osm", "L1": "lejos", "R1": "recta", "M1": "manual", "V1": "virtual", "X1": "osm"}
    assert filas["A1", "A2"]["segundos"] == _segundos(230)
    assert filas["M1", "M2"]["segundos"] == _segundos(40)            # manda el enlace, no los 500 m del grafo
    assert float(filas["V1", "V2"]["metros"]) == pytest.approx(65, abs=0.5)
    assert filas["X1", "X2"]["segundos"] == _segundos(901)           # cruza una vía grande: se queda el rodeo
    assert float(filas["R1", "R2"]["metros"]) == pytest.approx(130, abs=0.5)
    assert filas["L1", "L2"]["metros"] == filas["L1", "L2"]["segundos"] == ""
    assert (r.manuales, r.lejos, r.sin_camino, r.rodeos, r.virtuales) == (1, 1, 1, 2, 1)
    assert len(r.excluidos) == 1 and any("NOEXISTE" in a for a in r.avisos)
    # Lo que lee el router
    seg = T.leer_trasbordos(carpeta / "gtfs" / "trasbordos_peatonales.csv")
    assert seg["L1", "L2"] is None and ("R1", "R2") not in seg and seg["A2", "A1"] == math.ceil(230 / 1.25)


def test_los_2_sentidos_con_el_mismo_tiempo_y_el_camino_al_reves(entorno):
    """La vuelta es la ida invertida, y el camino empieza en su parada y pasa por la esquina."""
    carpeta, config, _ = entorno
    T.calcular_trasbordos(config)
    filas = _filas(carpeta)
    for (a, b), f in filas.items():
        assert filas[b, a]["segundos"] == f["segundos"] and filas[b, a]["fuente"] == f["fuente"]
        assert decodificar_polilinea(filas[b, a]["polilinea"]) == decodificar_polilinea(f["polilinea"])[::-1]
    camino = decodificar_polilinea(filas["A1", "A2"]["polilinea"])
    assert len(camino) == 3
    assert camino[0] == pytest.approx(A_LATLON(X0, Y0), abs=2e-6)
    assert camino[1] == pytest.approx(A_LATLON(X0 + 10, Y0 + 20), abs=2e-6)


def test_la_cache_solo_recalcula_lo_que_cambia(entorno):
    """Sin cambios no se carga el grafo y sale el mismo CSV; al mover una parada, solo su pareja;
    con otro extracto u otros enlaces a mano, todas."""
    carpeta, config, veces = entorno
    assert T.calcular_trasbordos(config).nuevos == len(PAREJAS)
    antes = (carpeta / "gtfs" / "trasbordos_peatonales.csv").read_bytes()
    assert T.calcular_trasbordos(config).nuevos == 0
    assert veces["grafo"] == 1 and veces["cruces"] == [[("V1", "V2"), ("X1", "X2")]]
    assert (carpeta / "gtfs" / "trasbordos_peatonales.csv").read_bytes() == antes
    _escribir_paradas(carpeta / "gtfs", mover=30)
    assert T.calcular_trasbordos(config).nuevos == 1 and veces["grafo"] == 2 and len(veces["cruces"]) == 1
    (carpeta / "enlaces.csv").write_text("a,b,metros,nota\nM2,M1,45,pasarela\n", encoding="utf-8")
    assert T.calcular_trasbordos(config).nuevos == len(PAREJAS)
    assert _filas(carpeta)["M1", "M2"]["segundos"] == _segundos(45)
    (carpeta / "crudo" / "osm" / "2026-12-08.osm.pbf").write_bytes(b"extracto 2")
    assert T.calcular_trasbordos(config).nuevos == len(PAREJAS)


def test_cache_corrupta_se_recalcula(entorno):
    """Un fichero de caché a medias no detiene el cálculo ni cambia el resultado."""
    carpeta, config, _ = entorno
    T.calcular_trasbordos(config)
    antes = (carpeta / "gtfs" / "trasbordos_peatonales.csv").read_bytes()
    cache = carpeta / "osm" / "cache_trasbordos_pie.json"
    cache.write_text(cache.read_text(encoding="utf-8")[:200], encoding="utf-8")
    assert T.calcular_trasbordos(config).nuevos == len(PAREJAS)
    assert (carpeta / "gtfs" / "trasbordos_peatonales.csv").read_bytes() == antes


def test_sin_extracto_no_queda_un_csv_viejo(entorno):
    """Sin extracto de OSM se avisa y se borra el CSV anterior: el router no usa tiempos caducados."""
    carpeta, config, _ = entorno
    T.calcular_trasbordos(config)
    (carpeta / "crudo" / "osm" / "2026-12-01.osm.pbf").unlink()
    r = T.calcular_trasbordos(config)
    assert r.avisos and not (carpeta / "gtfs" / "trasbordos_peatonales.csv").exists()


@pytest.mark.parametrize("texto", ["a,b,metros,nota\nA1,,10,\n", "a,b,metros,nota\nA1,28.1 -15.4 3,10,\n",
                                   "a,b,metros,nota\nA1,Plaza Mayor,10,\n"])
def test_enlace_mal_escrito_se_rechaza(tmp_path, texto):
    """Un extremo vacío, con 3 números o con un nombre en vez de un stop_id da error, con su número."""
    (tmp_path / "e.csv").write_text(texto, encoding="utf-8")
    with pytest.raises(ValueError, match="e.csv, enlace 1"):
        T.leer_enlaces(tmp_path / "e.csv")


@pytest.mark.parametrize("texto", ["puntos,nota\n28.1 -15.4,\n", "puntos,nota\n28.1 -15.4; 28.2,\n", "puntos,nota\n,\n"])
def test_camino_mal_escrito_se_rechaza(tmp_path, texto):
    """Un camino con 1 punto, con un punto a medias o vacío da error, con su número."""
    (tmp_path / "c.csv").write_text(texto, encoding="utf-8")
    with pytest.raises(ValueError, match="c.csv, camino 1"):
        T.leer_caminos(tmp_path / "c.csv")
