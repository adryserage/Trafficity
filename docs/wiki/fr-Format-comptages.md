[English version](Format-counts)

# Format des comptages

Le bouton « Fichier CSV » de la section « Comptages réels » lit vos comptages : une ligne par lieu, heure et mode.

## Exemple

```csv
lat,lon,heure,vehicules,nom,type,mode
45.5231,-73.5812,7,412,Rachel et Saint-Hubert,noeud,auto
45.5231,-73.5812,7,38,Rachel et Saint-Hubert,noeud,velo
45.5231,-73.5812,8,455,Rachel et Saint-Hubert,noeud,auto
45.5244,-73.5790,8,210,Saint-Hubert au nord de Rachel,segment,auto
```

## Colonnes

Les noms de colonnes ne tiennent pas compte des majuscules. Le séparateur est la virgule ou le point-virgule.

| Colonne | Obligatoire | Contenu | Autres noms acceptés |
| --- | --- | --- | --- |
| `lat` | oui | latitude en WGS84 | `latitude` |
| `lon` | oui | longitude en WGS84 | `lng`, `long`, `longitude` |
| `heure` | oui | heure du comptage, de 0 à 23 | `hour`, `h` |
| `vehicules` | oui | nombre de véhicules pendant l'heure | `véhicules`, `count`, `volume`, `debit`, `débit`, `comptage` |
| `nom` | non | nom du lieu, affiché dans l'interface | `name`, `site` |
| `type` | non | `noeud` (intersection) ou `segment` (tronçon) ; `segment` par défaut | `cible`, `target` |
| `mode` | non | `auto`, `velo`, `bus` ou `camion` ; `auto` par défaut | |

## Règles

- Les lignes du même lieu (mêmes coordonnées à 5 décimales près), de la même heure et du même mode s'additionnent.
- Une ligne dont la latitude, la longitude, l'heure ou le nombre ne se lit pas est ignorée.
- Une ligne à la latitude hors de -90 à 90 ou à la longitude hors de -180 à 180 est ignorée. Les bornes elles-mêmes sont acceptées.
- Une ligne au nombre de véhicules négatif ou supérieur à 9007199254740991 est ignorée.
- Il manque une colonne obligatoire : le fichier est refusé avec la liste des colonnes attendues.
- Chaque lieu est rattaché au nœud ou au tronçon le plus proche, à moins de 60 m. Un lieu plus loin n'est pas comparé.

## Comparaison avec le modèle

Le rapport compare le modèle et chaque comptage avec l'indicateur GEH ([FAQ et glossaire](fr-FAQ-et-glossaire#geh)). Les comptages servent aussi au recalage de la demande ([Le modèle](fr-Le-modele#recalage-sur-les-comptages)).
