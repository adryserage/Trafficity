[Version française](fr-Format-comptages)

<!-- The columns and rules of the CSV file that imports your traffic counts into Trafficity, with an example: location, hour, number of vehicles, mode. -->

# Count format

The "Fichier CSV" (CSV file) button of the "Comptages réels" (real counts) section reads your counts: one row per location, hour and mode.

## Example

```csv
lat,lon,heure,vehicules,nom,type,mode,date
45.5231,-73.5812,7,412,Rachel et Saint-Hubert,noeud,auto,2025-05-14
45.5231,-73.5812,7,38,Rachel et Saint-Hubert,noeud,velo,2025-05-14
45.5231,-73.5812,8,455,Rachel et Saint-Hubert,noeud,auto,2025-05-14
45.5244,-73.5790,8,210,Saint-Hubert au nord de Rachel,segment,auto,2025-05-14
```

## Columns

Column names are case-insensitive. The separator is a comma or a semicolon. With the semicolon, a decimal comma is accepted (`45,5231`). The file can be in UTF-8 or in Windows-1252, the encoding of a CSV saved by Excel in French.

| Column | Required | Content | Other accepted names |
| --- | --- | --- | --- |
| `lat` | yes | latitude in WGS84 | `latitude` |
| `lon` | yes | longitude in WGS84 | `lng`, `long`, `longitude` |
| `heure` | yes | hour of the count, from 0 to 23 | `hour`, `h` |
| `vehicules` | yes | number of vehicles during the hour | `véhicules`, `count`, `volume`, `debit`, `débit`, `comptage` |
| `nom` | no | location name, shown in the interface | `name`, `site` |
| `type` | no | `noeud` (intersection) or `segment` (link); `segment` by default | `cible`, `target` |
| `mode` | no | `auto` (car), `velo` (bicycle), `bus` or `camion` (truck); `auto` by default | |
| `date` | no | date of the count, `AAAA` (year) or `AAAA-MM-JJ` (year-month-day) | `annee`, `année`, `year` |

## Rules

- Rows with the same location (same coordinates to 5 decimal places), the same hour and the same mode are added together.
- A date that cannot be read is ignored; the row keeps its vehicles. When a location has several dates, the oldest one counts. If a row of that year gives the year only, the location keeps the year alone.
- A row whose latitude, longitude, hour or count cannot be read is ignored.
- A row with a latitude outside -90 to 90 or a longitude outside -180 to 180 is ignored. The limits themselves are accepted.
- A row with a vehicle count that is negative or above 9007199254740991 is ignored.
- If a required column is missing, the file is refused with the list of expected columns.
- A file without any readable row is refused. The counts already loaded stay.
- Each location is attached to the nearest node or link, within 60 m. A location farther away is not compared. On a divided road, drawn as two one-way streets of the same name running opposite ways, the model adds both carriageways. On any other one-way street, it counts only the attached link.

## Comparison with the model

The report compares the model with each count using the GEH statistic ([FAQ and glossary](FAQ-and-glossary#geh)). Counts are also used to calibrate demand ([The model](The-model#calibration-on-counts)). The date is used for the [confidence in each count](The-model#confidence-in-counts).
