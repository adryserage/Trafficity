[Version française](format-od.fr.md)

# Origin-Destination matrix format

Trafficity reads an Origin-Destination matrix from a UTF-8 JSON file of at most 20 MB. You import it from the "Matrice Origine-Destination" panel of the active area. Trafficity does not download any survey: the file is converted to this format before the import.

## Example

```json
{
  "format": "trafficity-od",
  "version": 1,
  "source": "Origin-Destination survey, Québec City region",
  "year": 2023,
  "zones": [
    { "id": "101", "ring": [[-71.23, 46.80], [-71.21, 46.80], [-71.21, 46.81], [-71.23, 46.81], [-71.23, 46.80]] },
    { "id": "102", "ring": [[-71.21, 46.80], [-71.19, 46.80], [-71.19, 46.81], [-71.21, 46.81], [-71.21, 46.80]] }
  ],
  "rows": [
    { "origin": "101", "destination": "102", "hour": 7, "purpose": "work", "mode": "carDriver", "trips": 42.5 },
    { "origin": "102", "destination": "101", "hour": 16, "purpose": "return home", "mode": "transit", "trips": 12 }
  ]
}
```

## Fields

| Field | Content |
| --- | --- |
| `format` | always `"trafficity-od"` |
| `version` | `1` |
| `source` | survey name, shown in the interface (at most 200 characters) |
| `year` | survey year, integer |
| `zones` | 1 to 5,000 zones |
| `rows` | 1 to 500,000 rows |

Each zone:

- `id`: text identifier, unique in the file, at most 200 characters. It is usually the survey's sector number; it only links rows to zones.
- `ring`: outline of the zone, a list of `[longitude, latitude]` points in WGS84 (EPSG:4326). At least 4 points, the last one equal to the first. One outline per zone, without holes.

Each row:

- `origin` and `destination`: zone identifiers from the `zones` list.
- `hour`: departure hour, integer from 0 to 23.
- `purpose`: trip purpose, text of at most 200 characters (for example `work`, `school`, `return home`). It is shown in the interface and does not enter the calculation.
- `mode`: `carDriver` (driver), `carPassenger` (car passenger), `transit` (public transit), `bike` (bicycle), `walk` (walking) or `other` (other mode).
- `trips`: people who make this trip on a weekday, a number zero or greater. Decimals are allowed, for the weighted trips of a survey.

Several rows for the same pair of zones at the same hour are added together. Keys missing from this table are ignored.

## Rejected files

The file is rejected, and the project stays as it was, when it is not JSON, when `format` or `version` do not match, when a field is missing or outside the bounds above, when a row names a zone absent from the list, or when two zones share an identifier. The message gives the number of the zone or row at fault.

## What the project keeps

On import, the matrix is clipped to the area. Trafficity keeps:

- the zones whose bounding box touches the area;
- the rows with at least one end in these zones; when the other end is outside, only `carDriver` rows remain;
- the zones named by these rows.

