@echo off
rem Actualiza los datos de la app del movil: descarga, regenera, compila e instala por USB.
rem Doble clic con el movil conectado por cable. Opciones: --sin-mapa, --sin-instalar.
cd /d "%~dp0"
".venv\Scripts\python.exe" -m pipeline.actualizar_movil %*
echo.
pause
