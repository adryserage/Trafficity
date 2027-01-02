[Version française](fr-Scenarios-et-rapports)

<!-- Every change you can make to a street, an intersection, a signal or a building in Trafficity, and how to read the differences and the study report. -->

# Scenarios and reports

A scenario is a list of changes applied to a sector's current network. Trafficity computes the day again after each change and compares the result with the current network. The current network itself never changes: you can always go back to it.

The interface is in French: labels are quoted as they appear on screen, followed by a translation.

## Make a change

Click what you want to change on the map: a street, an intersection, a traffic signal or a building. A card opens with its figures at the selected hour and the possible changes. Each change is added to the "Scénario" tab of the left panel and the computation starts again (a few seconds depending on the sector).

![The card of rue Saint-Hubert: volumes at 8 a.m. in each direction, share of capacity, and possible changes](images/rue.png)

### A street

- "Fermer la rue" (close the street): no car uses it any more. "Rouvrir la rue" (reopen the street) cancels it.
- Direction of traffic: two-way, one-way in the drawing direction or in the opposite direction.
- Speed limit: from 20 to 100 km/h.
- Under "Voies et virages" (lanes and turns): lanes per direction (− and + buttons, up to the maximum of the street class) and left, through and right turn lanes, for each direction.
- Under "Vélo et stationnement" (bicycle and parking): cycling infrastructure (none, painted bike lane or separated bike path; cycling stays forbidden on motorways and their ramps) and on-street parking, on each side (none, parallel, angled or perpendicular).
- Under "Nom et tracé" (name and path): rename the street or edit its geometry.
- Delete the street: at the bottom of the card.

Each value states its origin: read from OpenStreetMap, or the Highway Safety Code default when OpenStreetMap does not give it.

Is the street wrong in OpenStreetMap? "Signaler une erreur de réseau" (report a network error), at the bottom of the card, copies your description and opens an OpenStreetMap note at that spot: paste the text there and send it. The fix is made in OpenStreetMap and reaches Trafficity at the next import of the sector.

### An intersection or a traffic signal

- Intersection control: no sign, stop on some approaches, yield on some approaches, all-way stop, or traffic signals.
- For a signal: cycle length (from 40 to 150 s), share of green given to the main road (from 20 to 80%) and share of the cycle given to a protected left turn. The card names the main road and gives the effective green of each road in seconds, once the yellow, the all-red and the protected left turn are taken out. [The model](The-model#signals-stops-and-capacity-hcm) says how the main road is chosen.
- "Virage à droite au feu rouge permis" (right turn on red allowed): on or off for this intersection. By default it is off in the Montreal agglomeration and on everywhere else.
- The card also gives the level of service of each approach and of the intersection, with the average delay per vehicle.
- "Déplacer l'intersection" (move the intersection) and "Retirer le feu" (remove the signal) are also on the card.
- "Signaler une erreur de réseau" (report a network error) is also on the card, for a wrong one-way or a missing turn ban: it opens an OpenStreetMap note, and the fix reaches Trafficity at the next import of the sector.

The "Ajouter une rue" (add a street) and "Ajouter un feu" (add a signal) buttons of the "Scénario" tab create a street or a signal that does not exist yet.

### A building

"Retirer l'immeuble" (remove the building) deletes the trips that start or end there, to study a demolition or an expropriation.

### The assumptions

The values of the "Hypothèses du modèle" (model assumptions) section, at the bottom of the "Données" (data) tab, apply to both the current network and the scenario: they change both computations, not only the difference. See [The model](The-model).

## Three examples

1. Close a street: click the street, then "Fermer la rue". The "Écart" (difference) tab shows the nearby streets that take over its traffic.
2. Change a signal: click the signal (black dot), then lengthen the cycle or give more green to the main road. The level of service of the approaches changes on the card.
3. Add a bike path: click the street, unfold "Vélo et stationnement" (bicycle and parking), then choose "Piste séparée" (separated path) under "Aménagement cyclable" (cycling infrastructure). The "Vélo" (bicycle) row of the "Résultats" tab shows the trips gained; the "Vélos" tab of the map shows where they ride.

## Read the difference

![The "Écart" tab after closing rue Saint-Hubert: panel compared with the current network and car delay hour by hour](images/ecart.png)

- In the "Écart" tab, the map colours each street by the difference in cars per hour between the scenario and the current network: from dark blue (300 fewer cars per hour) to dark red (300 more), through light grey (no change). A closed street is dark grey. "Légende" (legend) gives the scale.
- The "Résultats" (results) tab of the left panel, titled "scénario comparé au réseau actuel" (scenario compared with the current network), shows the difference under each figure for the selected hour: trips and average travel time of each mode, car delay, saturated links, car-km and truck-km. A difference in red is a deterioration. The report gives the differences for the whole day.
- The chart at the bottom shows, for each hour, the car delay of the current network (grey) and of the scenario (black).

Read a difference with care. A few trips more or less over one hour are within the model's margin. Compare car delay and saturated links over the whole day instead, in the report, and check that the streets gaining traffic are plausible.

## Watch the vehicles

The play button under the map, "Animer les véhicules" (animate the vehicles), moves cars and buses on the streets for the hour shown. The trips are drawn from that hour's computed traffic, mode by mode, through traffic and count calibration included. "Vitesse" (speed) runs the clock from ×0.5 to ×30; ×1 is real time.

By default each vehicle keeps the speed the calculation gives its street, stops at red lights and stop signs, and queues behind the vehicle ahead. In "Conduite des véhicules animés" (driving of animated vehicles), at the bottom of the "Données" tab, the box "Accélérer et freiner selon le modèle IDM" (accelerate and brake with the IDM model) makes each vehicle speed up and slow down behind the one ahead. Its five values (desired time headway, maximum acceleration, comfortable deceleration, minimum gap when stopped, acceleration exponent) start from Treiber, Hennecke and Helbing (2000). The animation never changes the computed volumes or times.

## Off-street car parks

In the "Données" tab, "Stationnement hors rue" (off-street parking) lists the sector's car parks from OpenStreetMap, largest first (the 50 largest are shown), with their type and access. A car park without a `capacity` tag gets an estimate, marked "estimée" (estimated): its area divided by 25 m² per space, over 2 levels for a multi-storey car park without `parking:levels`, and 0 for a car park mapped as a point. Type a capacity to correct it: the car park is then marked "modifiée" (changed), and the correction is saved with the project and carried into a sector group. The calculation does not use these capacities yet.

## Undo

Each change in the "Scénario" list can be removed on its own. "Revenir au réseau actuel" (back to the current network) removes them all.

## The study report

The "Rapport" (report) button, in the "Résultats" tab, turns on when the computation is up to date.

![The study report: sector header, then the table of computation assumptions](images/rapport.png)

The report contains:

1. The header: sector, grid square, OpenStreetMap import date, report date and count year.
2. The assumptions: each computation parameter and its value, including those you changed.
3. The scenario's changes, in order.
4. The hour-by-hour indicators.
5. The comparison with the current network over the whole day: trips, average travel time and vehicle-km by mode, car delay, saturated links (in link-hours) and impossible trips, with the absolute and relative difference.
6. The validation against counts, with the source, the date and the [confidence](The-model#confidence-in-counts) of each count and the GEH of each site and each hour, when the sector has counts.

In the desktop application, "Imprimer ou enregistrer en PDF" (print or save as PDF) produces the document to attach to a discussion, and each table exports to CSV (semicolon separator, decimal comma, for Excel in French). The web demo shows the report without printing or export.
