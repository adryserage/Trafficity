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
