"""Extrae el fondo de mapa de Gran Canaria (teselas vectoriales) del mapa diario de Protomaps.

- Solo se leen, con peticiones HTTP de rango, los índices y las teselas del recorte
  (~15 MB de ~140 GB). Peticiones seguidas se agrupan, con una pausa entre ellas.
- Todas las peticiones exigen la misma versión del fichero (If-Match con su ETag): así no se
  mezclan 2 mapas si publican uno nuevo a mitad.
- Salida: datos/mapa/gran_canaria.pmtiles (formato PMTiles v3) y mapa.json (fecha, SHA-256).

Datos © colaboradores de OpenStreetMap (ODbL); mapa base de Protomaps. La atribución se
muestra siempre en el mapa y en la pantalla de fuentes.

Uso: python -m pipeline.extraer_mapa
"""

from __future__ import annotations

import bisect
import gzip
import hashlib
import json
import math
import re
import struct
import sys
import time
from pathlib import Path
from typing import Any, Callable

import requests

from pipeline.config import cargar_config, ruta_proyecto

GZIP = 2
Lector = Callable[[int, int], bytes]
Entrada = tuple[int, int, int, int]   # (id de tesela, repeticiones, longitud, desplazamiento)


class ErrorMapa(Exception):
    """El mapa de origen no tiene el formato esperado o ha cambiado durante la descarga."""


# ------------------------------------------------------------------ formato PMTiles v3


def _varint(b: bytes, i: int) -> tuple[int, int]:
    """Lee un entero varint: (valor, posición siguiente).

    Parámetros:
        b: bytes.
        i: posición.
    """
    v = s = 0
    while True:
        c = b[i]
        i += 1
        v |= (c & 0x7F) << s
        s += 7
        if c < 0x80:
            return v, i


def _escribir_varint(n: int, salida: bytearray) -> None:
    """Añade un entero varint.

    Parámetros:
        n: entero >= 0.
        salida: destino.
    """
    while n >= 0x80:
        salida.append(n & 0x7F | 0x80)
        n >>= 7
    salida.append(n)


def leer_directorio(datos: bytes) -> list[Entrada]:
    """Descodifica un directorio PMTiles (comprimido con gzip).

    Parámetros:
        datos: bytes del directorio.
    """
    b = gzip.decompress(datos)
    n, i = _varint(b, 0)
    ids, ultimo = [], 0
    for _ in range(n):
        d, i = _varint(b, i)
        ultimo += d
        ids.append(ultimo)
    repes, largos, desp = [], [], []
    for lista in (repes, largos):
        for _ in range(n):
            v, i = _varint(b, i)
            lista.append(v)
    for k in range(n):
        v, i = _varint(b, i)
        desp.append(desp[-1] + largos[k - 1] if v == 0 and k else v - 1)  # 0 = contigua a la anterior
    return list(zip(ids, repes, largos, desp))


def escribir_directorio(entradas: list[Entrada]) -> bytes:
    """Inversa de leer_directorio.

    Parámetros:
        entradas: ordenadas por id.
    """
    b = bytearray()
    _escribir_varint(len(entradas), b)
    ultimo = 0
    for e in entradas:
        _escribir_varint(e[0] - ultimo, b)
        ultimo = e[0]
    for e in entradas:
        _escribir_varint(e[1], b)
    for e in entradas:
        _escribir_varint(e[2], b)
    for k, e in enumerate(entradas):
        contigua = k > 0 and e[3] == entradas[k - 1][3] + entradas[k - 1][2]
        _escribir_varint(0 if contigua else e[3] + 1, b)
    return gzip.compress(bytes(b), 9, mtime=0)


def id_tesela(z: int, x: int, y: int) -> int:
    """Identificador PMTiles de una tesela (curva de Hilbert por nivel).

    Parámetros:
        z, x, y: tesela.
    """
    d, s = 0, (1 << z) >> 1
    while s > 0:
        rx, ry = int(x & s > 0), int(y & s > 0)
        d += s * s * ((3 * rx) ^ ry)
        x, y = x & (s - 1), y & (s - 1)
        if ry == 0:
            if rx == 1:
                x, y = s - 1 - x, s - 1 - y
            x, y = y, x
        s >>= 1
    return ((1 << 2 * z) - 1) // 3 + d


