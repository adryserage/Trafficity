[English version](Format-GTFS)

<!-- Comment Trafficity lit le fichier GTFS d'une société de transport : fichiers et colonnes requis, jour choisi, association des lignes d'autobus aux rues. -->

# Format GTFS

Le bouton « Fichier GTFS (.zip) » de la section « Horaires d'autobus (GTFS) » lit l'horaire publié par une société de transport au format GTFS (General Transit Feed Specification), sans conversion.

## Fichiers lus dans le zip

| Fichier | Obligatoire | Usage |
| --- | --- | --- |
| `routes.txt` | oui | numéro et nom de chaque ligne |
| `trips.txt` | oui | voyages de chaque ligne et leur service |
| `stop_times.txt` | oui | heures de passage aux arrêts |
| `stops.txt` | oui | position des arrêts |
| `calendar.txt` | non | jours de service |
| `calendar_dates.txt` | non | ajouts et retraits de jours (fériés) |

Il faut au moins l'un de `calendar.txt` ou `calendar_dates.txt`. S'il manque un fichier obligatoire, l'import est refusé et le message le nomme. Le zip est lu en continu : un gros `stop_times.txt` ne tient jamais en mémoire en entier.

## Colonnes obligatoires

| Fichier | Colonnes |
| --- | --- |
| `routes.txt` | `route_id` |
| `trips.txt` | `route_id`, `service_id`, `trip_id` |
| `stop_times.txt` | `trip_id`, `stop_sequence`, `stop_id`, et au moins l'une de `arrival_time` et `departure_time` |
| `stops.txt` | `stop_id`, `stop_lat`, `stop_lon` |
| `calendar.txt` | `service_id`, `monday` à `sunday`, `start_date`, `end_date` |
| `calendar_dates.txt` | `service_id`, `date`, `exception_type` |

S'il manque l'une de ces colonnes dans un fichier qui a au moins une rangée, l'import est refusé et le message nomme la colonne et le fichier. `stop_id` n'est pas exigé dans `stop_times.txt` quand ce fichier a `location_id` ou `location_group_id`.

## Le jour retenu

Trafficity calcule une journée de semaine type. Parmi les mardis et mercredis que couvre le GTFS, il retient la date dont l'ensemble des services en marche est le plus fréquent. Un jour férié retiré par `calendar_dates.txt` ou un service d'une autre saison forme un ensemble rare et n'est donc jamais choisi. À égalité, la date la plus tôt l'emporte.

Une rangée de `calendar.txt` dont `start_date` ou `end_date` n'est pas une vraie date écrite `AAAAMMJJ` est ignorée en entier : elle n'active aucun service et aucune de ses deux dates ne délimite la période de recherche. Les autres rangées, et les exceptions de `calendar_dates.txt`, s'appliquent quand même à son service.

Un service que `calendar_dates.txt` ajoute et retire à la même date ne roule pas ce jour-là.

Pour ce jour, chaque ligne reçoit ses passages par heure (moyenne de ses deux directions) et sa vitesse commerciale, tirée de l'horaire.

Certaines sociétés publient une ligne par sens sous le même numéro (`route_short_name`), comme la STL à Laval. Là où deux lignes de ce genre passent dans le même sens d'une rue, ce sens reçoit leur moyenne, heure par heure, au lieu de leur somme. Une rue parcourue par une seule des deux garde les passages de celle-ci. Il en va de même pour deux numéros lettrés du fichier, comme `34E` et `34O` (ou `34N` et `34S`), quand un même réseau d'OpenStreetMap a une ligne de chacun : ce sont les deux sens d'une même ligne. Quand un réseau a les deux paires, les quatre numéros partagent cette moyenne. Un `34` du fichier reste un numéro à part, et ses passages s'ajoutent. L'animation suit la même idée : un horaire montre ses autobus une seule fois, quel que soit le nombre de lignes OpenStreetMap qui le portent. Un horaire importé avant cette règle doit être importé de nouveau pour la suivre.

## Rangées écartées

Le résultat ne dépend pas de l'ordre des rangées.

