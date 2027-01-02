[English version](Format-signal-plans)

<!-- Les colonnes et les limites du fichier CSV qui règle en une fois la durée du cycle et la part de vert de plusieurs feux dans Trafficity. -->

# Format des plans de feux

Le bouton « Importer des plans de feux (CSV) » de la section « Comptages réels » applique en lot la durée de cycle et la part de vert de vos feux.

## Exemple

```csv
longitude,latitude,cycle_s,vert_principal_pct,int_no
-73.5812,45.5231,90,55,1042
-73.5790,45.5244,75,60,1043
```

## Colonnes

| Colonne | Contenu | Bornes | Autres noms acceptés |
| --- | --- | --- | --- |
| `longitude` | longitude du feu en WGS84 | | `lon`, `lng` |
| `latitude` | latitude du feu en WGS84 | | `lat` |
| `cycle_s` | durée du cycle, en secondes | de 40 à 150 | |
| `vert_principal_pct` | part du vert utile donnée à l'axe principal, en pour cent | de 20 à 80 | |
| `int_no` | numéro de l'intersection, facultatif et ignoré | | |

La virgule décimale est acceptée (`55,5`).

## Règles

- Chaque ligne vise le feu du secteur le plus proche, à moins de 30 m. Une ligne sans feu assez proche est comptée et n'a pas d'effet.
- Une ligne illisible (coordonnée ou nombre absent) ou hors des bornes est comptée et ignorée. Trafficity affiche le nombre de feux mis à jour, de lignes illisibles, de lignes hors bornes et de lignes sans feu.
- Quand deux lignes visent le même feu, la dernière l'emporte.
- L'import crée un changement par feu dans le scénario. Ils s'annulent un à un dans la liste de la section « Scénario ».

Sans plan importé, chaque feu part du plan par défaut décrit dans [Le modèle](fr-Le-modele#feux-arrêts-et-capacité-hcm).
