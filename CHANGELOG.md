[Version française](CHANGELOG.fr.md)

# Changelog

Changes that users of Trafficity can see, version by version. Downloads are on the [releases page](https://github.com/adryserage/Trafficity/releases).

## Unreleased

### Added

- The guide is also on the [website](https://adryserage.github.io/Trafficity/en/guide/), in French and English. "À propos" has a link to it.

### Fixed

- In a browser without WebGL2, the application stays on screen and says why the map is missing. The page used to be empty.
- Cutting a street after moving one of its intersections puts the new intersection where you click. It used to land on the street's former line.
- With "Ajouter une rue", choosing the starting point twice no longer creates a road of no length, and a road ended by a double click stops where you click. It used to run past that point and back.
- When the vehicle paths cannot be read, the application removes the vehicles of the former calculation from the map and shows a message. They used to stay with no warning. The message says how to get the animation back and leaves as soon as another sector is shown, and the map shows no signal lights or simulated time meanwhile.
- With "Modifier le tracé", a double click outside the sector no longer ends the new shape without its last point: the points stay.
- Undoing a change during a calculation no longer freezes the animation. The vehicles come back with the result of the streets shown.
- A counts file saved by Excel in French keeps its accents. Street names used to lose them, and a file with a `véhicules` column was refused.
- The report's assumptions tell the approaches that yield from those that stop. The entries of a roundabout used to be listed as stops.
- A new sector takes the name of its two longest streets. It used to take those drawn with the most points.
- At a signal where two streets of the same class cross, only one has a green light at a time. Both used to have the main road's green together, which underestimated delays. The main road is now the one with the most lanes, and a street that changes class at the signal keeps the same green on both sides. Delays of existing sectors change.
- The card of a signal names the main road, and its effective green takes the protected left turn into account.
- Changing the speed, lanes, direction, name, bike lane or shape of a street that was cut no longer resets the other half. A second move of an intersection no longer shifts the cuts made since the first.
- Without the car-following model, a vehicle no longer stops for an instant when the one ahead turns onto the next street.

### Changed

- The traffic calculation takes about 15% less processor time and gives the same results.

## 0.3.0 (2026-12-28)

### Added

- The application can be used with the keyboard alone: choose a square, a street or an intersection at the centre of the map, draw a street, move an intersection, change the view and the hour. The "Rues et intersections" list opens the card of a street or an intersection by name.

### Changed

- On a wide screen, the card of a street or an intersection opens beside the map, and the chosen street stays in view.
- The load of the streets stands out on the map of a sector. Buildings are neutral and take the colour of their kind when you zoom in, direction arrows show on the street you hover or select, and cycle lanes and tracks fade outside the "Vélos" tab.
- In the left panel, a yellow button shows the next step: import the square, add a street, then open the report. Buttons of lesser weight, such as "Annuler" and "À propos", lose their border.
- The interface uses five text sizes, and yellow only marks the selection and the main action. The application and the landing page share the same colours and the same sign before the name. `DESIGN.md` describes the whole.
- The left panel is split into four tabs: "Secteur" (sector), "Scénario" (scenario), "Résultats" (results) and "Données" (data). Picking a square on the map opens "Secteur", and taking a tool opens "Scénario". The model assumptions and the driving of vehicles are at the bottom of "Données".
- The file formats and the list of bus lines are folded and open on demand.

### Fixed

- The card of a street, the colour of the streets and the volume over capacity (v/c) of the approaches now count trucks, like the traffic calculation. Some streets change colour, and an approach loaded above its capacity by its trucks goes to level F.
- Removing a signal or the last stop sign of an intersection with the keyboard keeps the focus in its card.

## 0.2.0 (2026-12-26)

### Added

- Every count now shows its source, its date and a confidence level: in its popup on the map, in the "Comptages réels" section and in the report. The confidence comes from the source, the method and the age of the count, and every value of the rule can be changed in "Hypothèses du modèle". It changes neither the traffic calculation nor the demand calibration. A CSV file of counts can now give a date (`AAAA` or `AAAA-MM-JJ`).
- "Signaler une erreur de réseau", on the card of a street or an intersection, copies your description and opens an OpenStreetMap note at that spot. Nothing is sent until you send the note there.

### Fixed

- The header of the report no longer says "Aucun comptage" when the sector has counts without a date: it says "date inconnue", next to the known years if there are any.
- In the desktop application, the four links to the bus timetable download pages (STM, RTC, Données Québec and STL) now open in the browser.
- The label of the import buttons stays next to its icon.
- In the animation, the number of buses shown for a line no longer depends on the order of its streets in the data.

## 0.1.8 (2026-12-25)

### Changed

- The Windows, macOS and Linux installers are published again, for the first time since 0.1.2. They bring the changes of versions 0.1.3 to 0.1.7, which came out as source code and in the web demo only.
- Development now happens in this repository: an accepted pull request is merged into `main` and ships with the next version.

## 0.1.7 (2026-12-10)

### Changed

- In the public README, the views badge sits under the title and the chart moves to a last "Visits" section. The chart now draws the cumulative total of views as a sketch-style curve, with English labels in the English README.

## 0.1.6 (2026-12-10)

### Added

- The README of the public repository shows the number of views of the web demo and a chart of views per day, read from OpenPanel and updated within an hour.

## 0.1.5 (2026-12-10)

### Changed

- The README of the public repository shows three screenshots of the application and a link to the web demo.

## 0.1.4 (2026-12-10)

### Added

- The web demo counts its visits with OpenPanel, without cookies: one page view per load, with the page address, its title and the site the visitor came from. Nothing is sent when the browser asks not to be tracked (Global Privacy Control or Do Not Track), and the desktop application sends nothing.

### Changed

- The "Simuler tous les secteurs" button, at the bottom of the sector list and off screen once there are a few sectors, is now "Recalculer tous les secteurs" in the project bar, next to "Tout réinitialiser". It shows from two sectors and computes each sector whose results are missing or out of date.

## 0.1.3 (2026-12-10)

### Changed

- Pedestrian crossings now look as they do on the street: white bars painted across the roadway, parallel to the traffic, shown from zoom 17. A crossing that no street carries stays a white dot with a black outline. The model still does not use crossings.

### Fixed

- At a junction of two divided roads, where OpenStreetMap puts a traffic light on each of the four crossings, a car now stops at one light instead of two. The short links inside the junction, 30 m or less between two of its lights, no longer add signal delay or cut capacity. The map shows one light per approach, at the curb, and in the animation the four lights change together.
- In the animation, a car stopped by a red light or a stop sign now waits before the street it crosses, not in the middle of the junction. A car already in the junction when the light turns red clears it.
- Preloaded bus timetables: two agencies running a line with the same number, such as STM 44 and RTL 44, now add up on a street they share. They used to get the average of their frequencies, so the street got too few buses. Preloading stays off by default.

## 0.1.2 (2026-12-08)

### New

- Montréal counts now give observed volumes for each turning movement, compared with the model's movements of the same name. In the Montréal agglomeration, movements are named on the street grid, turned 57° from north, as on the City's count sheets: a car going straight to the grid's east is `EBT`. The intersection card and the report use these codes and say so. Counts already imported stay as they are until you import them again.
- Bus timetables from the project's server, off by default and turned on only in a build made for it: importing a sector or a group then fetches the bus timetables of each square, agency by agency (STM, RTC, RTL, STL and exo), names each agency in the panel and the report, and the "Retirer les horaires préchargés" button removes them. Without it, the app asks for nothing and gives the same results.
- Intersection capacity settings: a warning appears under a movement whose critical gap is less than half its follow-up time, because stop capacity then rises with the traffic to cross. Values and results stay the same.

### Changed

- A sector group now holds up to 10 squares instead of 4.
- The desktop app now imports OpenStreetMap data through the project's server, with the public Overpass servers as a fallback. Before, it asked the busy public servers alone and often showed "Les serveurs OpenStreetMap ne répondent pas pour le moment". The app sends one request at a time, the sector you asked for before its neighbours, and when a server is busy it tries again after 10, 30 then 60 seconds, showing "Serveur OpenStreetMap occupé, nouvel essai dans N s".
- Right turn on red now follows the boundary of the Montréal agglomeration from OpenStreetMap. It is forbidden by default in Verdun, Pointe-Saint-Charles, L'Île-des-Sœurs and Montréal-Nord, which fell outside the old outline, and allowed in Pont-Viau, in Laval. A rule set on an intersection still comes first.
- "Simuler tous les secteurs" now runs one computation at a time and reads each sector when its turn comes, so a sector removed meanwhile is skipped. Clicking it during a computation no longer computes the same sector twice, hides its progress bar too early or brings back the scenario of a change already removed.
- GTFS import now measures the distance from a stop to the street line itself. A stop in the middle of a long straight street is no longer taken as off the network and goes to the nearest street, and matching the stops is about 18 times faster on a large Montréal sector. Sectors already imported stay as they are until you import the GTFS file again.
- GTFS import keeps only bus lines: the metro, train and shared taxi lines of the file are left out.
- With the signal or stop sign tool on, the map now shows the possible spots in a few milliseconds. On a 3 km sector in Montréal, each change used to take more than 3 seconds.
- Importing a large sector is faster: pedestrian crossings, traffic calming devices and level crossings are tied to their streets much more quickly, with the same results.

### Fixed

- Importing a sector no longer depends on the order of the OpenStreetMap answer to place stop signs, yield signs and traffic lights. When two intersections are equally near, the control goes to the westernmost, then the southernmost. When two approaches are equally near a sign, it goes to a street that brings cars to the intersection, so a sign is no longer lost on a one-way street leading away from it. Sectors already imported keep their controls until you import them again.
- Buses are no longer counted twice where a GTFS file has two lettered lines such as `34E` and `34O` that are the two directions of one line, meaning one OpenStreetMap network has both. A street both run on now gets their average in each direction instead of their sum, which also changes the traffic computed there, and the animation follows. For a sector imported with version 0.1.1 or earlier, import the GTFS file again.
- GTFS import: when the file has two lettered lines such as `34E` and `34O` but no `34`, the other bus lines of the same number in that OpenStreetMap network (`34`, `34-N`) now get one of the two schedules, picked by their stops, instead of the default frequency. Import the GTFS file again to fix a sector.
- GTFS import: when the file has line `34E` but neither `34O` nor `34`, and the same OpenStreetMap network has bus lines `34E` and `34O`, all directions of the line now get the schedule. Before, `34O` kept the default frequency, so a street used by both counted the schedule and the default. Import the GTFS file again to fix a sector.
- Without a GTFS file, buses are no longer counted twice on a two-way street when OpenStreetMap describes a line with one relation per direction (`1` and `1`, `107-N` and `107-S`): each direction of the street now gets the default frequency once, which also changes the traffic computed there, and the animation no longer shows the line's buses twice. Sectors already imported stay as they are until you import them again.
- When several GTFS lines want the same OpenStreetMap bus line, their order in `routes.txt` no longer decides which one gets it. A match by number comes first, then the largest share of stops near its streets, then the lowest `route_id`. Sectors already imported stay as they are until you import the GTFS file again.
- The traffic animation no longer shows about twice as many buses when one GTFS schedule is carried by two OpenStreetMap lines, usually one per direction. Two lines of the same number that run on the same streets now show the buses of a single line at their average frequency. Computed traffic is unchanged.
- Importing a sector: sidewalks, stairs, service lanes and private or closed roads no longer split the streets they touch. A newly imported street has fewer, longer pieces, so a traffic calming device now slows a longer stretch and simulation results can change slightly. Sectors already saved stay as they are until they are imported again.
- When a GTFS line is matched by its stops and several OpenStreetMap bus lines have as many of them near their streets, the order of the OpenStreetMap data no longer decides which one gets the timetable: the lowest relation number is chosen. Sectors already imported stay as they are until you import the GTFS file again.
- Buses are no longer counted twice where a GTFS file publishes one line per direction under the same number, as the STL does in Laval. A street both lines run on now gets their average in each direction instead of their sum, which also changes the traffic computed there. A schedule already imported stays as it is until you import it again.
- A GTFS import now matches the OpenStreetMap bus lines whose number carries the direction (`44-N`, `100 S`, `12O`), as in Montréal, Laval and on exo. Before, those lines kept the default frequency and a second line was created on the same streets, so buses were counted twice. Import the GTFS file again to fix a sector.
- Importing Montreal counts no longer splits one count in two when spaces surround its reference (`Id_Reference`) or its date (`Date`) on some rows only, which could leave hours empty. Those spaces also no longer change which of two counts of the same day is kept. Counts already imported stay as they are until you import them again.
- In the report's CSV files, a text that starts with `=`, `+`, `-`, `@`, a tab or a line break, such as a street name or a counting site name, is now preceded by an apostrophe, so that Excel does not read it as a formula. Numbers are written as before.
- An OpenStreetMap way with fewer than two distinct points, a mapping mistake, no longer cuts in two the street that runs through its point. A traffic calming device covers the whole piece again. Sectors already imported keep the cut until you import them again.
- Importing Montreal counts no longer makes two sites for one intersection when spaces surround its identifier (`Id_Intersection`) on some rows only, for example in a file edited by hand. Counts already imported stay as they are until you import them again.
- When a Montréal counts file places one intersection at several positions, on both sides of the edge of the loaded area, the site is now kept or left out as a whole, according to its position (the westernmost, then the southernmost, of its latest count). Before, only the rows inside the area were read, which could leave hours empty or bring back an older count. Counts already imported stay as they are until you import them again.
- Opening a project whose bus line created from a GTFS file cannot be read now lowers the number of lines shown as created from the stops. Before, the line was removed but still counted. A project already saved that way is corrected when you open it.
- Opening a project in which a bus line linked to OpenStreetMap by a GTFS file, or its timetable, cannot be read now lowers the number of lines shown as linked. Before, it was removed but still counted. A project already saved that way is corrected when you open it.
- In a Montréal counts file where one count gives an intersection several names or positions, the order of the rows no longer picks which one the site gets: the first name in character order (blank names aside) and the westernmost position, then the southernmost. Counts already imported stay as they are until you import them again.
- Importing counts, from a CSV file or from Montreal data, now ignores a row whose latitude is outside -90 to 90 or whose longitude is outside -180 to 180. Before, a CSV file could add a location at an impossible position to the sector. Counts already imported stay as they are.
- Importing Montreal counts no longer drops the newest count when the file holds a date that is not written `YYYY-MM-DD`, for example `31/12/2020` or `n/d`. Such a date is now treated like an empty one: the count is kept without a year and comes after any dated count of the same intersection. Spaces around a date are ignored. Counts already imported stay as they are until you import them again.
- When the unreadable timetable of a bus line created by a GTFS import is dropped before the sector context arrives, the other routes of the GTFS feed keep theirs. Before, a route waiting for the context could lose its timetable to a route further down the feed. A project already saved after the timetable was dropped is fixed too, as long as its context has not arrived.
- A huge number of buses per hour, typed in the settings or written in a project file or in the browser save, no longer gives infinite bus volumes. An hour now holds at most 1,000,000 buses. A project file whose setting is above that is refused, and the browser save goes back to the default. A line whose timetable is above that takes the default frequency. An extreme scheduled pace or frequency also no longer gives an infinite average transit time.
- A street vertex or junction very far from the sector, for example at 0, 0 in a project file, no longer freezes the calculation.
- Importing Montreal counts now ignores a row whose vehicle class (`Code_Banque`) is unknown, empty or missing. Before, such a row could complete an hour that had only three quarter hours of data, or make a newer count replace a complete older one. Counts already imported stay as they are until you import them again.
- A damaged bus line in a project file or in the browser save no longer makes the calculation, the transit panel or the GTFS import fail. An unreadable line or a repeated identifier is dropped, and an unreadable number or name is repaired.
- In the model assumptions, renaming a `landuse` row to a whole number such as `12` no longer moves it to the top of the list. That name is now refused and the field goes back to the old one.
- In a Montréal counts file, the order of the rows no longer picks an intersection's figures when one count id carries two dates or two intersections, or when two counts share an intersection and a date. The former are kept apart; in the latter case, the one with the highest id is kept.
- A pedestrian crossing mapped on a junction is now tied to the same street piece whatever the order of the OpenStreetMap response: the one whose OpenStreetMap way has the smallest identifier. The nearest street shown in its tooltip no longer depends on that order. Already imported sectors keep their attachment until they are imported again.
- A `.trafficity` file saved by version 0.1.0 or 0.1.1 with a negative count opens: that hour is read as not counted.
- Such a count kept in the browser save is also read as not counted when the project is reopened. Before, it could show "GEH NaN" and skew the calibration.
- When several traffic calming devices are mapped on the same piece of street, it now keeps the slowest one at the default speeds (the speed hump first), whatever the order of the OpenStreetMap response. Before, a sector and a sector group could keep different devices. Sectors already imported keep their device until you import them again.
- A project file or a browser save where the timetable of a bus line is unreadable or negative now opens without making the transit panel or the calculation fail. That line takes the model's default frequency, and importing the GTFS file again brings its timetable back.
- An intersection with no readable longitude or latitude, in a project file or in the browser save, no longer gives wrong or missing street lengths or makes the report fail. It keeps its place in the list and takes the position where a street ending there stops, or else the centre of the sector.
- A traffic calming device or level crossing mapped right on a junction now goes to the same piece of street whatever the order of the OpenStreetMap response: the one whose OpenStreetMap way has the smallest identifier. Sectors already imported keep their placement until you import them again.
- A negative cycling speed no longer makes cyclists appear, and extreme mode choice assumptions no longer make trips vanish or give unreadable totals. Cycling speed now goes from 1 to 100 km/h, the weight of a minute from 0 to 100, mode preferences from -1,000 to 1,000, the car equivalent of a truck from 1 to 100, and the walk to a stop can no longer be negative. A file outside these limits is refused.
- A building or place whose position is very far from the streets, in a project file or in the browser save, no longer freezes the calculation.
- Removing a building no longer removes another one with the same identifier. A project file that repeats a building identifier within a sector or a group is now refused; in the browser save, only the first of those buildings is kept.
- A point tagged `traffic_calming=no` in OpenStreetMap, such as a pedestrian crossing, no longer slows the street as a calming device would. Sectors already imported keep that device until you import them again.
- A street name that is not text, in a project file or in the browser save, no longer breaks the map tips or the inspector. The street is treated as unnamed.
- A damaged pedestrian crossing in a project file or in the browser save no longer makes the crossings map layer or its summary fail. An unreadable crossing is dropped and other unreadable details are repaired. A crossing type such as `constructor` is now shown as written.
- Bus lanes written in a project file or in the browser save on a street closed to cars, such as a cycle path, or with an unreadable count, are now removed. The inspector no longer announces a reserved bus lane there.
- Importing a sector no longer counts twice a point that OpenStreetMap returns more than once, such as a shop that also has `amenity=`, a bus stop with a shelter or a raised pedestrian crossing. A shop mapped as a car park or a bike rental station no longer adds an activity point as well. Sectors already imported keep their duplicates until you import them again.
- A project file whose street has a missing end or shape no longer opens only to make the calculation fail: it is refused. Signals, stop signs, turn bans and right-on-red rules that name an intersection or a street the network does not have are removed. In the project saved in the browser, a street with a missing end stays in its place without traffic, and a street with no shape is drawn straight.
- A project file or a browser save whose network has no readable import date no longer makes the study report fail or show a false date such as 1969-12-31. The date is left empty.
- In the animation, a bus line whose streets are not connected to each other, or are one-way streets that face each other or lead away from each other, now shows buses.
- Damaged on-street parking in a project file or in the browser save no longer counts as parked cars, which lowered capacity when the HCM adjustments are on. Parking without two readable sides is removed; with two readable sides and an unreadable source, the sides are kept and marked as the default.
- A near-zero lane count in a project file or in the browser save no longer gives infinite or unreadable travel times and delays. The calculation counts at least 0.001 lane for an open direction.
- A damaged lane width in a project file or in the browser save no longer gives wrong, negative or missing capacities and delays when the HCM adjustments are on. A width outside 2.4 to 4.8 m is removed.
- A GTFS `calendar.txt` row with an empty or unreadable start or end date is now ignored. Before, its service could run with no limit on that side and change the typical day.
- In a sector group, a change to a street piece of no length, left by a cut at the end of a piece, no longer moves to another piece without a warning. When the group cannot tell which piece it is, the change is not carried over and a warning names it.
- In the animation, a bus line whose OpenStreetMap route also follows a cycle path no longer loses its buses.
- A sector group now reopens when a lane count change from one of its sectors goes beyond what the group's streets allow. That change is not carried over, and the group lists it in its warnings.
- In a sector group, a change that does nothing in its sector, because the street or intersection it names was undone, is no longer carried over: the group warnings list it. A signal undone this way could come back in the group.
- A damaged building in a project file or in the browser save no longer makes the calculation fail or silently changes the volumes. A file with a building that has no readable identifier or position is refused; in the browser save, that building is dropped. Other unreadable details are repaired.
- In a sector group, a corrected car park capacity can no longer move to another car park with the same OpenStreetMap identifier and the same center. Trafficity now keeps whether a car park is a point or an area in OpenStreetMap, and carries the correction only to the same one. Otherwise a warning names it. Sectors imported before this version do not have that detail: when several car parks share both, the correction is not carried and a warning names it.
- A GTFS whose service identifiers contain `|` can no longer give the wrong typical day: two different sets of services are now always counted apart.
- A GTFS with an empty or unreadable date in its calendar is no longer refused for that reason alone and no longer freezes the import: only real dates in the `YYYYMMDD` form set the period searched for the typical day. A service that ends on December 31, 9999 no longer freezes it either.
- In the off-street parking panel, changing a capacity now changes only that car park. Before, another car park with the same OpenStreetMap identifier changed too.
- A negative or unreadable lane count, or an out of range signal timing, in the street network of a project file or of the browser save no longer reaches the calculation. The lane count is set to 0 and the timing goes back to its default.
- A bus line drawn on cycle paths no longer gives public transit access to the places near them. A line now serves a place only from the streets where its buses run.
- In a sector group, a stop sign change whose list of yield approaches is `null` in the project file is now carried over, instead of being listed as left out.
- A very long sector or street name no longer cuts off a sector group warning: the names are shortened, and the warning still says what is not carried into the group.
- A project file whose lane count or signal timing change is outside what the app can set is now refused. In the project saved in the browser, that change is dropped, and a new road goes back to 1 lane.
- A huge number of levels in OpenStreetMap no longer gives infinite or unreadable volumes. The demand now counts at most 10,000,000 m² of floor area per building, a model assumption you can change.
- A building with an unreadable or negative floor area in a project file or in the browser save no longer gives wrong volumes. Its floor area is set to 0 m², as its details panel shows.
- A zone rhythm packed into hours when next to nobody travels no longer gives infinite or unreadable volumes or an empty animation.
- A project file whose change is missing a field or holds a wrong value in it is now refused, instead of making the calculation fail. In the project saved in the browser, only that change is dropped.
- The off-street parking note now agrees with its numbers: it reads “1 stationnement” and “1 place” instead of the plural.
- A very large attraction weight or place rhythm no longer gives infinite or unreadable volumes. An attraction weight now goes up to 1,000,000: a file above that is refused.
- An off-street path change is now named as such in the list of changes and in the study report. Before, it was written as a separated track.
- When imported before a sector's context, the timetable of a bus route with no stop near a street now joins the OpenStreetMap line with the same number once the context arrives.
- A `.trafficity` file or a browser save with unreadable timetable information now opens: that information is dropped, and importing the GTFS file again brings it back.
- An off-street car park with an unreadable capacity in a project file or in the browser save no longer gives a wrong total of spaces. The capacity is rounded, or set to 0 and marked as estimated. A file whose car park list cannot be read is refused.
- A very strong distance decay no longer makes the trips between zones disappear: they go to the nearest destinations.
- A GTFS that repeats a stop or trip identifier now gives the same result whatever the order of its rows.
- On GTFS import, an OpenStreetMap bus line drawn on cycle paths only no longer takes the timetable of the line with the same number: its buses run on the streets near their stops.
- A sector group warning about a car park capacity now reads “0 place” and “1 place” instead of the plural.
- An off-street car park with unreadable information in a project file or in the browser save no longer makes the parking panel or the sector group fail. A file whose car park has no readable identifier or position is refused; in the browser save, only that car park is dropped.
- The animation now shows through traffic, which enters the sector and leaves it again, and follows the calibration factors from the counts.
- A GTFS that lists a service as both added and removed on the same date now gives the same result whatever the order of its rows: the service does not run that day.
- A GTFS without the `route_id` column in `routes.txt` or `trips.txt` is now refused with a message. A GTFS with only one of the two route name columns no longer loses, when the project is reopened, the timetables waiting for the sector context.
- A GTFS file that lacks a column needed to read it is now refused with a message naming the column and the file. Before, the import could give wrong timetables or no line at all, without saying why.
- A street with an absurd number of lanes, from a project file or OpenStreetMap, no longer gets an infinite capacity.
- In a damaged project file or browser save, street identifiers that do not match their position in the list are now renumbered. A file with a street entry that cannot be read at all is refused with a message.
- Montréal counts: a mode (cars, trucks, bikes or buses) without a row in one of the four quarter hours of an hour now has no value for that hour, instead of a partial total or 0. Pedestrian rows no longer complete a quarter hour. Import the counts again to apply this to counts already imported.
- In a low window, the view buttons stay inside the map and can be clicked: the open legend shrinks and scrolls when space runs out. Below 860 px of height, the map keeps at least 400 px.
- Reopening the project during a computation no longer hides the "Simulation de la journée" progress bar until the computation ends.
- Reopening the project while a scenario computes no longer leaves the sector with a scenario and no reference result.
- When a sector's reference is computed again, or the computation of a scenario fails, the old scenario no longer stays on screen next to the new reference. Going back to changes already computed now clears the computation error.
- During "Simuler tous les secteurs" or a calibration, removing a grouped sector, or a save or opening that fails, no longer re-enables the button while the loop still runs. The notice or message now waits for the end and then shows, in order.
- Opening a project during a calibration, an import or another long task is now refused, and the button is disabled. Before, the task wrote into the opened project, and a sector on the same square could get the data of the old one.
- Signal plans now go to the sector or group that was active when you chose the file, as their notice says, even if you switch while the file is read. If that sector or group was removed meanwhile, nothing is written and a message says so.
- Reading a GTFS file while a sector's context loads no longer erases the buildings, stops and bus lines that arrive meanwhile.
- GTFS timetables imported before a sector's context arrives, after "Réessayer" or a slow context, are no longer lost when it arrives. Lines known to OpenStreetMap take their timetables without duplicates, the others stay created, and the panel counts them again.
- Loading counts now replaces a counting site with the same id that came from another source. A sector no longer ends up with two sites under one id after a hand-edited `.trafficity` file.
- Importing Montreal counts now ignores a row it cannot read in full: an empty or fractional hour (`Heure`), a minute (`Minute`) other than 0, 15, 30 or 45, a row cut before its date, its movements or its identifiers, and a row with an empty intersection identifier (`Id_Intersection`). Before, such a row could make the whole import fail, complete an hour with zeros, or create a site named `montreal:` or `montreal:undefined`. An hour with two rows for the same quarter hour and vehicle class is no longer published, where the rows used to be added up. Counts already imported stay as they are until you import them again.
- In Montreal counts, a movement cell that is negative, infinite or larger than 9,007,199,254,740,991 now counts as 0, like an empty cell, and the other movements of the row stay counted. Before, a site could show -20 cars, or an infinite total and GEH. Counts already imported stay as they are until you import them again.
- Importing a counts CSV file now ignores a row with a negative number of vehicles or a number larger than 9,007,199,254,740,991, which skewed totals, the GEH and the calibration factors. A community counts file with such a number is refused, naming the file and the field. An empty counts file now gets the message that lists the expected columns, instead of an unexplained error.
- Quebec Ministry of Transportation traffic volumes (AADT): a section that comes twice in the Ministry's answer now counts once, with the lines of both copies. A section with no points no longer makes the whole loading fail, two sections without their own identifier are no longer merged into one site, and an AADT larger than 9,007,199,254,740,991 is ignored, so another year of the section is tried.
- When two Quebec Ministry of Transportation sections are equally near a sector entrance, the AADT kept no longer depends on the order of the Ministry's answer: the most recent section comes first, then the highest AADT, then the first identifier, and the report names it.
- Very large traffic volumes, for example from a huge but accepted AADT, no longer give infinite or unreadable travel times, delays or car delay in the statistics and the report. At a signal without a protected phase, a left turn with no turning cars no longer gets an unreadable delay when the opposing flow leaves no gap.
- Opening a `.trafficity` file now refuses an absurd AADT or a negative count, a counting site whose name, source, position, year or origin cannot be read, a number too large to write, such as `1e999`, and a file nested more than 64 levels deep. Before, the file opened, then the simulation gave 0 cars, the map or the report failed, or the project could no longer be saved. The counting site tooltip no longer shows "+Infinity %" when the gap cannot be computed.
- A project file whose HCM settings, level crossing delay or demand assumptions lie outside what the panels allow is now refused, with the name of the setting. In the browser save, that setting goes back to its default. The level crossing delay now stops at 3,600 s, a level crossing count that cannot be used counts as 0, and trips per 100 m² of housing, the edge traffic multiplier and the ramp share of edge traffic go from 0 to 1,000,000, in the panel too. Before, these values could give negative or infinite capacities, volumes and travel times.
- A street speed outside 5 to 130 km/h, from OpenStreetMap (`maxspeed=0` or a huge number) or from a project file or the browser save, now takes the default speed of its street class, instead of giving infinite, zero or unreadable travel times. A project file with a speed change or a calmed street speed that cannot be used is refused with a message; in the browser save, that change is removed or set back to the default. A street already saved with such a speed is corrected when the project opens.
- A project file with an unknown street class or cycle facility no longer opens only to make the calculation fail. A street piece of unknown class becomes an unclassified street, and an unknown cycle facility is dropped, except on a cycle path. A new road or a change with an unknown value makes the file refused with a message naming the sector or group. In the browser save, such a new road becomes residential and such a change is removed.
- Car lanes or a direction change written in a project file on a cycle path are now ignored: the path keeps no car lane and no turn lane. A bus line no longer goes along it, which could leave the animation without its buses, and the path no longer counts as an intersection approach.
- Removing or renaming a default `landuse` row in the model assumptions, then saving, no longer gives a `.trafficity` file that the app refuses to open. A file with a `landuse` row of unknown type is refused with the name of the row, and the browser save repairs such a row at start-up.
- OpenStreetMap tags and file values that match a built-in name, such as `highway=constructor` or `parking=toString`, are now read like any other unknown value. Before, they could create a street with no speed, make the network impossible to save, accept a wrong community counts file, make a Montreal counts import fail or give an unreadable attraction. In the model assumptions, a `landuse` row can now be renamed `constructor`; the field used to go back to the old name without a message.
- A huge `building:levels` or `parking:levels` in OpenStreetMap, such as `1e308`, no longer gives an infinite floor area or parking capacity: the tag is read as unreadable, so the building takes 2 levels if residential and 1 otherwise, and the car park 2 levels. The off-street parking panel no longer shows "∞ places" when the capacities add up past the largest number. Sectors already imported stay as they are until you import them again.
- Adding an intersection on a street no longer counts its level crossing delay again on each new piece, and no longer turns a yield sign at the end of that street into a stop sign.
- An hourly profile with all 24 weights at 0, or with very large weights, no longer gives unreadable or zero hourly shares, and the animation no longer shows vehicles that the results do not have. At an hour whose weight is 0, the animation now shows the buses and the origin-destination matrix trips that the results count, and no mode that the results give nothing to.
- On the map, a point left without any street by the import can no longer be selected like an intersection, a signal without a street is no longer drawn, and a sector group no longer carries a change over to such a point. A newly imported sector no longer marks a sector entrance on a node with no street open to cars.
- Importing a sector no longer drops a short street that touches the sector edge at an OpenStreetMap node lying right on the edge, nor a piece shorter than 0.5 m between two nodes, which could cut a street off from the rest of the network. Sectors already imported stay as they are until you import them again.
- In a sector group, the first sector that sets a value on a street piece now keeps it. A change or a cut from another sector, or from another piece of the same sector's street, is not carried over, and a warning under "Avis sur le groupe actif" names the first sector. Before, the later value replaced it without a warning, for example 40 km/h everywhere after 20 km/h on one piece and 40 km/h on the other.
- GTFS import: an unreadable stop position, an hour with more than three digits, `stop_times.txt` rows out of order and a `stop_sequence` that is repeated, empty or unreadable no longer change a line's scheduled pace or passing times, or make the line disappear. A stop without a readable position is treated as missing, and the pace is measured from the first to the last stop with a position. Import the GTFS file again to fix a sector.
- A GTFS whose `routes.txt` repeats a `route_id` no longer creates a second line that counts its buses twice: the first row is kept. Import the GTFS file again to fix a sector.
- A bus line created from GTFS stops no longer lands on a cycle path, where its buses ran nowhere. Stops now attach only to streets open to cars, for created lines and for matching with OpenStreetMap lines. Import the GTFS file again to fix a sector.
- When the computer's clock goes back, an OpenStreetMap square kept in the app's cache is downloaded again, instead of being served past its validity.

## 0.1.1 (2026-12-07)

### New

- Sector groups: Ctrl + click (Cmd + click on macOS) joins 2 to 4 neighbouring imported sectors into one study, simulated as a single network. See [Sector groups](https://github.com/adryserage/Trafficity/wiki/Sector-groups) in the wiki.

### Fixed

- Choosing another sector while a computation runs now computes the sector you chose. Before, it stayed without results.
- A parking correction made on the second half of a split street is now saved.
- The hours timeline and the view buttons no longer hide the bottom of the framed sector.
- In the report, community counts from the second one onwards no longer spill into the label column.
- A counting site that appears twice with the same id (in a `.trafficity` file or a Quebec Ministry of Transportation count file) is kept once.
- Faster computation for sectors with parts of the network cut off from the main grid.

## 0.1.0 (2026-12-07)

First public version.

- Web demo and desktop application for Windows, macOS (Apple Silicon) and Linux. The installed application updates itself.
- Import of a 1 km sector from OpenStreetMap and simulation of a weekday, hour by hour, for cars, bicycles, buses and trucks.
- Scenarios (closures, directions, signals, bike lanes) compared with the current network, with a printable report.
- Comparison with the published counts of the City of Montréal and the Quebec Ministry of Transportation.
