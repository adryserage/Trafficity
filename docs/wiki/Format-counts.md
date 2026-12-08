[Version française](fr-Format-comptages)

# Count format

The "Fichier CSV" (CSV file) button of the "Comptages réels" (real counts) section reads your counts: one row per location, hour and mode.

## Example

```csv
lat,lon,heure,vehicules,nom,type,mode
45.5231,-73.5812,7,412,Rachel et Saint-Hubert,noeud,auto
45.5231,-73.5812,7,38,Rachel et Saint-Hubert,noeud,velo
45.5231,-73.5812,8,455,Rachel et Saint-Hubert,noeud,auto
45.5244,-73.5790,8,210,Saint-Hubert au nord de Rachel,segment,auto
```

## Columns

Column names are case-insensitive. The separator is a comma or a semicolon.

| Column | Required | Content | Other accepted names |
| --- | --- | --- | --- |
| `lat` | yes | latitude in WGS84 | `latitude` |
| `lon` | yes | longitude in WGS84 | `lng`, `long`, `longitude` |
| `heure` | yes | hour of the count, from 0 to 23 | `hour`, `h` |
| `vehicules` | yes | number of vehicles during the hour | `véhicules`, `count`, `volume`, `debit`, `débit`, `comptage` |
| `nom` | no | location name, shown in the interface | `name`, `site` |
| `type` | no | `noeud` (intersection) or `segment` (link); `segment` by default | `cible`, `target` |
| `mode` | no | `auto` (car), `velo` (bicycle), `bus` or `camion` (truck); `auto` by default | |

## Rules

- Rows with the same location (same coordinates to 5 decimal places), the same hour and the same mode are added together.
- A row whose latitude, longitude, hour or count cannot be read is ignored.
- A row with a latitude outside -90 to 90 or a longitude outside -180 to 180 is ignored. The limits themselves are accepted.
- A row with a vehicle count that is negative or above 9007199254740991 is ignored.
- If a required column is missing, the file is refused with the list of expected columns.
- Each location is attached to the nearest node or link, within 60 m. A location farther away is not compared.

## Comparison with the model

The report compares the model with each count using the GEH statistic ([FAQ and glossary](FAQ-and-glossary#geh)). Counts are also used to calibrate demand ([The model](The-model#calibration-on-counts)).
