[Version française](fr-Format-GTFS)

<!-- How Trafficity reads the GTFS file of a transit agency: files and columns required, day chosen, and how bus lines are matched to the streets. -->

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

## Required columns

| File | Columns |
| --- | --- |
| `routes.txt` | `route_id` |
| `trips.txt` | `route_id`, `service_id`, `trip_id` |
| `stop_times.txt` | `trip_id`, `stop_sequence`, `stop_id`, and at least one of `arrival_time` and `departure_time` |
| `stops.txt` | `stop_id`, `stop_lat`, `stop_lon` |
| `calendar.txt` | `service_id`, `monday` to `sunday`, `start_date`, `end_date` |
| `calendar_dates.txt` | `service_id`, `date`, `exception_type` |

If one of these columns is missing from a file with at least one row, the import is refused and the message names the column and the file. `stop_id` is not required in `stop_times.txt` when that file has `location_id` or `location_group_id`.

## The day kept

Trafficity computes a typical weekday. Among the Tuesdays and Wednesdays the GTFS covers, it keeps the date whose set of running services is the most frequent. A holiday removed by `calendar_dates.txt` or a service from another season forms a rare set and is therefore never chosen. On a tie, the earliest date wins.

A row of `calendar.txt` whose `start_date` or `end_date` is not a real date written `YYYYMMDD` is ignored entirely: it activates no service and neither of its dates bounds the period searched. Other rows, and the exceptions of `calendar_dates.txt`, still apply to its service.

A service that `calendar_dates.txt` both adds and removes on the same date does not run that day.

For that day, each line gets its buses per hour (average of its two directions) and its commercial speed, taken from the schedule.

Some agencies publish one line per direction under the same number (`route_short_name`), as the STL does in Laval. Where two such lines run on the same street in the same direction, it gets their average, hour by hour, instead of their sum. A street only one of them runs on keeps that line's buses. The same applies to two lettered numbers of the file, such as `34E` and `34O` (or `34N` and `34S`), when one OpenStreetMap network has a line of each: they are the two directions of one line. When a network has both pairs, the four numbers share this average. A plain `34` of the file stays a number of its own, and its buses are added. The animation follows the same idea: one schedule shows its buses once, however many OpenStreetMap lines carry it. A schedule imported before this rule must be imported again to follow it.

## Rows that are left out

The result does not depend on the order of the rows.

- A stop whose `stop_lat` is not a number from −90 to 90, or whose `stop_lon` is not a number from −180 to 180, is left out, as if `stops.txt` did not list it. When a `stop_id` repeats, the row with the lowest latitude, then the lowest longitude, gives the stop.
- A time is read in the form `H:MM:SS`, with 1 to 3 digits for the hour (after midnight, the hour goes past 24). Any other form is not read.
- A row of `stop_times.txt` whose `stop_sequence` is empty or is not a whole number of 0 or more counts for no hour, pace or distance, but its line still serves the stop. When several rows of a trip share a `stop_sequence`, one stands for them: a row with a time first, then the earliest time, then the lowest `stop_id`.
- When a `trip_id` repeats, the result is the same whatever the order of its rows.

## Matching lines to the sector

- A GTFS line joins the OpenStreetMap lines with the same number. The direction written after the number is ignored: `44-N`, `100 S` and `12O` are lines 44, 100 and 12. A number the GTFS file holds as is (`34E`) joins only its own line, with one exception: when the file has `34E` but neither `34O` nor `34`, and the same OpenStreetMap network has both `34E` and `34O` lines, they are one line and all its directions get the schedule of `34E` (the same goes for `34O`, or for the letters `N` and `S`). When the file has two or more of these lettered numbers (`34E` and `34O`) without `34`, each one keeps its own line, and every other direction (`34`, `34-N`, or a letter the file does not have) gets the schedule of the one with the most stops near its streets, the lowest `route_id` on a tie. The network is the `network` tag, else `operator`. When two GTFS lines share a number, they split its directions between them according to their stops.
- Otherwise, it joins the one whose streets pass near most of its stops. A stop counts as on the network within 40 m of a street, and 60% of the line's stops must be near the network. When several have as many stops near their streets, the one with the lowest OpenStreetMap relation number is chosen.
- A match by number comes before any match by stops. When several GTFS lines want the same OpenStreetMap lines, the one with the largest share of its stops near the streets of one of them wins, then the one with the lowest `route_id`. The order of the lines in `routes.txt` does not decide it. When the directions of a number are not written on its OpenStreetMap lines, the winning line gets them all.
- A line unknown to OpenStreetMap becomes a new line on the streets of its stops.
- A line with fewer than two stops in the sector is listed as unmatched.

The GTFS can come from another agency than the sector's: its lines without a stop in the sector are simply listed. A sector keeps a single schedule; a new import replaces the previous one, created lines and preloaded schedules included.

## Preloaded schedules

With `VITE_GTFS_PRELOAD=1`, the application asks the project's OpenStreetMap server for the schedules of each square, without a file ([Data](Data#preloaded-schedules)). That server reads the agencies' files the way the "Fichier GTFS (.zip)" button (GTFS file) does, with the same day chosen, and keeps only the stops of each line inside the square. A sector group gets the schedules of all its squares: each line once, with its stops from every square. A line with only one stop in each of two squares is therefore matched only in the group.

An OpenStreetMap line whose `network` or `operator` tag names an agency (`STM`, `RTC`, `RTL`, `STL`, `exo-Laurentides`…) gets the schedule of that agency only. When the square has two agencies or more, a line without these tags joins a schedule only through the stops near its streets, never through its number: the STM and the RTL have lines with the same numbers. With a single agency in the square, the rules above apply as they are.
