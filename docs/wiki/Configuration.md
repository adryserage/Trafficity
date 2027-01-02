[Version française](fr-Configuration)

<!-- The environment variables of the Trafficity application and of its OpenStreetMap proxy, with the effect and the default value of each one. -->

# Configuration

Trafficity reads its settings from environment variables. All of them are optional: with none set, the application works as described in [Getting started](Getting-started). The file `.env.example` at the root of the repository lists the application variables with their default values. Copy it to `.env` to change them.

## Application

The application variables start with `VITE_`. Vite reads them when it builds the application (`npm run build`) or starts the development server (`npm run dev`), and copies them as they are into the JavaScript it publishes. Anyone who opens the site can read them: never put a key or a secret in one. A map style that needs a key in its address (`?key=…`) shows that key to every visitor, so use a key limited to your domain. To change a value, build again or restart `npm run dev`.

| Variable | Effect | Default |
| --- | --- | --- |
| `VITE_MAP_STYLE_URL` | Address of the map style. An empty value gives the default. | `https://tiles.openfreemap.org/styles/positron` |
| `VITE_OVERPASS_URLS` | Overpass servers, separated by commas. The application asks the first one and moves to the next only when the previous one fails. An empty list gives the default. With a proxy, the desktop application turns to these servers only when the proxy fails; the web demo uses the proxy alone. | `https://overpass-api.de/api/interpreter,https://maps.mail.ru/osm/tools/overpass/api/interpreter` |
| `VITE_OSM_PROXY_URL` | Address of an OSM proxy (see below), with or without a trailing slash. When it is set, the application asks the proxy for each 1 km square before asking Overpass. | none: the desktop application uses the project's relay, `npm run dev` asks Overpass directly |
| `VITE_OVERPASS_CACHE_DAYS` | Number of days a downloaded Overpass answer is kept on your computer before it is downloaded again. Use a positive number: 0, a negative number or a value that is not a number gives the default. | `30` |
| `VITE_SECTOR_GROUPS` | Turns [sector groups](Sector-groups) off when the value is `0`. Any other value, or none, leaves them on. | on |
| `VITE_GTFS_PRELOAD` | Preloads the bus timetables (GTFS) of each square when a sector or a group is imported, when the value is `1`: the application asks the OSM proxy for them, or the project's relay in the desktop application. Any other value, or none, sends no timetable request. | off |
| `VITE_DEMO` | Builds the web demo when the value is `1`: at most 10 sectors, no saving to a file, and the word "demo" in the header. Any other value, or none, builds the full application. | off |
| `VITE_OPENPANEL_API_URL` | Address of an OpenPanel API, with or without a trailing slash. In the web demo (`VITE_DEMO=1`) and with `VITE_OPENPANEL_CLIENT_ID`, each page load sends one page view to OpenPanel, without cookies. Nothing is sent when the browser asks not to be tracked (Global Privacy Control or Do Not Track), nor from the desktop application. | none, nothing is sent |
| `VITE_OPENPANEL_CLIENT_ID` | Client ID of the OpenPanel project that receives the page views. Both variables are needed. | none, nothing is sent |

## OSM proxy

The OSM proxy (`services/osm-proxy/` in the repository) sits between the web demo and an Overpass server. It answers one kind of request, the streets or the context of one 1 km square, and limits the number of requests per visitor. The desktop application and the project's web demo reach the project's proxy through a relay. You only need your own proxy to host your own web demo.

The proxy reads these variables when it starts. For the numbers read by `RATE_LIMIT_PER_MIN`, `MAX_QUEUE`, `CACHE_HOURS`, `CACHE_MAX_MB` and `UPSTREAM_TIMEOUT_S`, a missing, empty, negative or non-numeric value gives the default, and 0 is accepted. `UPSTREAM_TIMEOUT_S` is rounded up to the next millisecond, and a value above `2147483.647` (about 24 days) gives the default. A `CACHE_HOURS` or `CACHE_MAX_MB` so large that its conversion to milliseconds or bytes is no longer a finite number also gives the default.

| Variable | Effect | Default |
| --- | --- | --- |
| `PORT` | Port the proxy listens on. | `8080` |
| `OVERPASS_URL` | Address of the Overpass server the proxy asks, without a trailing slash. | `http://overpass` |
| `ALLOWED_ORIGINS` | Web origins allowed to read the answers in a browser, separated by commas. Put the address of your web demo here. | none, no origin is allowed |
| `RATE_LIMIT_PER_MIN` | Requests allowed per minute for each visitor address. | `30` |
| `MAX_CONCURRENT` | Overpass queries running at the same time. It must be a whole number of at least 1, otherwise the proxy refuses to start. | `2` |
| `MAX_QUEUE` | Queries allowed to wait for their turn. Past that, the proxy answers 503, also to `/api/status` and `/api/timestamp` when they must ask Overpass. | `20` |
| `CACHE_HOURS` | Hours an answer stays in the proxy's cache. | `6` |
| `CACHE_MAX_MB` | Size of the cache in megabytes. | `256` |
| `UPSTREAM_TIMEOUT_S` | Seconds the proxy waits for Overpass before it gives up. | `95` |
| `RELAIS_SECRET` | Secret shared with a relay placed in front of the proxy. When it is set, the proxy answers 403 to every request that does not carry this secret in `X-Trafficity-Relais`, and the limit per visitor counts the address the relay gives in `X-Trafficity-Client-Ip`. | none, the proxy serves every request, ignores both headers and counts the address of the connection |
| `GTFS_ACTIVE` | Serves the bus timetables of the transit agencies, cut by 1 km square, at `/api/gtfs` when the value is `oui`. The cutting service of the Compose file downloads them once a day only with the same value. | off, `/api/gtfs` answers 404 |
| `GTFS_DIR` | Folder where the proxy reads the cut timetables. | `/data/gtfs` |

The `docker-compose.yml` file of the proxy passes `ALLOWED_ORIGINS`, `RATE_LIMIT_PER_MIN`, `MAX_CONCURRENT`, `CACHE_HOURS`, `CACHE_MAX_MB`, `RELAIS_SECRET` and `GTFS_ACTIVE` to it, with the defaults above, and fixes `OVERPASS_URL` to its own Overpass service. It does not pass `PORT`, `MAX_QUEUE`, `UPSTREAM_TIMEOUT_S` or `GTFS_DIR`: setting them in the environment of the host changes nothing until you add them to the `environment` section of that file.
