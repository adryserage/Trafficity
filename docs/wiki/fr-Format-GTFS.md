[English version](Format-GTFS)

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

Il faut au moins l'un de `calendar.txt` ou `calendar_dates.txt`. Il manque un fichier obligatoire : l'import est refusé et le message le nomme. Le zip est lu en continu : un gros `stop_times.txt` ne tient jamais en mémoire en entier.

## Le jour retenu

Trafficity calcule une journée de semaine type. Parmi les mardis et mercredis que couvre le GTFS, il retient la date dont l'ensemble des services en marche est le plus fréquent. Un jour férié retiré par `calendar_dates.txt` ou un service d'une autre saison forme un ensemble rare et n'est donc jamais choisi. À égalité, la date la plus tôt l'emporte.

Pour ce jour, chaque ligne reçoit ses passages par heure (moyenne de ses deux directions) et sa vitesse commerciale, tirée de l'horaire.

## Rattacher les lignes au secteur

- Une ligne du GTFS rejoint la ligne d'OpenStreetMap qui porte le même numéro.
- Sinon, elle rejoint celle dont les rues passent près de la plupart de ses arrêts. Un arrêt compte comme sur le réseau à moins de 40 m d'une rue, et il faut 60 % des arrêts de la ligne près du réseau.
- Une ligne qu'OpenStreetMap ne connaît pas devient une nouvelle ligne sur les rues de ses arrêts.
- Une ligne qui a moins de deux arrêts dans le secteur est listée comme non rattachée.

Le GTFS peut venir d'une autre société que celle du secteur : ses lignes sans arrêt dans le secteur sont simplement listées. Un secteur garde un seul horaire ; un nouvel import remplace le précédent, lignes créées comprises.
