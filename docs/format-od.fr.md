[English version](format-od.md)

# Format des matrices Origine-Destination

Trafficity lit une matrice Origine-Destination dans un fichier JSON encodé en UTF-8, de 20 Mo au plus. On l'importe depuis le panneau « Matrice Origine-Destination » du secteur actif. Trafficity ne télécharge aucune enquête : le fichier est converti dans ce format avant l'import.

## Exemple

```json
{
  "format": "trafficity-od",
  "version": 1,
  "source": "Enquête Origine-Destination, région de Québec",
  "year": 2023,
  "zones": [
    { "id": "101", "ring": [[-71.23, 46.80], [-71.21, 46.80], [-71.21, 46.81], [-71.23, 46.81], [-71.23, 46.80]] },
    { "id": "102", "ring": [[-71.21, 46.80], [-71.19, 46.80], [-71.19, 46.81], [-71.21, 46.81], [-71.21, 46.80]] }
  ],
  "rows": [
    { "origin": "101", "destination": "102", "hour": 7, "purpose": "travail", "mode": "carDriver", "trips": 42.5 },
    { "origin": "102", "destination": "101", "hour": 16, "purpose": "retour au domicile", "mode": "transit", "trips": 12 }
  ]
}
```

## Champs

| Champ | Contenu |
| --- | --- |
| `format` | toujours `"trafficity-od"` |
| `version` | `1` |
| `source` | nom de l'enquête, affiché dans l'interface (200 caractères au plus) |
| `year` | année de l'enquête, nombre entier |
| `zones` | de 1 à 5 000 zones |
| `rows` | de 1 à 500 000 lignes |

Chaque zone :

- `id` : identifiant texte, unique dans le fichier, de 200 caractères au plus. C'est en général le numéro de secteur de l'enquête ; il sert seulement à relier les lignes aux zones.
- `ring` : contour de la zone, une liste de points `[longitude, latitude]` en WGS84 (EPSG:4326). Au moins 4 points, le dernier égal au premier. Un seul contour par zone, sans trou.

Chaque ligne :

