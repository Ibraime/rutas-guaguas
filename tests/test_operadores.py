"""Operadores adicionales: carpetas de la raíz con operador.toml (pipeline/operadores.py)."""

from __future__ import annotations

import subprocess
import sys

from pipeline import operadores
from pipeline.config import RAIZ_PROYECTO, cargar_config, sumar_config

TOML = 'id = "otro"\nprefijo_id = "OTR"\nnombre = "Otra Empresa"\ncorto = "Otra"\nprefijo = "X"\nmodulo = "operador_otro"\n'


def test_sin_carpetas_solo_esta_el_principal(tmp_path):
    """Sin ningún operador.toml no hay operadores adicionales."""
    (tmp_path / "datos").mkdir()
    assert operadores.adicionales(tmp_path) == ()
    assert operadores.todos()[0].id == "municipales" and operadores.PRINCIPAL.prefijo == ""


def test_carpeta_con_operador(tmp_path):
    """La identidad sale de operador.toml; lo que falta, de los valores por defecto."""
    (tmp_path / "otro").mkdir()
    (tmp_path / "otro" / "operador.toml").write_text(TOML, encoding="utf-8")
    (o,) = operadores.adicionales(tmp_path)
    assert (o.id, o.prefijo_id, o.nombre, o.corto, o.prefijo, o.letra) == ("otro", "OTR", "Otra Empresa", "Otra", "X", "X")
    assert o.color == "" and o.textos == {} and o.carpeta == tmp_path / "otro"


def test_sumar_config_por_secciones():
    """Se suman las secciones y, en una clave repetida, manda la del operador; el resto no cambia."""
    base = {"a": {"x": 1, "y": {"z": 2}}, "b": 3}
    assert sumar_config(base, {"a": {"y": {"w": 4}, "x": 5}, "c": {"d": 6}}) == {"a": {"x": 5, "y": {"z": 2, "w": 4}}, "b": 3, "c": {"d": 6}}


def test_config_de_un_fichero_concreto_va_sin_sumar(tmp_path):
    """cargar_config(ruta) lee solo ese fichero."""
    (tmp_path / "c.toml").write_text("[x]\ny = 1\n", encoding="utf-8")
    assert cargar_config(tmp_path / "c.toml") == {"x": {"y": 1}}


def test_modulos_del_operador_como_los_de_pipeline(tmp_path):
    """Un módulo de <carpeta>/codigo/ se lanza con python -m pipeline.<módulo>; sin operador.toml, no existe."""
    import shutil

    shutil.copytree(RAIZ_PROYECTO / "pipeline", tmp_path / "pipeline", ignore=shutil.ignore_patterns("__pycache__"))
    (tmp_path / "otro" / "codigo").mkdir(parents=True)
    (tmp_path / "otro" / "codigo" / "operador_otro.py").write_text(
        "def pasos_descarga():\n    return [('Otra', ['pipeline.x'])]\n\nif __name__ == '__main__':\n    print('hola')\n", encoding="utf-8")
    orden = [sys.executable, "-m", "pipeline.operador_otro"]
    assert subprocess.run(orden, cwd=tmp_path, capture_output=True).returncode != 0
    (tmp_path / "otro" / "operador.toml").write_text(TOML, encoding="utf-8")
    assert subprocess.run(orden, cwd=tmp_path, capture_output=True, text=True).stdout.strip() == "hola"
    r = subprocess.run([sys.executable, "-c", "from pipeline.operadores import enganches; print([(o.id, f()) for o, f in "
                        "enganches('pasos_descarga')], enganches('informe'))"], cwd=tmp_path, capture_output=True, text=True)
    assert r.stdout.strip() == "[('otro', [('Otra', ['pipeline.x'])])] []", r.stderr
