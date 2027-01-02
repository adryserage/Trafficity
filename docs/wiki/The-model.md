[Version française](fr-Le-modele)

<!-- How Trafficity computes traffic: trip demand, mode choice, assignment, signals and stops, level of service, calibration on counts and known limits. -->

# The model

Trafficity computes a typical weekday, hour by hour, on a sector 1 km by 1 km. The computation follows the four classic steps of a transportation model: generate trips, distribute them between origins and destinations, choose a mode, then assign each trip to a path. All the default values below can be changed in the "Hypothèses du modèle" (model assumptions) section of the left panel, and the report lists them.

## The network

Streets come from OpenStreetMap. Each street gets a class (motorway, arterial, collector, residential street, living street, bike path) that sets its default values when OpenStreetMap does not give them:

| Class | Default speed | Capacity per lane |
| --- | --- | --- |
| Motorway | 100 km/h | 1,900 veh/h |
| Principal arterial | 50 km/h | 850 veh/h |
| Collector | 50 km/h | 650 veh/h |
| Residential street | 50 km/h | 450 veh/h |
| Living street | 20 km/h | 200 veh/h |

Capacity per lane is a practical capacity: it accounts for the effect of intersections. The default speed follows Quebec's Highway Safety Code (50 km/h in built-up areas, 20 km/h on a living street). Right turn on red is allowed everywhere in Quebec except in the Montreal agglomeration; a sign forbidding it elsewhere is added as a rule on the intersection.

A traffic-calmed street (speed bump, table, cushion, chicane), read from OpenStreetMap, runs at 25 km/h for a speed bump and 30 km/h for the others, as in a school zone. A level crossing adds an average wait of 30 s, adjustable from 0 to 3,600 s.

## Trip demand

Without an imported Origin-Destination matrix, demand comes from the sector's buildings (gravity model).

- The sector is divided into demand zones 250 m by 250 m.
- Each zone generates trips from the floor area of its dwellings: 3 trips per day per 100 m² of housing.
- Each zone attracts trips from its land uses: per 100 m², 0.3 for a dwelling, 4 for a shop, 1.2 for an industry. A school, a CEGEP, a university or a hospital also has its own hourly pattern.
- For both generation and attraction, a building counts at most 10,000,000 m² of floor area. This maximum can be changed under "Hypothèses du modèle" (model assumptions).
- Between two zones, demand falls with distance: factor e^(−0.095 × distance in km). This default is calibrated on the 2021 census median commute distance (Statistics Canada, table 98-10-0461-01) over a 16 km square centred on Montréal.
- The day's trips are spread over the hours along a typical weekday profile, with peaks around 7 a.m. and 4 p.m. The share of departures leaving homes also changes during the day: people go out in the morning and come back in the evening.

Traffic entering through the sector's edges comes from the streets that cross them, according to their class and number of lanes. By default, 70% of this edge traffic crosses the sector without stopping.

## Origin-Destination matrix

