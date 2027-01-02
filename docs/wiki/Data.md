[Version française](fr-Les-donnees)

<!-- Where the streets, counts, bus schedules, signal plans and Origin-Destination matrices of Trafficity come from, and how to import your own files. -->

# Data

Trafficity starts from open data that the application downloads itself, then accepts your files to complete them, in the "Données" (data) tab of the left panel. The expected format opens under each import button for counts, signal plans or a matrix. Nothing is sent elsewhere: your files stay in the project.

| Data | Source | Licence | Format of your files |
| --- | --- | --- | --- |
| Streets, buildings, signals, bus lines | OpenStreetMap, through Overpass | ODbL | (downloaded) |
| Intersection counts | City of Montreal | CC-BY 4.0 | [Count format](Format-counts) |
| Community counts | `data/communaute/`, shipped with the application | ODbL 1.0 | [Community data](Community-data) |
| Daily traffic (AADT) | Quebec's ministère des Transports et de la Mobilité durable | CC-BY 4.0 | [Count format](Format-counts) |
| Bus schedules | your GTFS file, or preloaded from the project's server | that of the transit agency | [GTFS format](Format-GTFS) |
| Signal plans | your CSV file | yours | [Signal plan format](Format-signal-plans) |
| Origin-Destination matrix | your JSON file | that of the survey | [format-od.md](https://github.com/adryserage/Trafficity/blob/main/docs/format-od.md) |
| Base map | OpenFreeMap | ODbL (data) | (display only) |

## OpenStreetMap

When a sector is imported, Trafficity downloads for the 1 km square: streets and their attributes (class, direction, lanes, turn lanes, speed, parking), bike lanes and paths, buildings and their uses, shops and facilities (schools, hospitals), bus lines and their stops, traffic signals, stop signs and yield signs, level crossings, traffic calming and off-street parking.

When OpenStreetMap lacks a piece of information, the street class's default value applies and the street card says so ("Origine : Défaut du Code de la sécurité routière", origin: Highway Safety Code default). Fixing OpenStreetMap therefore directly improves the results of every user. A posted speed (`maxspeed`) outside 5 to 130 km/h counts as missing. A point tagged `traffic_calming=no`, such as a pedestrian crossing, does not slow the street.

Sidewalks, stairs, service lanes and private or closed roads are left out of the network and do not split the streets they touch. A stop sign, yield sign or traffic light goes to the nearest intersection and approach, whatever the order of the OpenStreetMap response. When two intersections are equally near, it goes to the westernmost, then the southernmost. When two approaches are equally near a sign, it goes to a street that brings cars to the intersection, then to the OpenStreetMap way with the smallest identifier.

The desktop app first asks the project's OpenStreetMap server for this data; that server receives only the 1 km square and the kind of data. When it does not answer, the app moves on to the public Overpass servers. The app sends one request at a time, and the import you asked for goes before the neighbouring squares. When the servers are busy, the panel shows "Serveur OpenStreetMap occupé" (OpenStreetMap server busy) with the delay before the next try, and the app tries again on its own after 10, 30, then 60 seconds.

Overpass responses are kept on your computer: a sector already imported reopens without a new download.

## Real counts

The "Comptages réels" (real counts) section of the "Données" tab imports:

- "Ville de Montréal, intersections": vehicle, cyclist and pedestrian counts at signalised intersections, in 15-minute periods. Trafficity keeps the latest campaign of each intersection. A row is ignored when its vehicle class (`Code_Banque`) is unknown, empty or missing, or when its latitude is outside −90 to 90 or its longitude outside −180 to 180. A date not written `YYYY-MM-DD` counts as empty: the count is kept without a year and comes after the dated counts of the same intersection. When a count gives an intersection several names or positions, the intersection takes the first name in character order (blank names aside) and the westernmost position, then the southernmost. An hour where a quarter hour of the same class appears twice gets no value. Spaces around `Id_Intersection`, `Id_Reference` and `Date` are ignored.
- "Ministère des Transports, DJMA": the annual average daily traffic (AADT, DJMA in French) of each link of the Ministry's network.
- "Communauté, comptages vérifiés" (community, verified counts): counts proposed by the community and verified, shipped with the application ([Community data](Community-data)).
- "Fichier CSV" (CSV file): your own counts, in the format described in [Count format](Format-counts).

Each count is attached to the nearest node or link, within 60 m. The report then compares the model and the counts, site by site and hour by hour, with the GEH statistic. The "Recaler la demande sur les comptages importés" box of the assumptions uses these counts to correct demand ([The model](The-model#calibration-on-counts)).

## Bus schedules (GTFS)

Without a schedule, each OpenStreetMap bus line follows the model's default frequency, and the list of lines, to open in the "Horaires d'autobus (GTFS)" section (bus schedules), says so line by line. OpenStreetMap often describes a line with one relation per direction: relations with the same network (`network`, otherwise `operator`) and the same number count once in each direction of a street. A direction written after a space or a hyphen (`107-N`, `100 S`) is not part of the number; a letter glued to it (`12E`) is a direction only when the same network also has the opposite one (`12O`). A relation without a network and an operator, or without a number, counts on its own. A sector imported before this rule needs to be imported again. A GTFS file (the `.zip` published by the transit agency: STM, RTC, exo, RTL, STL) gives the real number of buses per hour. The RTL and the STL allow their file to be downloaded directly from a browser; the STM, the RTC and exo do not. Trafficity does not download it from the agency itself: download the zip from the agency's official page, then import it. Details in [GTFS format](Format-GTFS).

### Preloaded schedules

When preloading is on (`VITE_GTFS_PRELOAD=1`, see [Configuration](Configuration)), importing a sector or a group also asks the project's OpenStreetMap server for the schedules of each square. That server cuts them every day from the files of the STM, the RTC, the RTL, the STL and exo. The request leaves after the bus lines and does not hold up the map. A square that several agencies serve gets the schedules of each.

The "Horaires d'autobus (GTFS)" section then says "Horaires chargés automatiquement" (schedules loaded automatically) and cites each agency: its name, the date of its file, the day described, the lines matched and created, and the notice its licence asks for. The report also cites each agency and the date of its file. When the server does not answer, or answers in an unknown format, the sector keeps the default frequency and a note says so; the sector import still succeeds.

The "Retirer les horaires préchargés" button (remove the preloaded schedules) puts the lines back to the default frequency and removes the lines created from stops. The schedules do not come back on their own, neither when the project is reopened nor when it is recomputed. A GTFS file imported afterwards replaces the preloaded schedules, or brings schedules back after a removal.

## Signal plans

Neither Montreal nor the Ministry publishes signal timings as open data. Each signal therefore starts from a default plan, which you adjust on the signal's card or import in bulk from a CSV ([Signal plan format](Format-signal-plans)).

## Origin-Destination matrices

A matrix taken from an Origin-Destination survey replaces the demand estimated from buildings. It is imported from the "Matrice Origine-Destination" section of the active sector, in a JSON file in the `trafficity-od` format of 20 MB at most. The full format, with an example, is in [`docs/format-od.md`](https://github.com/adryserage/Trafficity/blob/main/docs/format-od.md) of the source code. Trafficity downloads no survey: the file is converted to this format before import.

### Published surveys

| Survey | Publisher | Periods | Zone outlines | In Trafficity |
| --- | --- | --- | --- | --- |
| Montréal 2023 | ARTM | morning peak (6:00 to 8:59), 24-hour day | GeoPackage, 168 sectors | converted by a script |
| Montréal 2018 | ARTM | morning peak, 24-hour day | the 2023 sectors | converted by the same script |
| Québec 2023 | ministère des Transports et de la Mobilité durable | 24 hours, morning peak, daytime off-peak, evening peak | PDF map only | not converted |

The Montréal matrices come in one Excel workbook per survey, on the [ARTM data catalogue](https://donnees.artm.quebec/catalogue/dataset/enquete-metropolitaine-2023-perspectives-mobilite). The catalogue lists them under the "Other (Not Open)" licence, with public access. The Québec matrices are on the Ministry's page for the 2023 survey, but their sectors are published on a PDF map only: without outlines as data, Trafficity cannot place them on the map.

### Converting the Montréal workbook

1. Download `pm23_matrice_2b4.xlsx` (travel matrices) and `limgeo_epm23.gpkg` (geographic boundaries) from the page of the 2023 survey in the ARTM catalogue. For 2018, take `eod18_matrice_2b5b.xlsx` from the page of the 2018 survey, with the same `limgeo_epm23.gpkg`.
2. In the source code folder, build the script: `npx rolldown scripts/convertir-od-artm.ts -f esm -d .bench --platform node`.
3. Run it with the box of your area, in degrees (west, south, east, north): `node .bench/convertir-od-artm.js pm23_matrice_2b4.xlsx limgeo_epm23.gpkg --bbox=-73.582,45.517,-73.569,45.527 --sortie od.json`. Add `--annee 2018` for the 2018 workbook.
4. Import `od.json` in the "Matrice Origine-Destination" section of the sector.

The workbook gives the morning peak and the whole day only. The script spreads the other hours along the model's weekday profile, and the `source` field of the file names that profile. This assumption, the options of the script and what the conversion keeps are described in [`docs/format-od.md`](https://github.com/adryserage/Trafficity/blob/main/docs/format-od.md#converting-the-artm-matrices-montréal-region).

### Why no matrix is preloaded

Trafficity does not download these matrices when it imports a sector: measured against counts, they do not bring the model closer to reality often enough. On 16 Montréal squares of 1 km with at least 3 intersections counted by the City (2026 to 2028 file), the model was run with and without the converted 2023 matrix. The median GEH of cars, per site and per hour, goes down in 8 squares out of 16 without calibration and in 9 with calibration on counts, while the threshold set for preloading was 4 areas out of 5. Over all 545 counted hours, it goes from 11.8 to 11.2 without calibration, and from 5.3 to 5.8 with it.

The survey sectors are large: a 1 km square touches 2 to 6 of them. Between the cells of a square, the matrix gives a few hundred people per day at most; it mainly changes the 4,000 to 11,000 cars per day that enter or leave the square. And only the morning peak comes from the survey: the other hours follow the model's profile.
