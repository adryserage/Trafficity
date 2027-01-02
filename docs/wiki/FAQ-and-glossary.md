[Version française](fr-FAQ-et-glossaire)

<!-- Answers to frequent questions about Trafficity, and the meaning of its terms: capacity, GEH, level of service, pcu, AADT, Origin-Destination. -->

# FAQ and glossary

## Frequent questions

### Are the results reliable?

They are orders of magnitude for comparing options, not forecasts accurate to the car. They get closer to reality when you import counts, turn on calibration, then check the GEH in the report. Trafficity does not replace a traffic study signed by an engineer.

### Why is my sector 1 km by 1 km?

The 1 km grid keeps the computation fast on an ordinary computer and the OpenStreetMap import light. For a larger area, import several neighbouring squares: each square is a sector, computed on its own.

### The computation is slow. Is that normal?

A dense sector takes 20 seconds to a minute per computation: 24 hours, and for each one up to 5 assignment iterations. The computation is shared between several processor threads when the browser or the computer allows it.

### Why is walking missing?

The model has no walking mode. The bicycle mode stands for all non-motorised trips, and it is compared with the surveys' "bicycle and walking" share.

### All my signals have the same timing. Why?

Signal timings are published neither by Montreal nor by the Ministry. Each signal starts from a 90 s cycle, to adjust on the signal's card or to import ([Signal plan format](Format-signal-plans)).

### A street has the wrong speed or the wrong number of lanes.

Fix it in the scenario for your study. To fix the source, edit the street in OpenStreetMap: every user benefits at the next import. Not used to editing OpenStreetMap? "Signaler une erreur de réseau" (report a network error), on the card of the street or intersection, opens an OpenStreetMap note that contributors will read.

### Can I use Trafficity outside Quebec?

The application works wherever OpenStreetMap has data, but its default values (speeds, right turn on red, Origin-Destination surveys) are Quebec's. Outside Quebec, check every assumption.

### Does my data leave my computer?

No. The files you import (counts, GTFS, signal plans, matrix) stay in the project, on your computer. Trafficity only downloads open data (OpenStreetMap, public counts) and the base map. A network error report opens the OpenStreetMap note page at that spot, and the note leaves only if you send it there.

## Glossary

### Capacity

Number of vehicles a lane can carry in one hour. Trafficity gives a practical capacity per lane according to the street class (for example 450 vehicles per hour on a residential street), which accounts for the effect of intersections. The volume-to-capacity ratio (v/c) says what share of capacity the traffic uses: above 1, the street is saturated.

### Gap

Interval between two vehicles of the priority flow, long enough for a stopped vehicle to merge or turn. The critical gap is the shortest interval accepted; the follow-up time is the interval between two vehicles using the same gap. The capacity of a stop-controlled approach and of a left turn without a protected phase depends on it. A critical gap below half the follow-up time brings a warning ([The model](The-model)).

### AADT

Annual average daily traffic (DJMA in French): average number of vehicles per day on a link, both directions together. It is the figure published by Quebec's ministère des Transports et de la Mobilité durable.

### GEH

Statistic comparing a modelled volume M and a counted volume C over one hour: GEH = √(2 × (M − C)² / (M + C)). It weighs a gap on a small street more than the same gap on an arterial. For example, a model at 150 cars for 100 counted gives a GEH of 4.5. The lower it is, the closer the model is to the count.

### HCM

Highway Capacity Manual, the American reference manual on the capacity of roads and intersections. Trafficity uses its formulas and thresholds from the 2000 edition, in metric units.

### Level of service

Letter from A (free-flowing) to F (saturated) that sums up the average delay per vehicle at an intersection, according to the HCM thresholds. The thresholds are in [The model](The-model#level-of-service).

### O-D (Origin-Destination)

An Origin-Destination matrix gives the number of trips between each pair of zones, by hour, purpose and mode. Quebec's large Origin-Destination surveys (Montreal region, Quebec City region) produce them. Trafficity reads one in the format described in [Data](Data#origin-destination-matrices).

### Car delay

Time lost by all cars compared with free flow, waiting at signals included, in vehicle-hours (veh-h): 60 cars that each lose one minute make 1 veh-h.

### Scenario

List of changes applied to the current network (street closed, direction changed, signal adjusted, path added). See [Scenarios and reports](Scenarios-and-reports).

### Sector

Square of the grid, 1 km by 1 km, imported from OpenStreetMap and computed on its own.

### Saturated link

Street link where the traffic of one hour reaches 90% of its capacity or more. The report counts them in link-hours over the day.

### pcu

Passenger car unit: a vehicle expressed as its equivalent in cars. A car is 1 pcu; a truck or a bus is 2 in Trafficity. Capacities and saturation flows are expressed in pcu per hour.
