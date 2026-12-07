[Version française](fr-Les-donnees)

# Data

Trafficity starts from open data that the application downloads itself, then accepts your files to complete them. Nothing is sent elsewhere: your files stay in the project.

| Data | Source | Licence | Format of your files |
| --- | --- | --- | --- |
| Streets, buildings, signals, bus lines | OpenStreetMap, through Overpass | ODbL | (downloaded) |
| Intersection counts | City of Montreal | CC-BY 4.0 | [Count format](Format-counts) |
| Community counts | `data/communaute/`, shipped with the application | ODbL 1.0 | [Community data](Community-data) |
| Daily traffic (AADT) | Quebec's ministère des Transports et de la Mobilité durable | CC-BY 4.0 | [Count format](Format-counts) |
| Bus schedules | your GTFS file | that of the transit agency | [GTFS format](Format-GTFS) |
| Signal plans | your CSV file | yours | [Signal plan format](Format-signal-plans) |
| Origin-Destination matrix | your JSON file | that of the survey | [format-od.md](https://github.com/adryserage/Trafficity/blob/main/docs/format-od.md) |
| Base map | OpenFreeMap | ODbL (data) | (display only) |

## OpenStreetMap

When a sector is imported, Trafficity downloads for the 1 km square: streets and their attributes (class, direction, lanes, turn lanes, speed, parking), bike lanes and paths, buildings and their uses, shops and facilities (schools, hospitals), bus lines and their stops, traffic signals, stop signs and yield signs, level crossings, traffic calming and off-street parking.

When OpenStreetMap lacks a piece of information, the street class's default value applies and the street card says so ("Origine : Défaut du Code de la sécurité routière", origin: Highway Safety Code default). Fixing OpenStreetMap therefore directly improves the results of every user.

Overpass responses are kept on your computer: a sector already imported reopens without a new download.

## Real counts

The "Comptages réels" (real counts) section of the left panel imports:

- "Ville de Montréal, intersections": vehicle, cyclist and pedestrian counts at signalised intersections, in 15-minute periods. Trafficity keeps the latest campaign of each intersection.
- "Ministère des Transports, DJMA": the annual average daily traffic (AADT, DJMA in French) of each link of the Ministry's network.
- "Communauté, comptages vérifiés" (community, verified counts): counts proposed by the community and verified, shipped with the application ([Community data](Community-data)).
- "Fichier CSV" (CSV file): your own counts, in the format described in [Count format](Format-counts).

Each count is attached to the nearest node or link, within 60 m. The report then compares the model and the counts, site by site and hour by hour, with the GEH statistic. The "Recaler la demande sur les comptages importés" box of the assumptions uses these counts to correct demand ([The model](The-model#calibration-on-counts)).

## Bus schedules (GTFS)

Without a schedule, each OpenStreetMap bus line follows the model's default frequency, and the list in the "Horaires d'autobus (GTFS)" section (bus schedules) says so line by line. A GTFS file (the `.zip` published by the transit agency: STM, RTC, exo, RTL, STL) gives the real number of buses per hour. Agencies do not allow direct download from a browser: download the zip from their official page, then import it. Details in [GTFS format](Format-GTFS).

## Signal plans

Neither Montreal nor the Ministry publishes signal timings as open data. Each signal therefore starts from a default plan, which you adjust on the signal's card or import in bulk from a CSV ([Signal plan format](Format-signal-plans)).

## Origin-Destination matrices

A matrix taken from an Origin-Destination survey replaces the demand estimated from buildings. It is imported from the "Matrice Origine-Destination" section of the active sector, in a JSON file in the `trafficity-od` format of 20 MB at most. The full format, with an example, is in [`docs/format-od.md`](https://github.com/adryserage/Trafficity/blob/main/docs/format-od.md) of the source code. Trafficity downloads no survey: the file is converted to this format before import.
