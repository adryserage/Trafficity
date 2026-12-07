[Version française](fr-Format-GTFS)

# GTFS format

The "Fichier GTFS (.zip)" button (GTFS file) of the "Horaires d'autobus (GTFS)" section (bus schedules) reads the schedule published by a transit agency in the GTFS format (General Transit Feed Specification), without conversion.

## Files read in the zip

| File | Required | Use |
| --- | --- | --- |
| `routes.txt` | yes | number and name of each line |
| `trips.txt` | yes | trips of each line and their service |
| `stop_times.txt` | yes | times at stops |
| `stops.txt` | yes | position of stops |
| `calendar.txt` | no | service days |
| `calendar_dates.txt` | no | days added and removed (holidays) |

At least one of `calendar.txt` or `calendar_dates.txt` is needed. If a required file is missing, the import is refused and the message names it. The zip is read as a stream: a large `stop_times.txt` is never held in memory in full.

## The day kept

Trafficity computes a typical weekday. Among the Tuesdays and Wednesdays the GTFS covers, it keeps the date whose set of running services is the most frequent. A holiday removed by `calendar_dates.txt` or a service from another season forms a rare set and is therefore never chosen. On a tie, the earliest date wins.

For that day, each line gets its buses per hour (average of its two directions) and its commercial speed, taken from the schedule.

## Matching lines to the sector

- A GTFS line joins the OpenStreetMap line with the same number.
- Otherwise, it joins the one whose streets pass near most of its stops. A stop counts as on the network within 40 m of a street, and 60% of the line's stops must be near the network.
- A line unknown to OpenStreetMap becomes a new line on the streets of its stops.
- A line with fewer than two stops in the sector is listed as unmatched.

The GTFS can come from another agency than the sector's: its lines without a stop in the sector are simply listed. A sector keeps a single schedule; a new import replaces the previous one, created lines included.