An imported matrix replaces the gravity model between the zones it covers, hour by hour. Traffic crossing the sector stays with the model. A survey zone with at least 95% of its area inside the sector counts in full. The format is described in [Data](Data#origin-destination-matrices).

## Mode choice

Each person trip chooses between car, bicycle and bus with a logit model: the probability of a mode rises with its preference and falls with travel time.

- Preference: 0 for the car, −1 for the bicycle, −0.8 for the bus.
- Weight of one minute of travel: 0.08. It goes from 0 to 100, and each preference goes from −1,000 to 1,000.
- Cycling speed: 16 km/h. It goes from 1 to 100 km/h. A street without cycling infrastructure feels longer by bicycle depending on its class; a bike lane or path reduces this effort.
- Bus: walk to the stop of 400 m at most, average wait equal to 30 minutes divided by the number of buses per hour. An hour holds at most 1,000,000 buses, in the settings as in the timetable of a line. A line of an opened project above that loses its timetable and takes the default frequency. A transit trip of more than 10²⁰⁰ minutes counts as no bus.

A car carries 1.2 people on average. Preferences can be calibrated on the region's Origin-Destination survey ("Caler les préférences vélo et autobus sur l'enquête" button, calibrate bicycle and bus preferences on the survey):

| Survey | Car | Public transit | Bicycle and walking |
| --- | --- | --- | --- |
| Montreal 2018 (ARTM) | 56.3% | 25.3% | 17.6% |
| Quebec-Lévis 2017 (CMQ and MTMD) | 78.5% | 7% | 10.4% |

The published shares are scaled to 100% over these three modes. The rest of Quebec uses the Quebec-Lévis survey.

Trucks are a share of vehicles depending on the street class (for example 1% on a residential street, 6% on a principal arterial), varied by hour. A truck counts as 2 cars in a street's load, like a bus.

## Assignment

Each hour, cars, trucks and buses are assigned to the network with the method of successive averages: each iteration sends trips along the fastest paths of the moment, then averages with the previous iterations. The computation stops after 5 iterations at most, or earlier when no link exceeds 60% of its capacity, or when volumes move by less than 1%.

A link's travel time follows the BPR function: time = free-flow time × (1 + 0.15 × (volume / capacity)^4). The delay at the intersection at the end of the link is added.

Cars look for the fastest path. With a cost per kilometre above 0, they also avoid detours; the value of time comes from the cost-benefit analysis guide of Quebec's ministère des Transports et de la Mobilité durable (2023 edition, 2019 dollars): $16.67 per hour for the driver and $15.95 for a passenger.

## Signals, stops and capacity (HCM)

- A signal without a known plan has a 90 s cycle, with 60% of effective green for the main road. The main road follows the direction of the street of the highest class; between streets of the same class, the direction with the most lanes. The streets that cross it share the rest of the green. Each cycle loses 8 s to yellow and all-red. Signal delay follows Webster's formula.
- The base saturation flow at signals is 1,800 pcu/h per lane. The Highway Capacity Manual 2000 (HCM) gives 1,900; Trafficity keeps 1,800.
- At stops, a movement's capacity comes from gaps in the priority traffic.
- HCM adjustments (lane width, on-street parking, gap per movement at stops) are off by default, because they change the results. A box in the assumptions turns them on. The reference lane width goes from 2.4 to 4.8 m, a critical gap from 1 to 15 s and a follow-up time from 1 to 10 s.
- A warning appears under a movement whose critical gap is less than half its follow-up time: stop capacity then rises with the traffic to cross. The values and the results stay as entered.

## Level of service

The level of service of an approach goes from A (free-flowing) to F (saturated), according to the average delay per vehicle, as in the HCM:

| Level | Signal (delay at most) | Stop (delay at most) |
| --- | --- | --- |
| A | 10 s | 10 s |
| B | 20 s | 15 s |
| C | 35 s | 25 s |
| D | 55 s | 35 s |
| E | 80 s | 50 s |

Beyond that, or as soon as demand exceeds capacity, the level is F.

## Calibration on counts

With imported counts, the "Recaler la demande sur les comptages importés" box (calibrate demand on imported counts) corrects demand to bring the model closer to the counts. A site where the model gives more than 3 times its count, or less than a third of it, is ignored for that hour. The correction factor stays between 0.1 and 10. The gap between model and count is read with the GEH statistic ([FAQ and glossary](FAQ-and-glossary#geh)).

## Confidence in counts

Each count shows its source, its date and a confidence level in its popup on the map, in the "Comptages réels" (real counts) section and in the report.

    confidence = source weight × method weight × 0.5^(age in years / half-life)

| Value | Default |
| --- | --- |
| Half-life of a count | 5 years |
| Age factor without a date | 0.5 |
| Source | City of Montréal 1, MTMD 1, community 0.9, imported file 0.7 |
| Method | camera 1, pneumatic tube 0.95, manual count 0.95, unknown 0.9 |
| Thresholds | high from 0.7, medium from 0.4, low otherwise |

The age of a year alone is counted from its middle. The method is only known for community counts. These values are a starting point chosen for Trafficity, without a published source. They can be changed in "Hypothèses du modèle" (model assumptions), section "Confiance des comptages" (confidence in counts). Confidence changes neither the traffic calculation nor the demand calibration.

## Known limits

- A 1 km sector does not contain long trips: internal trips are shorter there than at city scale. The assumptions panel compares the simulated distance of work trips with that of the 2021 census.
- The model has no walking and no pedestrians: pedestrian crossings are displayed but are not part of the computation.
- Signal timings are published neither by Montreal nor by the Ministry: each signal starts from the default plan, to adjust or import.
- Buses follow the model's default frequency until a GTFS schedule is imported.
- Results describe a typical weekday. Weekends, roadworks, events and weather are not modelled.
