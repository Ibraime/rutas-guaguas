"""Red falsa para los tests de descargas: una sesión de `requests` de verdad (con sus
redirecciones) cuyo transporte contesta desde un diccionario, sin salir a la red."""

from __future__ import annotations

import io

import requests
from requests.adapters import BaseAdapter
from urllib3 import HTTPResponse


class CuerpoContado(io.BytesIO):
    """Cuerpo de una respuesta que cuenta los bytes que se leen de él."""

    leidos = 0

    def read(self, n=-1, *_, **__):
        """Lee y cuenta.

        Parámetros:
            n: bytes que se piden (-1 = todos).
        """
        datos = super().read(-1 if n is None else n)
        self.leidos += len(datos)
        return datos


class TransporteFalso(BaseAdapter):
    """Contesta cada URL con lo que diga `respuestas` y apunta las que se piden."""

    def __init__(self, respuestas: dict[str, tuple[int, dict[str, str], bytes]]):
        """Parámetros: URL -> (estado, cabeceras, cuerpo)."""
        super().__init__()
        self.respuestas, self.pedidas, self.cuerpos = respuestas, [], {}

    def send(self, request, **_):
        """Contesta una petición; una URL que no está en el diccionario es un error del test.

        Parámetros:
            request: petición preparada.
        """
        self.pedidas.append(request.url)
        estado, cabeceras, contenido = self.respuestas[request.url]
        self.cuerpos[request.url] = cuerpo = CuerpoContado(contenido)
        r = requests.Response()
        r.status_code, r.url, r.request = estado, request.url, request
        r.headers.update(cabeceras)
        r.raw = HTTPResponse(body=cuerpo, headers=cabeceras, status=estado, preload_content=False)
        return r

    def close(self):
        """No hay nada que cerrar."""


def sesion_falsa(respuestas: dict[str, tuple[int, dict[str, str], bytes]]) -> tuple[requests.Session, TransporteFalso]:
    """Sesión de requests que solo habla con un TransporteFalso, por http y por https.

    Parámetros:
        respuestas: URL -> (estado, cabeceras, cuerpo).
    """
    s, t = requests.Session(), TransporteFalso(respuestas)
    s.trust_env = False   # ni proxies ni .netrc del PC
    s.mount("https://", t)
    s.mount("http://", t)
    return s, t
