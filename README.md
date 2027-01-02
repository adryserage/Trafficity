[Version française](README.fr.md)

# Trafficity

Trafficity is free software for studying road traffic in Quebec. You import an area from the map, simulate a weekday for cars, bicycles and buses, then change the network (street directions, number of lanes, speeds, bike lanes, traffic signals) and compare the result with the current network.

Every assumption of the model is shown in the interface, and you can change it.

See what it does in one page: [adryserage.github.io/Trafficity](https://adryserage.github.io/Trafficity/en/).

Try it in your browser, with nothing to install: [web demo](https://trafficity-quebec.vercel.app/?utm_source=github&utm_campaign=readme) (10 sectors at most, no saving to a file). The full application installs from the [releases page](https://github.com/adryserage/Trafficity/releases).

![Page views of the web demo](https://trafficity-osm.pages.dev/api/stats/visites.svg?lang=en)

![A Plateau-Mont-Royal sector imported and computed: the map colours each street by its load at 8 a.m.](docs/wiki/images/secteur.png)

## Who it is for

- Urban planners and transportation engineers who want a first look at an area before a detailed study.
- Elected officials and municipal staff who want to see the effect of a street closure, a one-way street or a bike lane before discussing it.
- Residents who want to understand what a street project would change in their neighbourhood.
- Students who want to understand how a traffic model produces its results.
- Anyone who wants to fix a traffic problem on their streets: analyze the area, run a study, try scenarios and keep the one that improves things.

Trafficity does not replace a traffic study signed by an engineer. Version 1 covers Quebec only: when OpenStreetMap has no speed limit, the model follows the Quebec Highway Safety Code.

The application itself is in French.

## Try a scenario

Close a street, add a signal at an intersection or put a bike lane on a street. The simulation reruns on its own: the map's "Écart" (difference) view shows where car traffic goes up or down, and the statistics compare trips and travel times for each mode with the current network. One click undoes a change.

![The card of rue Saint-Hubert: volumes at 8 a.m. in each direction, share of capacity, and possible changes](docs/wiki/images/rue.png)

![The "Écart" tab after closing rue Saint-Hubert: panel compared with the current network and car delay hour by hour](docs/wiki/images/ecart.png)

## What it does

- Imports a 1 km by 1 km area from OpenStreetMap: streets, bike paths and lanes, buildings, shops, bus lines, signals, turn lanes and parking.
- Estimates demand from the buildings and from the entry points at the edge of the area, then splits trips between car, bicycle and bus.
- Assigns traffic hour by hour, with signal delays and turning movements.
- Compares the result with the counts published by the City of Montréal and by the Quebec Ministry of Transportation and Sustainable Mobility (GEH statistic).
- Reads an Origin-Destination matrix, GTFS schedules and signal timing plans supplied by the user. The matrix format is described in [`docs/format-od.md`](docs/format-od.md).
- Produces a printable study report with every assumption.

## Run the project

You need Node.js 22 and npm.

```sh
npm install
npm run dev
```

Then open http://localhost:5173.

Every setting is optional. The environment variables of the application and of the OSM proxy, with their defaults, are listed in [`.env.example`](.env.example) and on the [Configuration](https://adryserage.github.io/Trafficity/en/guide/configuration/) page of the guide.

Other commands:

- `npx vitest run src/engine`: engine tests.
- `npx tsc -b`: type checking.
- `npm run build`: production build in `dist/`.

The desktop application (Windows, Linux and macOS) uses Tauri 2 and needs Rust: `npm run tauri dev` to run it, `npm run tauri build` to build the installer. When a version ships installers, they are attached to that version on the [releases page](https://github.com/adryserage/Trafficity/releases). They are not signed.

## How to help

- A bug or a result that looks wrong: [open an issue](https://github.com/adryserage/Trafficity/issues/new/choose) with the "Bug" template.
- An idea: start a discussion in the [Discussions, Ideas category](https://github.com/adryserage/Trafficity/discussions/categories/ideas). Once the maintainers accept it, it becomes an issue, then a PR.
- Local data (counts, signal timing plans, Origin-Destination survey, municipal rules): follow the [Community data](https://adryserage.github.io/Trafficity/en/guide/community-data/) page. Say where the data comes from and under which licence it is published.
- Code, tests or documentation: read [`CONTRIBUTING.md`](CONTRIBUTING.md) first. A contribution requires signing the contributor licence agreement once ([`CLA.md`](CLA.md)).
- A question or a discussion: the [Discussions](https://github.com/adryserage/Trafficity/discussions).
- How to use Trafficity, step by step: the [guide](https://adryserage.github.io/Trafficity/en/guide/), also in the [Wiki](https://github.com/adryserage/Trafficity/wiki).

Participation follows the [code of conduct](CODE_OF_CONDUCT.md). Issues and discussions are welcome in English or French.

## Data and licences

Trafficity relies on open data:

- OpenStreetMap, through Overpass (ODbL).
- City of Montréal, vehicle, cyclist and pedestrian counts at signalized intersections (CC-BY 4.0).
- Quebec Ministry of Transportation and Sustainable Mobility, annual average daily traffic (CC-BY 4.0).
- OpenFreeMap base map.

Neither Montréal nor the Ministry publishes signal timings as open data. Each signal therefore starts from a default plan that the user adjusts.

The data sources, their licences and the third-party components shipped with the application are listed in [`NOTICE`](NOTICE).

## Author

Trafficity is created and maintained by [Adryan Serage](https://adryanserage.ca/en/).

## Licence

Trafficity is released under the [GNU Affero General Public License v3.0 only](LICENSE) (AGPL-3.0-only).

## Visits

![Cumulative page views of the web demo since launch (10 December 2026)](https://trafficity-osm.pages.dev/api/stats/graphique.svg?lang=en)
