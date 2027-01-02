[Version française](fr-Prise-en-main)

<!-- Open Trafficity, import one square kilometre of streets, close a street and compare the result with today's network. About 10 minutes in the web demo. -->

# Getting started

This page takes you from opening Trafficity to a first scenario compared with the current network. Allow 10 minutes in the web demo. The interface is in French: labels are quoted as they appear on screen, followed by a translation.

## 1. Open Trafficity

Two options:

- The web demo, with nothing to install: https://trafficity-quebec.vercel.app. It keeps 10 sectors at most and does not save project files; printing the report and CSV export are turned off. The header reads "Trafficity · démo".
- The desktop application (Windows, Linux, macOS). When a release provides installers, they are attached to it on the [releases page](https://github.com/adryserage/Trafficity/releases). They are not signed: Windows and macOS show a warning during installation. Without a published installer, run Trafficity from the source code (Node.js 22 and npm):

```sh
git clone https://github.com/adryserage/Trafficity.git
cd Trafficity
npm install
npm run dev
```

Then open http://localhost:5173.

## 2. Pick a sector

The map opens on Montreal, divided into 1 km by 1 km squares (the grey lines). The grid appears a few seconds after the map opens.

![The map at startup, with the grid of 1 km squares. The tabs sit at the bottom left of the map, just above the chart of the day, and stay there after the import. The distance scale is at the top right, under the + and − buttons](images/grille.png)

The demo reopens the work of your previous visit. To start from scratch, click the bin icon "Retirer le secteur" (remove the sector) to the right of each sector in the list.

The left panel follows the work in four tabs: "Secteur" (sector), "Scénario" (scenario), "Résultats" (results) and "Données" (data). The project bar and the progress of the computations stay visible above them.

1. Move the map (drag) and zoom (mouse wheel or the + and − buttons) to the neighbourhood you want.
2. Click a square. The left panel opens the "Secteur" tab and shows "Case de 1 km² choisie sur la carte" (1 km² square selected on the map). On the line below, the "Annuler" (cancel) button, next to "Importer ce secteur", deselects the square.
3. Click "Importer ce secteur" (import this sector). The map zooms in on the imported square.

Trafficity downloads the square from OpenStreetMap in two steps, each with its own progress bar at the top of the panel: "Étape 1 sur 2 : rues, feux et panneaux d'arrêt" (step 1 of 2: streets, traffic signals and stop signs), then "Étape 2 sur 2 : immeubles, commerces et lignes d'autobus" (step 2 of 2: buildings, shops and bus lines). During step 2, the sector is already computed once without the buildings: Vélo and Autobus stay at 0.

A "Cases voisines : 3 sur 8" bar (neighbouring squares: 3 of 8), with its percentage, may appear below the first two: Trafficity also loads the streets of the surrounding squares, to display them and read their counts. It is not part of the computation; you can carry on without waiting for it.

The "Simulation de la journée, heure par heure" bar (simulation of the day, hour by hour), below the others, shows the progress of the computation of the day as a percentage. Wait until all three bars (step 1, step 2 and simulation) are done: while any of them is shown, the figures are incomplete. Vélo and Autobus stay at 0, and the Voiture figures still change. Allow from a few seconds to a minute depending on the square and your computer.

- The demo limits the number of imports per minute. If it shows "Trop d'imports en peu de temps" (too many imports in a short time), wait a minute, then click "Importer ce secteur" again.

## 3. Read the map and the figures

![The computed sector, seen up close after the import: streets coloured by load and the trip table at 8 a.m.](images/secteur.png)

- The map colours each street by its load at the selected hour. Open "Légende" (legend) under the tabs to read the colours. While the legend is open, the tabs and the "Passages piétons" box move up to the middle of the map; close it to bring them back down.
- The small black dots at intersections are traffic signals ("Feu de circulation" in the legend). Pedestrian crossings are drawn as they look on the street, as white bars painted on the roadway ("Passage piéton (bandes sur la chaussée)" in the legend); a crossing that no street carries stays a white circle with a black border ("Passage piéton hors d’une rue", crossing off any street). The "Passages piétons" (pedestrian crossings) box, ticked by default under the tabs, shows them from zoom 17, when the streets are drawn at their real width. Pedestrian crossings are not part of the computation.
- The "Voitures" (cars), "Vélos" (bicycles), "Autobus" (buses), "Niveau de service" (level of service) and "Écart" (difference) tabs change what the map shows. "Écart" only turns on with a scenario.
- The chart at the bottom gives car delay for each hour of the day. Click a bar to move to that hour; the map and the panel follow.
- The "Résultats" tab of the left panel carries the selected hour and the title "réseau actuel" (current network), for example "À 8 h réseau actuel". It gives the trips and average travel time of each mode, car delay (in vehicle-hours), the number of saturated links, car-km, then "Camions et camions-km" (trucks and truck-km): two values, the number of trucks and the distance they travel.
- "Déplacements impossibles" (impossible trips), in red, appears when some trips of the hour have no path in the sector (for example a zone the import cut off from the rest of the network). The computation has not failed: these trips are counted apart, outside the other figures.
- The vehicles moving on the map show the traffic of the hour; they are not part of the computation. Left of the chart, the pause icon, named "Arrêter les véhicules" (stop the vehicles) on hover, pauses them (it becomes a play icon, "Animer les véhicules", animate the vehicles) and the "Vitesse" (speed) menu, from ×0.5 to ×30, sets how fast they move.

Click a street to see its volumes at the selected hour, in each direction, and the share of its capacity they use.

### With the keyboard

Everything on this page can be done without a mouse.

- Tab moves the focus to the map, and a target marks its centre. The arrow keys move the map, in small steps with Shift; + and − zoom. Enter or Space picks what is under the target: a square, a street, an intersection or a building.
- The "Rues et intersections" (streets and intersections) section of the "Secteur" tab lists the same streets and intersections. Type a name in "Filtrer par nom de rue" (filter by street name), with or without accents, then open the card with Enter. Past 50 names, "Précédents" (previous) and "Suivants" (next) go through the list.
- While drawing a line, Space adds a point and Enter finishes. Esc cancels the tool, closes the card or closes the report.
- The arrow keys switch tabs and, on the chart at the bottom, change the hour.

## 4. Make a first scenario

1. Click a street on the map, preferably a busy one (orange or red): closing a small street changes almost nothing. A card opens to the right of the map (over the map in a narrow window), with the street's name, its type (residential street, main arterial…), its length and its volumes. Click away from intersections: a click near an intersection opens the intersection card, also titled with the names of the streets that meet there, with "Virages permis" (allowed turns), "Déplacer l'intersection" (move the intersection) and "Supprimer l'intersection" (delete the intersection). Close it and click closer to the middle of the street.
2. Click "Fermer la rue" (close the street). The button becomes "Rouvrir la rue" (reopen the street) and the card shows "Fermée dans ce scénario" (closed in this scenario). After the new computation, the street's volumes drop to 0 and the "Capacité" (capacity) column shows "n/d" (not available): a closed street has no capacity left, so the share the volumes take of it cannot be computed.
3. Wait for the new computation, which takes a few seconds. Open the "Scénario" tab of the left panel: the change appears there as "Fermer" (close) followed by the street name. The number of changes shows at the end of the sector summary, in the "Secteur" tab ("17 lignes, 1 changement": 17 lines, 1 change).

![A street card, with its volumes and the possible changes](images/rue.png)

The card also lets you change the direction of traffic and the speed limit, and remove the street from the network ("Supprimer la rue", delete the street, at the bottom of the card). The rest is in sections to unfold: "Voies et virages" (lanes and turns: number of lanes, turn lanes), "Vélo et stationnement" (bicycle and parking: cycling infrastructure, on-street parking) and "Nom et tracé" (name and path: "Nom de la rue", street name, and "Modifier le tracé", edit the path). Details are in [Scenarios and reports](Scenarios-and-reports).

## 5. Compare

From the first change on, the title of the "Résultats" tab of the left panel is "scénario comparé au réseau actuel" (scenario compared with the current network) and it shows the difference under each figure.

1. Click the "Écart" tab of the map. It shows where car traffic changes compared with the current network: red streets gain cars, blue streets lose cars, light grey streets do not change. The closed street is dark grey.
2. Read the differences in the "Résultats" tab. A difference in red is a deterioration: a longer average travel time for any mode (Vélo and Camion included), or more delay or saturated links. A difference in blue is an improvement (shorter travel time, less delay or fewer saturated links). Differences in trips and kilometres stay grey, and a figure that does not move shows "sans changement" (no change).
3. The chart at the bottom shows two bars per hour: the current network in grey and the scenario in black.

To go back, click "Revenir au réseau actuel" (back to the current network) in the "Scénario" tab, or remove one change with the undo arrow at the right of its line, named "Annuler ce changement" (undo this change) on hover.

## 6. Produce the report

Open the "Résultats" tab, then click "Rapport" (report). The button stays inactive until the computation is finished. The report gives the assumptions, the scenario's changes, the hour-by-hour indicators, the comparison with the current network and the validation against counts. Without imported counts, the validation shows "Aucune validation : pas de comptage." (no validation: no counts). Close the report with the "Fermer" (close) button at the top or the Esc key. In the desktop application, it prints or saves to PDF, and each table exports to CSV.

## Next steps

- Save your work (desktop application): the "Enregistrer sous…" (save as) menu creates a `.trafficity` file. "Ouvrir un projet" (open a project) reads it back. A file with a value outside its limits or a broken element is refused with a message that names it; an unreadable detail, such as a bus timetable, is dropped. The save kept by the browser is repaired instead: a value outside its limits goes back to its default and only the faulty element is removed.
- Bring the model closer to reality: import counts, GTFS schedules or an Origin-Destination matrix from the "Données" tab ([Data](Data)).
- Understand a result: [The model](The-model) explains each step of the computation, and the "Hypothèses du modèle" (model assumptions) section, at the bottom of the "Données" tab, shows each value.
