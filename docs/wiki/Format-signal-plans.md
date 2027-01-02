[Version française](fr-Format-plans-de-feux)

<!-- The columns and limits of the CSV file that sets the cycle length and green share of many traffic signals at once in Trafficity. -->

# Signal plan format

The "Importer des plans de feux (CSV)" button (import signal plans) of the "Comptages réels" (real counts) section applies the cycle length and green share of your signals in bulk.

## Example

```csv
longitude,latitude,cycle_s,vert_principal_pct,int_no
-73.5812,45.5231,90,55,1042
-73.5790,45.5244,75,60,1043
```

## Columns

| Column | Content | Bounds | Other accepted names |
| --- | --- | --- | --- |
| `longitude` | signal longitude in WGS84 | | `lon`, `lng` |
| `latitude` | signal latitude in WGS84 | | `lat` |
| `cycle_s` | cycle length, in seconds | from 40 to 150 | |
| `vert_principal_pct` | share of effective green given to the main road, in percent | from 20 to 80 | |
| `int_no` | intersection number, optional and ignored | | |

A decimal comma is accepted (`55,5`).

## Rules

- Each row targets the nearest signal of the sector, within 30 m. A row without a signal close enough is counted and has no effect.
- An unreadable row (missing coordinate or number) or a row out of bounds is counted and ignored. Trafficity shows the number of signals updated, unreadable rows, out-of-bounds rows and rows without a signal.
- When two rows target the same signal, the last one wins.
- The import creates one change per signal in the scenario. They can be removed one by one from the list of the "Scénario" section.

Without an imported plan, each signal starts from the default plan described in [The model](The-model#signals-stops-and-capacity-hcm).
