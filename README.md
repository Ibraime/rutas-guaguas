# rutas_guaguas

A trip planner for the city buses of Las Palmas de Gran Canaria (**Guaguas Municipales**). It is an offline-first **PWA**, also packaged as an **Android app**: the timetable, the walking network and the base map are stored on the phone and every route is calculated on the device, with no backend. The data pipeline is in **Python**; the app is plain **JavaScript** with no framework and no npm dependencies.

**Live demo:** https://ibraime.github.io/rutas-guaguas/ (best on a phone; the first visit downloads about 20 MB of timetables and map, then it works offline). In the info screen (ⓘ), "Ver demostración" replays an invented trip with live tracking.

> **Unofficial project.** It is not related to Guaguas Municipales or to the Ayuntamiento de Las Palmas de Gran Canaria. All times are **scheduled** times (there is no real-time data): check the official timetables at [guaguas.com](https://www.guaguas.com) before you travel.

<p>
  <img src="docs/screenshots/search.jpg" alt="Search form with origin and destination" width="160">
  <img src="docs/screenshots/results.jpg" alt="Route results: departure times on each card and a plan B with its transfers" width="160">
  <img src="docs/screenshots/map.jpg" alt="Route with a transfer on the map" width="160">
  <img src="docs/screenshots/tracking.jpg" alt="Trip tracking demo with the 'get ready' alert" width="160">
  <img src="docs/screenshots/sources.jpg" alt="Data sources and licences screen" width="160">
</p>

The app's interface and the code comments are in Spanish.

## Features

- **Route planning** with the [RAPTOR](https://www.microsoft.com/en-us/research/publication/round-based-public-transit-routing/) algorithm, run in a Web Worker. Results can be sorted by arrival, transfers or walking. It handles trips past midnight, public holidays and the calendar exceptions of the GTFS feed, and it can explain why a given line does not appear.
- **Departure times on every card**: the previous bus, the suggested one and the next two. Tapping one recalculates the arrival and the transfers for that departure.
- **Plan B**: lines that stop near you but need a transfer are listed too, even when a direct bus is faster, so you know what is left if you miss it.
- **Walking legs on real streets**: a pedestrian graph built from OpenStreetMap, so origins and destinations can be any point on the map, not only bus stops.
- **Offline map**: MapLibre GL with a [Protomaps](https://protomaps.com) `.pmtiles` extract of Gran Canaria, stored in its own cache. No tile server is used.
- **Trip tracking** with the phone's GPS: stops passed, how early or late the bus runs, a "get ready" alert two stops before yours and a "ring the bell" alert one stop before, and arrival detection even if the GPS signal is lost at the end.
- **Android app** (Capacitor): the same web code and data inside the APK, with tracking and alerts that keep working with the screen locked (foreground location service and one notification channel per alert).
- **Favourites and home** (export and import as JSON), light and dark themes, and large system font sizes.
- **Points of interest** from OpenStreetMap (hospitals, shopping centres, schools, etc.) in the search box and on the map.
- **GPS track analysis** (`pipeline.analizar_gps`): matches recorded `.gpx` tracks to a line and a scheduled trip, and writes the real passing time at each stop next to the scheduled one, without coordinates.

## How it works

```
GTFS (Ayuntamiento) ──┐
                      ├─ pipeline (Python) ─> datos/app/   compact binary package (~1.5 MB gzipped)
OpenStreetMap (.pbf) ─┘                       datos/mapa/  base map (.pmtiles, ~15 MB)
                                                   │
                                     app/ (PWA) ───┤  RAPTOR in a Web Worker, MapLibre GL, Service Worker
                             android_app/ (APK) ───┘  the same app in a WebView, plus native GPS and alerts
```

1. **Download and validate** the official GTFS feed (with the [MobilityData GTFS validator](https://github.com/MobilityData/gtfs-validator)) and an OpenStreetMap extract of the Canary Islands.
2. **Build** the walking transfers between nearby stops and the pedestrian graph from OSM.
3. **Export** everything to typed arrays in a single binary file plus a JSON manifest with its SHA-256. The app checks the hash and reads the file straight into `TypedArray`s, with no parsing step.
4. **Check the JavaScript router against the Python one.** `pipeline/raptor_ref/` is a reference implementation of the same router. `pipeline.casos_referencia` stores its answers for synthetic and real queries, and the JS tests must return exactly the same routes.

## Security and privacy

- **Strict Content-Security-Policy**: everything from the app's own origin, no inline scripts or styles, no `eval`. It is in the page itself, so it also applies on static hosting; the local server adds `frame-ancestors`, `nosniff`, `Referrer-Policy: no-referrer` and `Permissions-Policy`.
- **No HTML from data**: stop and place names are inserted as text nodes.
- **Minimal local server** (`pipeline/servir_app.py`): it listens only on `127.0.0.1`, serves an explicit copy of the files the app needs, lists no directories and **rejects unknown `Host` headers**, so a malicious website cannot read it through DNS rebinding.
- **Careful downloads**: HTTPS only, with every redirect checked before following it; size limits, also when unzipping (ZIP bombs), and no paths taken from the archive (zip slip). The OSM extract is checked against its MD5 and the GTFS validator against its SHA-256.
- **Pinned dependencies**: Python packages are installed from a lock file with exact versions and SHA-256 hashes, npm packages (Android only) from `package-lock.json`, and the Gradle distribution by its SHA-256.
- **Nothing leaves the phone**: no analytics and no accounts. Favourites are stored on the device and coordinates never go into the URL. The Android app does not even request the `INTERNET` permission, and its data is excluded from cloud backups.

## Tests

| What | Command |
|---|---|
| Python: pipeline and reference router (394 tests) | `python -m pytest` (without the real data: `python -m pytest -m "not datos_reales"`) |
| JavaScript: router, tracking, map drawing, storage… (312 tests, no dependencies) | `node --test app/tests/` |
| End to end in headless Chrome through the DevTools protocol: UI, map, trip tracking on web and Android, offline mode (383 checks) | `node app/herramientas/probar_todo.mjs` |
| Fast suite / full suite | `python -m pipeline.pruebas [--completa]` |

The tests that need the real timetable are skipped until the pipeline has generated it. One test is marked as an expected failure in both languages: a known limitation of the router with transfer margins, documented in the test itself.

## Running it

Developed and tested on Windows (PowerShell) with Python 3.13, Node 26 and Java 21. Python 3.11+ and Java 17+ (GTFS validator) are required; the Chrome tests need Node 22+ and Google Chrome.

```powershell
py -3.13 -m venv .venv; .\.venv\Scripts\Activate.ps1; python -m pip install --require-hashes --only-binary :all: -r requirements.lock
python -m pipeline.validar --descargar-jar   # GTFS validator (checks its SHA-256)
python -m pipeline.fase0                     # download and validate the Guaguas Municipales GTFS
python -m pipeline.descargar_osm             # OSM extract of the Canary Islands (Geofabrik, ~58 MB)
python -m pipeline.extraer_mapa              # base map of Gran Canaria (Protomaps, ~15 MB)
python -m pipeline.fase2                     # walking transfers, pedestrian graph and validation
python -m pipeline.exportar_sitios           # points of interest
python -m pipeline.casos_referencia          # app data package and router reference cases
python -m pipeline.servir_app                # serve the app on http://127.0.0.1:8770
```

To use it on a phone, put an HTTPS proxy in front of the local server (the Service Worker and the GPS need HTTPS). The server only accepts requests for `127.0.0.1`, `localhost` or a `*.ts.net` name, which is what `tailscale serve` uses.

Command-line planner (same router, in Python):

```powershell
python -m pipeline.raptor_ref.cli "Teatro" "Isla Perdida" --hora 08:00
python -m pipeline.raptor_ref.cli "MUN:996" "MUN:31" --explicar 44
```

Origin and destination can be a `stop_id`, a stop name (accents and case are ignored) or `"lat,lon"` coordinates.

### Android app

It needs Android Studio (its JDK and the Android SDK) and a signing key of your own. Set `jdk` and `firma` in the `[android]` section of [`config.toml`](config.toml); `firma` is a properties file, kept outside the repository, with `storeFile`, `storePassword`, `keyAlias` and `keyPassword`.

```powershell
npm ci --prefix android_app
python -m pipeline.app_android               # build the signed APK and install it with adb, if a phone is connected
```

The battery and autostart instructions inside the app are written for Xiaomi phones (HyperOS).

### Your own GPS tracks

Put `.gpx` files in `movil_gps/` (ignored by git: they are personal data) and run `python -m pipeline.analizar_gps`. The results are CSV files in `datos/logs/`.

## Project structure

| Path | Content |
|---|---|
| [`pipeline/`](pipeline) | Download, validation, OSM networks, walking transfers, export of the app package, local server, GPS track analysis, Android build |
| [`pipeline/raptor_ref/`](pipeline/raptor_ref) | Reference RAPTOR router in Python and its CLI |
| [`app/`](app) | The PWA: `index.html`, `src/` (ES modules), `sw.js` (Service Worker), `lib/` (MapLibre GL, pmtiles, Protomaps basemaps, with their licences) |
| [`app/tests/`](app/tests) | JavaScript tests (`node --test`) |
| [`app/herramientas/`](app/herramientas) | Headless Chrome tests, README screenshots, benchmarks, icon generator |
| [`android_app/`](android_app) | Android project (Capacitor) with its own native plugin for alerts and background tracking |
| [`tests/`](tests) | Python tests, with small invented networks |
| [`datos/`](datos) | Hand-made corrections: holidays, headsigns and missing footpaths. The generated data also goes here, ignored by git |
| [`config.toml`](config.toml) | Data URLs, walking speeds, transfer margins, validation thresholds |

This repository covers **Guaguas Municipales only**. The router and the app accept more operators, each in its own folder (see [`pipeline/operadores.py`](pipeline/operadores.py)); none is included.

## Data and licences

- **Bus data:** Origen de los datos: Ayuntamiento de Las Palmas de Gran Canaria (open data published through [datos.gob.es](https://datos.gob.es)). The data date is shown in the app's "Fuentes y datos" screen. The data is not included in the repository: the pipeline downloads it.
- **Map, walking network and points of interest:** © OpenStreetMap contributors ([ODbL](https://www.openstreetmap.org/copyright)), via [Geofabrik](https://download.geofabrik.de); base map by [Protomaps](https://protomaps.com).
- **Bundled libraries:** MapLibre GL, pmtiles and @protomaps/basemaps (BSD-3-Clause), the Noto Sans font (OFL 1.1) and map icons (MIT). Their licence texts are in [`app/lib/LICENCIAS.txt`](app/lib/LICENCIAS.txt).

The code is under the [MIT licence](LICENSE). The licence does not cover the data above, which keeps its own terms.
