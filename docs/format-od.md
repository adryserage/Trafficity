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