- Un arrêt dont `stop_lat` n'est pas un nombre de −90 à 90, ou dont `stop_lon` n'est pas un nombre de −180 à 180, est écarté, comme si `stops.txt` ne le listait pas. Quand un `stop_id` se répète, la rangée de plus petite latitude, puis de plus petite longitude, donne l'arrêt.
- Une heure se lit sous la forme `H:MM:SS`, avec 1 à 3 chiffres pour l'heure (après minuit, l'heure dépasse 24). Toute autre forme n'est pas lue.
- Une rangée de `stop_times.txt` dont `stop_sequence` est vide ou n'est pas un entier de 0 ou plus ne compte pour aucune heure, aucun rythme ni aucune distance, mais sa ligne dessert quand même l'arrêt. Quand plusieurs rangées d'un voyage partagent un `stop_sequence`, une seule les représente : une rangée avec une heure d'abord, puis l'heure la plus tôt, puis le plus petit `stop_id`.
- Quand un `trip_id` se répète, le résultat est le même quel que soit l'ordre de ses rangées.

## Rattacher les lignes au secteur

- Une ligne du GTFS rejoint les lignes d'OpenStreetMap qui portent le même numéro. Le sens écrit après le numéro est ignoré : `44-N`, `100 S` et `12O` sont les lignes 44, 100 et 12. Un numéro que le fichier GTFS contient tel quel (`34E`) ne rejoint que sa propre ligne, sauf dans un cas : quand le fichier a `34E` sans `34O` ni `34` et qu'un même réseau d'OpenStreetMap a les lignes `34E` et `34O`, elles sont une seule ligne et tous ses sens reçoivent l'horaire de `34E` (de même pour `34O`, ou pour les lettres `N` et `S`). Quand le fichier a au moins deux de ces numéros lettrés (`34E` et `34O`) sans `34`, chacun garde sa ligne, et chaque autre sens (`34`, `34-N` ou une lettre absente du fichier) reçoit l'horaire de celui qui a le plus d'arrêts près de ses rues, le plus petit `route_id` en cas d'égalité. Le réseau est l'étiquette `network`, sinon `operator`. Quand deux lignes du GTFS ont le même numéro, elles se partagent ses sens selon leurs arrêts.
- Sinon, elle rejoint celle dont les rues passent près de la plupart de ses arrêts. Un arrêt compte comme sur le réseau à moins de 40 m d'une rue, et il faut 60 % des arrêts de la ligne près du réseau. Quand plusieurs ont autant d'arrêts près de leurs rues, celle dont le numéro de relation OpenStreetMap est le plus petit est choisie.
- Un rattachement par le numéro passe avant tout rattachement par les arrêts. Quand plusieurs lignes du GTFS veulent les mêmes lignes d'OpenStreetMap, celle qui a la plus grande part de ses arrêts près des rues de l'une d'elles l'emporte, puis celle de plus petit `route_id`. L'ordre des lignes dans `routes.txt` n'en décide pas. Quand le sens n'est pas écrit sur les lignes d'OpenStreetMap d'un numéro, la ligne gagnante les reçoit toutes.
- Une ligne qu'OpenStreetMap ne connaît pas devient une nouvelle ligne sur les rues de ses arrêts.
- Une ligne qui a moins de deux arrêts dans le secteur est listée comme non rattachée.

Le GTFS peut venir d'une autre société que celle du secteur : ses lignes sans arrêt dans le secteur sont simplement listées. Un secteur garde un seul horaire ; un nouvel import remplace le précédent, lignes créées et horaires préchargés compris.

## Horaires préchargés

Avec `VITE_GTFS_PRELOAD=1`, l'application demande les horaires de chaque case au serveur OpenStreetMap du projet, sans fichier ([Les données](fr-Les-donnees#horaires-préchargés)). Ce serveur lit les fichiers des sociétés comme le bouton « Fichier GTFS (.zip) », avec le même jour retenu, et ne garde de chaque ligne que ses arrêts dans la case. Un groupe de secteurs reçoit les horaires de toutes ses cases : chaque ligne une seule fois, avec ses arrêts de toutes les cases. Une ligne qui n'a qu'un arrêt dans chacune de deux cases n'est donc reliée que dans le groupe.

Une ligne d'OpenStreetMap dont la balise `network` ou `operator` nomme une société (`STM`, `RTC`, `RTL`, `STL`, `exo-Laurentides`…) ne reçoit que l'horaire de cette société. Quand la case a deux sociétés ou plus, une ligne sans ces balises ne rejoint un horaire que par les arrêts proches de ses rues, jamais par son numéro : la STM et le RTL ont des lignes de même numéro. Avec une seule société dans la case, les règles ci-dessus s'appliquent telles quelles.