def teselas_bbox(bbox: list[float], z: int) -> list[tuple[int, int]]:
    """Teselas (x, y) del nivel z que tocan el recorte.

    Parámetros:
        bbox: [sur, oeste, norte, este].
        z: nivel.
    """
    n = 1 << z

    def xy(lat: float, lon: float) -> tuple[int, int]:
        """Tesela que contiene un punto."""
        x = int((lon + 180) / 360 * n)
        y = int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n)
        return min(n - 1, max(0, x)), min(n - 1, max(0, y))

    (x0, y0), (x1, y1) = xy(bbox[2], bbox[1]), xy(bbox[0], bbox[3])
    return [(x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)]


def extraer(leer: Lector, bbox: list[float], zoom_max: int, hueco: int = 32768) -> tuple[bytes, dict[str, Any]]:
    """Extrae las teselas del recorte y devuelve un fichero PMTiles v3 y un resumen.

    Parámetros:
        leer: función (desplazamiento, longitud) -> bytes del mapa de origen.
        bbox: [sur, oeste, norte, este].
        zoom_max: nivel máximo.
        hueco: se unen en una petición los trozos separados por menos de estos bytes.
    """
    cab = leer(0, 127)
    if cab[:7] != b"PMTiles" or cab[7] != 3 or cab[97] != GZIP:
        raise ErrorMapa("El origen no es un PMTiles v3 con índices gzip")
    raiz_o, raiz_n, meta_o, meta_n, hojas_o, _, datos_o = struct.unpack("<7Q", cab[8:64])
    raiz = leer_directorio(leer(raiz_o, raiz_n))
    hojas: dict[int, list[Entrada]] = {}

    def buscar(tid: int) -> tuple[int, int] | None:
        """(desplazamiento, longitud) de una tesela, bajando por las hojas del índice."""
        d = raiz
        for _ in range(4):
            k = bisect.bisect_right(d, tid, key=lambda e: e[0]) - 1
            if k < 0:
                return None
            e = d[k]
            if e[1] > 0:
                return (e[3], e[2]) if tid < e[0] + e[1] else None
            if e[3] not in hojas:
                hojas[e[3]] = leer_directorio(leer(hojas_o + e[3], e[2]))
            d = hojas[e[3]]
        raise ErrorMapa("Índice de teselas demasiado profundo")

    zoom_max = min(zoom_max, cab[101])
    teselas = []
    for z in range(cab[100], zoom_max + 1):
        for x, y in teselas_bbox(bbox, z):
            tid = id_tesela(z, x, y)
            t = buscar(tid)
            if t:
                teselas.append((tid, t))
    teselas.sort()

    # Contenidos únicos, en peticiones agrupadas
    unicos = sorted({t for _, t in teselas})
    contenido: dict[int, bytes] = {}
    i = 0
    while i < len(unicos):
        j, fin = i, unicos[i][0] + unicos[i][1]
        while j + 1 < len(unicos) and unicos[j + 1][0] - fin <= hueco:
            j += 1
            fin = max(fin, unicos[j][0] + unicos[j][1])
        ini = unicos[i][0]
        bloque = leer(datos_o + ini, fin - ini)
        for o, n in unicos[i:j + 1]:
            contenido[o] = bloque[o - ini:o - ini + n]
        i = j + 1

    # Salida: índice de un solo nivel (cabe de sobra en los 16 KB que exige el formato)
    datos, nuevo_o, entradas = bytearray(), {}, []
    for tid, (o, n) in teselas:
        if o not in nuevo_o:
            nuevo_o[o] = len(datos)
            datos += contenido[o]
        ant = entradas[-1] if entradas else None
        if ant and ant[0] + ant[1] == tid and ant[3] == nuevo_o[o]:
            entradas[-1] = (ant[0], ant[1] + 1, ant[2], ant[3])
        else:
            entradas.append((tid, 1, n, nuevo_o[o]))
    raiz_b, meta = escribir_directorio(entradas), leer(meta_o, meta_n)
    if 127 + len(raiz_b) > 16384:
        raise ErrorMapa("El índice no cabe en los primeros 16 KB: reduce el zoom")
    e7 = lambda g: round(g * 1e7)  # noqa: E731
    s, w, n_, e = bbox
    p_meta = 127 + len(raiz_b)
    p_datos = p_meta + len(meta)
    cab_n = (b"PMTiles\x03" + struct.pack("<11Q", 127, len(raiz_b), p_meta, len(meta), p_datos, 0, p_datos, len(datos),
                                          len(teselas), len(entradas), len(unicos))
             + bytes([1, GZIP, cab[98], cab[99], cab[100], zoom_max])
             + struct.pack("<4i", e7(w), e7(s), e7(e), e7(n_)) + bytes([10]) + struct.pack("<2i", e7((w + e) / 2), e7((s + n_) / 2)))
    if len(cab_n) != 127:
        raise ErrorMapa(f"Cabecera de {len(cab_n)} bytes")
    fichero = cab_n + raiz_b + meta + bytes(datos)
    return fichero, {"teselas": len(teselas), "unicas": len(unicos), "zoom_max": zoom_max, "bytes": len(fichero)}