Trips of removed rows that have one end in a kept zone are recorded per zone (the project's `dropped` field): the panel counts them in the discarded total.

The clipped matrix is saved with the project, in the `.trafficity` file. If it exceeds 5 MB, the import is rejected: group purposes or distant zones before trying again. A project file whose matrix exceeds 5 MB does not open. The "Retirer la matrice" (remove the matrix) button hands all demand back to the gravity model.

## Demand calculation

At each simulation:

1. Each demand cell (a square of `zoneSizeM` metres) belongs to the survey zone that contains its centre. A zone's trips leave from its cells in proportion to their dwellings and arrive in proportion to their activity. Changing the cell size or removing a building only changes the split between the cells of the same survey zone.
2. A survey zone that contains cells but extends beyond the area keeps only the share of its surface inside the area's rectangle. This share applies to each end of a trip: between a zone kept at 10% and a zone kept at 50%, 5% of the trips go from one cell to the other. The rest of the zone counts as an outside zone: its exchanges with the cells go through the open gates (the streets that leave the area) located inside its outline, in proportion to the daily traffic of their street, or through the open gate closest to its centre if there is none inside. A zone entirely inside the area keeps 100%, as does a zone whose share inside the area reaches the `odWholeZoneShare` threshold (95% by default, editable in the model assumptions): it counts whole, without gates, so that a hand-drawn outline that extends a few metres past the area does not send the matrix exchanges to the gates. The panel shows the kept share of each zone cut below this threshold.
3. Between two covered cells, the matrix trips replace those of the gravity model, hour by hour. The people counted are those of the `carDriver`, `carPassenger`, `transit` and `bike` modes; the model's mode choice then splits them between car, bicycle and bus. A trip that starts and ends in the same cell uses no street: it is discarded, as in the gravity model.
4. A survey zone that contains no cell and whose centre is outside the area is attached to the open gate closest to its centre. With the outside, whether such a zone or the rest of a cut zone, only `carDriver` rows count, as cars. As soon as the matrix places trips outside the area, the exchanges between the covered cells and each gate follow the matrix. A zone without cells whose centre is inside the area, a park for example, has no building for its trips to start or end in: its rows are ignored.
5. Cells that no zone covers keep the gravity model. Traffic that crosses the area from one gate to another also stays with the model, as do trips between two parts of a zone located outside the area.
6. When calibration to counts is active, its hourly factor also applies to the matrix trips.

The panel gives, per day and on the reference network, the trips this calculation uses: people between cells and cars with the outside. It also gives the discarded total, that is the trips that have one end on the area's cells without entering the calculation: walking, other modes, trips within a single cell, exchanges with the outside other than by car or without an open gate, and rows of a zone in the area without buildings.

## Converting the ARTM matrices (Montréal region)

The ARTM publishes the travel matrices of its Origin-Destination surveys in an Excel workbook: `pm23_matrice_2b4.xlsx` for the 2023 survey, `eod18_matrice_2b5b.xlsx` for the 2018 one. The outlines of its 168 sectors are in `limgeo_epm23.gpkg` (layer `SP_EPM23`, in EPSG:32188); the 2018 workbook uses the same sectors. The script `scripts/convertir-od-artm.ts` of the source code converts a workbook and these outlines to the format described above. It makes no network call: download both files by hand from the ARTM catalogue.

```sh
npx rolldown scripts/convertir-od-artm.ts -f esm -d .bench --platform node
node .bench/convertir-od-artm.js pm23_matrice_2b4.xlsx limgeo_epm23.gpkg --bbox=-73.582,45.517,-73.569,45.527 --sortie od.json
```

- `--bbox=west,south,east,north` keeps the sectors whose outline touches the box, with all their exchanges, as the import will. The whole workbook gives nearly 800,000 rows, more than a file accepts: give the box of your area. Write it with `=`, otherwise the negative longitude passes for an option. The 1 km square of the example, in the Plateau-Mont-Royal, gives 160 zones and about 45,000 rows (5.4 MB).
- `--annee 2018` converts the 2018 workbook; the year is 2023 by default.
- `--profil profil.json` changes the split by hour (see below).

The script stops with a message when the file would exceed a limit of the format, and says what to reduce. Otherwise it writes the file, then prints, per mode, the trips of the day and those from 6:00 to 8:59.

The conversion also refuses a pair of sectors and mode whose day or morning peak, its rows added up, exceeds 10^12 trips (1,000,000,000,000). The message names the origin, the destination, the mode and this limit. Rows the conversion leaves out do not count.

### What the conversion keeps

- The "Tous les motifs" (all purposes) rows. The purpose does not enter the calculation, and a split by purpose would multiply the rows: `purpose` is `tous motifs`.
- The modes of the workbook, under the names of the format: car driver `carDriver`, car passenger `carPassenger`, bicycle `bike`, walking `walk`, transit alone or with another mode `transit`, school transport and other modes `other`. The "Tous les modes" (all modes) total is left out.
- Pairs of sectors only. The total rows (survey territory, analysis regions) and trips to the outside of the survey territory are left out.
- The outline of each sector, projected from EPSG:32188 (NAD83 / MTM zone 8) to WGS84 with six decimals. NAD83 is read as WGS84, as PROJ does for this pair: in Quebec the two differ by about a metre. A sector in several pieces keeps the largest, without its holes.

When the trips of the workbook are whole numbers, as in the published 2023 and 2018 workbooks, the trips of the file add up exactly, for each mode, to those of the workbook's sector pairs, and the trips from 6:00 to 8:59 add up to their morning peak. With fractional trips, the conversion rounds to the hundredth each pair of sectors and mode, once from 6:00 to 8:59 and once for the rest of the day: over n pairs, the total of a mode differs from the source by at most n × 0.005 in the morning peak and n × 0.01 on the day. The workbook rounds its survey territory total row on its own: on the whole 2023 workbook, the gap with it is at most 67 trips per mode and period, under 0.02%.

### Split by hour: an assumption

The workbook gives two periods only: the morning peak (departures from 6:00 to 8:59) and the whole day (from 4:00 to 4:00 the next day). The format expects one hour per row. The conversion therefore shares the morning peak among 6:00, 7:00 and 8:00, and the rest of the day among the 21 other hours, each hour in proportion to its share in an hourly profile. Departures after midnight, which the survey counts in the day, go to hours 0 to 3 of the same typical day.

By default, the profile is the one the model gives the demand estimated from buildings: the weekday profile (`WEEKDAY_PROFILE` in `src/engine/demand.ts`), with peaks around 7:00 and 16:00. The matrix trips thus keep the rhythm of the rest of the demand; the morning peak itself comes from the survey. The `source` field names the survey and the profile:

```text
ARTM, matrices de déplacements 2023, tous motifs ; heures : profil de semaine du modèle
```

Another profile is given in a JSON file: a name of at most 80 characters, which `source` repeats, and 24 weights zero or greater, from 0:00 to 23:00, scaled to add up to 1. At least one weight between 6:00 and 8:00 must be above zero, and another one outside these hours.

```json
{ "name": "profil de l'étude", "shares": [1, 0.6, 0.4, 0.4, 0.8, 2, 5, 8, 7.5, 5, 4.6, 5, 5.5, 5.4, 5.8, 6.8, 7.6, 7.4, 5.6, 4.2, 3.3, 2.7, 1.9, 1.2] }
```