- `origin` et `destination` : identifiants de zones de la liste `zones`.
- `hour` : heure de départ, entier de 0 à 23.
- `purpose` : motif, texte de 200 caractères au plus (par exemple `travail`, `études`, `retour au domicile`). Il est affiché dans l'interface et n'entre pas dans le calcul.
- `mode` : `carDriver` (conducteur), `carPassenger` (passager d'une auto), `transit` (transport collectif), `bike` (vélo), `walk` (marche) ou `other` (autre mode).
- `trips` : personnes qui font ce déplacement un jour de semaine, nombre positif ou nul. Les décimales sont permises, pour les déplacements pondérés d'une enquête.

Plusieurs lignes pour la même paire de zones, à la même heure, s'additionnent. Les clés absentes de ce tableau sont ignorées.

## Fichiers refusés

Le fichier est refusé, et le projet reste tel quel, quand il n'est pas du JSON, quand `format` ou `version` ne correspondent pas, quand un champ manque ou sort des bornes ci-dessus, quand une ligne nomme une zone absente de la liste ou quand deux zones ont le même identifiant. Le message donne le numéro de la zone ou de la ligne en cause.

## Ce que le projet garde

À l'import, la matrice est découpée au secteur. Trafficity garde :

- les zones dont le rectangle englobant touche le secteur ;
- les lignes dont une extrémité au moins est dans ces zones ; quand l'autre extrémité est dehors, seules les lignes `carDriver` restent ;
- les zones nommées par ces lignes.

Les déplacements des lignes retirées qui ont un bout dans une zone gardée sont notés par zone (champ `dropped` du projet) : le panneau les compte dans le total écarté.

La matrice découpée est enregistrée avec le projet, dans le fichier `.trafficity`. Si elle dépasse 5 Mo, l'import est refusé : regroupez des motifs ou des zones éloignées avant de réessayer. Un fichier de projet dont la matrice dépasse 5 Mo ne s'ouvre pas. Le bouton « Retirer la matrice » rend toute la demande au modèle gravitaire.

## Calcul de la demande

À chaque simulation :

1. Chaque cellule de demande (un carré de `zoneSizeM` mètres) appartient à la zone d'enquête qui contient son centre. Les déplacements d'une zone partent de ses cellules au prorata de leurs logements et arrivent au prorata de leur activité. Changer la taille des cellules ou retirer un immeuble modifie seulement la répartition entre les cellules d'une même zone d'enquête.
2. Une zone d'enquête qui contient des cellules mais dépasse le secteur n'y garde que la part de sa surface située dans le rectangle du secteur. Cette part s'applique à chaque bout d'un déplacement : entre une zone gardée à 10 % et une zone gardée à 50 %, 5 % des déplacements vont d'une cellule à l'autre. Le reste de la zone compte comme une zone extérieure : ses échanges avec les cellules passent par les portes ouvertes (les rues qui sortent du secteur) situées dans son contour, au prorata du trafic journalier de leur rue, ou par la porte ouverte la plus proche de son centre si aucune n'y est. Une zone entièrement dans le secteur garde 100 %, comme une zone dont la part dans le secteur atteint le seuil `odWholeZoneShare` (95 % par défaut, modifiable dans les hypothèses du modèle) : elle compte entière, sans porte, pour qu'un contour tracé à la main qui dépasse le secteur de quelques mètres ne fasse pas passer les échanges aux portes sur la matrice. Le panneau affiche la part gardée de chaque zone coupée sous ce seuil.
3. Entre deux cellules couvertes, les déplacements de la matrice remplacent ceux du modèle gravitaire, heure par heure. Les personnes comptées sont celles des modes `carDriver`, `carPassenger`, `transit` et `bike` ; le choix modal du modèle les répartit ensuite entre voiture, vélo et autobus. Un déplacement qui part et arrive dans la même cellule ne prend aucune rue : il est écarté, comme dans le modèle gravitaire.
4. Une zone d'enquête qui ne contient aucune cellule et dont le centre est hors du secteur est rattachée à la porte ouverte la plus proche de son centre. Avec l'extérieur, que ce soit une telle zone ou le reste d'une zone coupée, seules les lignes `carDriver` comptent, en voitures. Dès que la matrice place des déplacements hors du secteur, les échanges entre les cellules couvertes et chacune des portes suivent la matrice. Une zone sans cellule dont le centre est dans le secteur, un parc par exemple, n'a aucun immeuble où faire partir ou arriver ses déplacements : ses lignes sont ignorées.
5. Les cellules qu'aucune zone ne couvre gardent le modèle gravitaire. Le trafic qui traverse le secteur d'une porte à l'autre reste aussi au modèle, comme les déplacements entre deux parties d'une zone situées hors du secteur.
6. Quand le recalage sur les comptages est actif, son facteur horaire s'applique aussi aux déplacements de la matrice.

Le panneau donne, par jour et sur le réseau de référence, les déplacements que ce calcul utilise : les personnes entre cellules et les voitures avec l'extérieur. Il donne aussi le total écarté, c'est-à-dire les déplacements qui ont un bout sur les cellules du secteur sans entrer dans le calcul : marche, autres modes, déplacements dans une même cellule, échanges avec l'extérieur autrement qu'en voiture ou sans porte ouverte, et lignes d'une zone du secteur sans immeuble.

## Convertir les matrices de l'ARTM (région de Montréal)

L'ARTM publie les matrices de déplacements de ses enquêtes Origine-Destination dans un classeur Excel : `pm23_matrice_2b4.xlsx` pour l'enquête 2023, `eod18_matrice_2b5b.xlsx` pour celle de 2018. Les contours de ses 168 secteurs sont dans `limgeo_epm23.gpkg` (couche `SP_EPM23`, en EPSG:32188) ; le classeur de 2018 utilise les mêmes secteurs. Le script `scripts/convertir-od-artm.ts` du code source convertit un classeur et ces contours dans le format décrit plus haut. Il ne fait aucun appel réseau : les deux fichiers se téléchargent à la main sur le catalogue de l'ARTM.

```sh
npx rolldown scripts/convertir-od-artm.ts -f esm -d .bench --platform node
node .bench/convertir-od-artm.js pm23_matrice_2b4.xlsx limgeo_epm23.gpkg --bbox=-73.582,45.517,-73.569,45.527 --sortie od.json
```

- `--bbox=ouest,sud,est,nord` garde les secteurs dont le contour touche la boîte, avec tous leurs échanges, comme le fera l'import. Le classeur entier donne près de 800 000 lignes, plus qu'un fichier n'en accepte : donnez la boîte de votre secteur. Écrivez-la avec `=`, sinon la longitude, négative, passe pour une option. La case de 1 km de l'exemple, sur le Plateau-Mont-Royal, donne 160 zones et environ 45 000 lignes (5,4 Mo).
- `--annee 2018` convertit le classeur de 2018 ; l'année vaut 2023 par défaut.
- `--profil profil.json` change la répartition par heure (voir plus bas).

Le script s'arrête avec un message quand le fichier dépasserait une limite du format, et dit quoi réduire. Sinon il écrit le fichier, puis affiche par mode les déplacements de la journée et ceux de 6 h à 8 h 59.

La conversion refuse aussi une paire de secteurs et un mode dont la journée ou la pointe du matin, lignes additionnées, dépasse 10^12 déplacements (1 000 000 000 000). Le message nomme l'origine, la destination, le mode et cette limite. Les lignes que la conversion laisse de côté ne comptent pas.

### Ce que la conversion garde

- Les lignes « Tous les motifs ». Le motif n'entre pas dans le calcul, et le détail par motif multiplierait les lignes : `purpose` vaut `tous motifs`.
- Les modes du classeur, sous le nom du format : auto-conducteur `carDriver`, auto-passager `carPassenger`, vélo `bike`, marche `walk`, transport en commun seul ou avec un autre mode `transit`, transport scolaire et autres modes `other`. Le total « Tous les modes » est laissé de côté.
- Les paires de secteurs seulement. Les lignes de totaux (territoire de l'enquête, régions d'analyse) et les déplacements vers l'extérieur du territoire de l'enquête sont laissés de côté.
- Le contour de chaque secteur, projeté d'EPSG:32188 (NAD83 / MTM zone 8) en WGS84 à six décimales. Le NAD83 est lu comme le WGS84, comme le fait PROJ pour cette paire : au Québec, les deux diffèrent d'environ un mètre. Un secteur en plusieurs morceaux garde le plus grand, sans ses trous.

Quand les déplacements du classeur sont des nombres entiers, comme dans les classeurs publiés de 2023 et de 2018, la somme des déplacements du fichier égale exactement, pour chaque mode, celle des paires de secteurs du classeur, et la somme de 6 h à 8 h 59 égale leur pointe du matin. Avec des déplacements fractionnaires, la conversion arrondit au centième chaque paire de secteurs et mode, une fois de 6 h à 8 h 59 et une fois pour le reste de la journée : sur n paires, le total d'un mode s'écarte de la source d'au plus n × 0,005 à la pointe du matin et n × 0,01 sur la journée. Le classeur arrondit séparément sa ligne de total du territoire : sur le classeur 2023 entier, l'écart avec elle est d'au plus 67 déplacements par mode et par période, moins de 0,02 %.

### Répartition par heure : une hypothèse

Le classeur ne donne que deux périodes : la pointe du matin (départs de 6 h à 8 h 59) et la journée entière (de 4 h à 4 h le lendemain). Le format attend une heure par ligne. La conversion partage donc la pointe du matin entre 6 h, 7 h et 8 h, et le reste de la journée entre les 21 autres heures, chaque heure au prorata de sa part dans un profil horaire. Les départs d'après minuit, que l'enquête compte dans la journée, vont aux heures 0 à 3 de la même journée type.

Par défaut, le profil est celui que le modèle donne à la demande estimée d'après les immeubles : le profil de semaine (`WEEKDAY_PROFILE` dans `src/engine/demand.ts`), avec des pointes vers 7 h et vers 16 h. Les déplacements de la matrice gardent ainsi le rythme du reste de la demande ; la pointe du matin, elle, vient de l'enquête. Le champ `source` nomme l'enquête et le profil :

```text
ARTM, matrices de déplacements 2023, tous motifs ; heures : profil de semaine du modèle
```

Un autre profil se donne dans un fichier JSON : un nom de 80 caractères au plus, que `source` reprend, et 24 poids positifs ou nuls, de 0 h à 23 h, ramenés à une somme de 1. Il faut au moins un poids non nul entre 6 h et 8 h, et un autre en dehors.

```json
{ "name": "profil de l'étude", "shares": [1, 0.6, 0.4, 0.4, 0.8, 2, 5, 8, 7.5, 5, 4.6, 5, 5.5, 5.4, 5.8, 6.8, 7.6, 7.4, 5.6, 4.2, 3.3, 2.7, 1.9, 1.2] }
```