# ------------------------------------------------------------------ descarga


# ------------------------------------------------------------------ sitios del fondo (MVT)


def _campos(b: bytes) -> list[tuple[int, int, Any]]:
    """Campos de un mensaje protobuf: [(número, tipo de cable, valor)].

    Parámetros:
        b: bytes del mensaje.
    """
    i, out = 0, []
    while i < len(b):
        clave, i = _varint(b, i)
        n, t = clave >> 3, clave & 7
        if t == 0:
            v, i = _varint(b, i)
        elif t == 2:
            largo, i = _varint(b, i)
            v, i = b[i:i + largo], i + largo
        elif t == 1:
            v, i = b[i:i + 8], i + 8
        elif t == 5:
            v, i = b[i:i + 4], i + 4
        else:
            raise ErrorMapa(f"Tipo protobuf desconocido: {t}")
        out.append((n, t, v))
    return out


def _empaquetados(b: bytes) -> list[int]:
    """Lista de varints empaquetados.

    Parámetros:
        b: bytes.
    """
    i, out = 0, []
    while i < len(b):
        v, i = _varint(b, i)
        out.append(v)
    return out


def _valor_mvt(b: bytes) -> Any:
    """Valor de una propiedad de MVT (texto, número o booleano).

    Parámetros:
        b: mensaje Value.
    """
    for n, _, v in _campos(b):
        if n == 1:
            return v.decode("utf-8")
        if n == 2:
            return struct.unpack("<f", v)[0]
        if n == 3:
            return struct.unpack("<d", v)[0]
        if n in (4, 5):
            return v
        if n == 6:
            return (v >> 1) ^ -(v & 1)
        if n == 7:
            return bool(v)
    return None


def _zxy(tid: int) -> tuple[int, int, int]:
    """Inversa de id_tesela: (z, x, y).

    Parámetros:
        tid: id de tesela PMTiles.
    """
    z, base = 0, 0
    while tid >= base + (1 << 2 * z):
        base += 1 << 2 * z
        z += 1
    d, x, y, s = tid - base, 0, 0, 1
    while s < (1 << z):
        rx = 1 & (d // 2)
        ry = 1 & (d ^ rx)
        if ry == 0:
            if rx == 1:
                x, y = s - 1 - x, s - 1 - y
            x, y = y, x
        x, y, d, s = x + s * rx, y + s * ry, d // 4, s * 2
    return z, x, y


def puntos_de_tesela(datos: bytes, z: int, x: int, y: int, capa: str) -> list[dict[str, Any]]:
    """Elementos de tipo punto de una capa de una tesela MVT, con sus propiedades.

    Parámetros:
        datos: tesela MVT sin comprimir.
        z, x, y: tesela (para pasar a latitud y longitud).
        capa: nombre de la capa (p. ej. "pois").
    Devuelve:
        dicts con las propiedades más "id", "lat" y "lon".
    """
    out = []
    for n, _, cuerpo in _campos(datos):
        if n != 3:
            continue
        c = _campos(cuerpo)
        if next((v.decode() for k, _, v in c if k == 1), None) != capa:
            continue
        claves = [v.decode() for k, _, v in c if k == 3]
        valores = [_valor_mvt(v) for k, _, v in c if k == 4]
        extension = next((v for k, _, v in c if k == 5), 4096)
        for k, _, fb in c:
            if k != 2:
                continue
            fid, etiquetas, tipo, geom = None, [], None, []
            for fn, _, fv in _campos(fb):
                if fn == 1:
                    fid = fv
                elif fn == 2:
                    etiquetas = _empaquetados(fv)
                elif fn == 3:
                    tipo = fv
                elif fn == 4:
                    geom = _empaquetados(fv)
            if tipo != 1 or len(geom) < 3:   # solo puntos (MoveTo con coordenadas en zigzag)
                continue
            px, py = ((g >> 1) ^ -(g & 1) for g in geom[1:3])
            n2 = 1 << z
            p = {claves[etiquetas[i]]: valores[etiquetas[i + 1]] for i in range(0, len(etiquetas) - 1, 2)}
            p["id"] = fid
            p["lon"] = (x + px / extension) / n2 * 360 - 180
            p["lat"] = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (y + py / extension) / n2))))
            out.append(p)
    return out


