# rutas_guaguas

A trip planner for the city buses of Las Palmas de Gran Canaria (**Guaguas Municipales**). It is an offline-first **PWA**: the whole timetable, the walking network and the base map are downloaded once to the phone and every route is calculated on the device, with no backend. The data pipeline is in **Python**; the app is plain **JavaScript** with no framework and no npm dependencies.

**Live demo:** https://ibraime.github.io/rutas-guaguas/ (best on a phone; the first visit downloads about 20 MB of timetables and map, then it works offline). In the info screen (ⓘ), "Ver demostración" replays a sample trip with live tracking.

> **Unofficial project.** It is not related to Guaguas Municipales or to the Ayuntamiento de Las Palmas de Gran Canaria. It uses scheduled timetables only (no real-time data): check the official timetables at [guaguas.com](https://www.guaguas.com) before you travel.

<p>
  <img src="docs/screenshots/results.jpg" alt="Route results" width="200">
  <img src="docs/screenshots/map.jpg" alt="Route on the map with a transfer" width="200">
  <img src="docs/screenshots/tracking.jpg" alt="Trip tracking demo with the 'get ready' alert" width="200">
  <img src="docs/screenshots/sources.jpg" alt="Data sources screen" width="200">
</p>

The app's interface is in Spanish.

## Features

- **Route planning** with the [RAPTOR](https://www.microsoft.com/en-us/research/publication/round-based-public-transit-routing/) algorithm, run in a Web Worker. It returns several options (earliest arrival, fewest transfers, least walking), handles trips past midnight, holidays and the calendar exceptions of the GTFS feed, and can explain why a given line does not appear.
- **Walking transfers and walking legs on real streets**: a pedestrian graph built from OpenStreetMap, so origins and destinations can be any point on the map, not only bus stops.
- **Offline map**: MapLibre GL with a [Protomaps](https://protomaps.com) `.pmtiles` extract of Gran Canaria, stored in its own cache. No tile server is used.
- **Trip tracking** with the phone's GPS: stops passed and how early or late the bus runs, a "get ready" alert two stops before yours and a "ring the bell" alert one stop before (vibration and sound), and arrival detection even if the GPS signal is lost. A built-in demo replays an invented trip so you can see it without leaving home.
- **Favourites, home stop and backup** (export/import as JSON), light and dark themes, and large system font sizes.
- **Points of interest** from OpenStreetMap (hospitals, shopping centres, schools, etc.) in the search box and on the map.

## How it works

```
GTFS (Ayuntamiento) ──┐
                      ├─ pipeline (Python) ─> datos/app/   compact binary package (~1.4 MB gzipped)
OpenStreetMap (.pbf) ─┘                       datos/mapa/  base map (.pmtiles)
                                                   │
                                     app/ (PWA) ───┘  RAPTOR in a Web Worker, MapLibre GL, Service Worker
```

1. **Download and validate** the official GTFS feed (with the [MobilityData GTFS validator](https://github.com/MobilityData/gtfs-validator)) and an OpenStreetMap extract of the Canary Islands.
2. **Build** the walking transfers between nearby stops and the pedestrian graph from OSM.
3. **Export** everything to typed arrays in a single binary file plus a JSON manifest with its SHA-256. The app reads it straight into `TypedArray`s, with no parsing step.
4. **Check the JavaScript router against the Python one.** `pipeline/raptor_ref/` is a reference implementation of the same router. `pipeline.casos_referencia` stores its answers for synthetic and real cases, and the JS tests must return exactly the same routes.

## Security

- **Strict Content-Security-Policy**: no inline scripts and no external origins. The local server adds `frame-ancestors`, `nosniff`, `Referrer-Policy: no-referrer` and `Permissions-Policy`.
- **No `innerHTML` with data**: stop and place names are inserted as text nodes.
- **Minimal static server** (`pipeline/servir_app.py`): it only listens on `127.0.0.1`, serves an explicit copy of the files the app needs (never the raw data or the test cases) and lists no directories.
- **Nothing leaves the phone**: no analytics and no accounts. The GPS position is used only on the device, and only while a trip is being tracked.

## Tests

| What | Command |
|---|---|
| Python: pipeline and reference router (231 tests) | `python -m pytest` (without the real data: `python -m pytest -m "not datos_reales"`) |
| JavaScript: router, tracking, map drawing, storage… (209 tests, Node 18+, no dependencies) | `node --test app/tests/` |
| End-to-end in headless Chrome through the DevTools protocol (UI, map, trip tracking, offline mode) | `node app/herramientas/probar_todo.mjs` |
| Fast suite / full suite | `python -m pipeline.pruebas [--completa]` |

## Running it

On Windows (PowerShell). It needs Python 3.11+, Node 18+ and Java 17+ (for the GTFS validator).

```powershell
py -3.13 -m venv .venv; .\.venv\Scripts\Activate.ps1; python -m pip install -r requirements.txt
python -m pipeline.validar --descargar-jar   # GTFS validator (checks its SHA-256)
python -m pipeline.fase0                     # download and validate the Guaguas Municipales GTFS
python -m pipeline.descargar_osm             # OSM extract of the Canary Islands (Geofabrik, ~58 MB, checks its MD5)
python -m pipeline.fase2                     # walking transfers, pedestrian graph and validation
python -m pipeline.extraer_mapa              # base map of Gran Canaria (~15 MB)
python -m pipeline.exportar_sitios           # points of interest
python -m pipeline.casos_referencia          # app data package and router reference cases
python -m pipeline.servir_app                # serve the app on http://127.0.0.1:8770
```

To use it on a phone, put an HTTPS proxy in front of the local server (the Service Worker and the GPS need HTTPS), for example `tailscale serve`.

Command-line planner (same router, in Python):

```powershell
python -m pipeline.raptor_ref.cli "Teatro" "isla perdida" --hora 08:00
python -m pipeline.raptor_ref.cli "Teatro" "MUN:770" --explicar 17
```

Origin and destination can be a `stop_id`, a stop name (accents and case are ignored) or `"lat,lon"` coordinates.

## Project structure

| Path | Content |
|---|---|
| [`pipeline/`](pipeline) | Download, validation, OSM networks, walking transfers, export of the app package |
| [`pipeline/raptor_ref/`](pipeline/raptor_ref) | Reference RAPTOR router in Python and its CLI |
| [`app/`](app) | The PWA: `index.html`, `src/` (ES modules), `sw.js` (Service Worker), `lib/` (MapLibre GL, pmtiles, Protomaps basemaps, with their licences) |
| [`app/tests/`](app/tests) | JavaScript tests (`node --test`) |
| [`app/herramientas/`](app/herramientas) | Headless Chrome tests, screenshots, benchmarks, icon generator |
| [`tests/`](tests) | Python tests |
| [`config.toml`](config.toml) | Data URLs, walking speeds, transfer margins, validation thresholds |

The app also runs as an Android app inside a Capacitor WebView (`app/src/nativo.js`: background GPS and notifications). That Android project is not included in this repository.

## Scope

This public version covers **Guaguas Municipales only** (the city of Las Palmas de Gran Canaria). The router supports several operators; the version I use myself also has the island's interurban buses, but their data cannot be redistributed, so it is not published here.

## Data and licences

- **Bus data:** Origen de los datos: Ayuntamiento de Las Palmas de Gran Canaria (open data published through [datos.gob.es](https://datos.gob.es)). The data date is shown in the app's "Fuentes y datos" screen. The data is not included in the repository: the pipeline downloads it.
- **Map, walking network and points of interest:** © OpenStreetMap contributors ([ODbL](https://www.openstreetmap.org/copyright)), via [Geofabrik](https://download.geofabrik.de); base map style by [Protomaps](https://protomaps.com).
- **Bundled libraries:** MapLibre GL (BSD-3-Clause), pmtiles and @protomaps/basemaps (BSD-3-Clause) and the Noto Sans font (OFL). Their licence texts are in [`app/lib/LICENCIAS.txt`](app/lib/LICENCIAS.txt).

The code is under the [MIT licence](LICENSE). The licence does not cover the data above, which keeps its own terms.