def puntos_del_mapa(ruta: Path, capa: str = "pois") -> list[dict[str, Any]]:
    """Todos los puntos de una capa en todos los niveles de un PMTiles local (con repetidos).

    Parámetros:
        ruta: fichero PMTiles v3 (p. ej. datos/mapa/gran_canaria.pmtiles).
        capa: nombre de la capa.
    """
    datos = ruta.read_bytes()
    cab = datos[:127]
    if cab[:7] != b"PMTiles" or cab[7] != 3 or cab[97] != GZIP:
        raise ErrorMapa("El mapa no es un PMTiles v3 con índices gzip")
    raiz_o, raiz_n, _, _, hojas_o, _, datos_o = struct.unpack("<7Q", cab[8:64])
    comprimidas = cab[98] == GZIP
    out = []
    pila = [leer_directorio(datos[raiz_o:raiz_o + raiz_n])]
    while pila:
        for tid, repes, largo, desp in pila.pop():
            if repes == 0:   # hoja del índice
                pila.append(leer_directorio(datos[hojas_o + desp:hojas_o + desp + largo]))
                continue
            t = datos[datos_o + desp:datos_o + desp + largo]
            t = gzip.decompress(t) if comprimidas else t
            for r in range(repes):
                out += puntos_de_tesela(t, *_zxy(tid + r), capa)
    return out


def lector_http(url: str, user_agent: str, timeout_s: float, pausa_s: float) -> Lector:
    """Lector por rangos HTTP que exige siempre la misma versión del fichero.

    Parámetros:
        url: mapa de origen.
        user_agent: identificación del proyecto (sin datos personales).
        timeout_s: tiempo máximo por petición.
        pausa_s: pausa tras cada petición.
    """
    s = requests.Session()
    s.headers["User-Agent"] = user_agent
    etag: list[str] = []

    def leer(desp: int, n: int) -> bytes:
        """Lee n bytes desde desp."""
        cab = {"Range": f"bytes={desp}-{desp + n - 1}"}
        if etag:
            cab["If-Match"] = etag[0]
        with s.get(url, headers=cab, timeout=timeout_s, stream=True, allow_redirects=False) as r:
            if r.status_code == 412:
                raise ErrorMapa("El mapa de origen ha cambiado durante la descarga: vuelve a intentarlo")
            # Un 200 sería el fichero entero (~140 GB): no se lee
            if r.status_code != 206:
                raise ErrorMapa(f"El servidor respondió {r.status_code} a una petición de rango")
            if not etag and r.headers.get("ETag"):
                etag.append(r.headers["ETag"])
            b = r.raw.read(n + 1, decode_content=False)
        if len(b) != n:
            raise ErrorMapa(f"Se esperaban {n} bytes y han llegado {len(b)}")
        time.sleep(pausa_s)
        return b

    return leer


def main() -> int:
    """Extrae el mapa vigente y lo guarda."""
    config = cargar_config()
    cm = config["mapa"]
    ua = config["proyecto"]["user_agent"]
    try:
        r = requests.get(cm["url_lista"], headers={"User-Agent": ua}, timeout=cm["timeout_s"])
        r.raise_for_status()
        clave = max(b["key"] for b in r.json() if re.fullmatch(r"\d{8}\.pmtiles", b["key"]))
        fichero, info = extraer(lector_http(cm["url_base"] + clave, ua, cm["timeout_s"], cm["pausa_s"]),
                                config["osm"]["bbox"], cm["zoom_max"])
    except (ErrorMapa, requests.RequestException) as e:
        print(f"ERROR: {e}")
        return 1
    carpeta = ruta_proyecto(cm["carpeta"])
    carpeta.mkdir(parents=True, exist_ok=True)
    info.update(origen=clave, sha256=hashlib.sha256(fichero).hexdigest(),
                fecha=f"{clave[:4]}-{clave[4:6]}-{clave[6:8]}")
    (carpeta / "gran_canaria.pmtiles").write_bytes(fichero)
    (carpeta / "mapa.json").write_text(json.dumps(info), encoding="utf-8")
    print(f"Mapa de Gran Canaria ({clave}): {info['teselas']} teselas hasta zoom {info['zoom_max']}, "
          f"{info['bytes'] / 1e6:.1f} MB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
