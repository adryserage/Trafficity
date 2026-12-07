[English version](Data)

# Les données

Trafficity part des données ouvertes que l'application télécharge elle-même, puis accepte vos fichiers pour les compléter. Rien n'est envoyé ailleurs : vos fichiers restent dans le projet.

| Donnée | D'où elle vient | Licence | Format de vos fichiers |
| --- | --- | --- | --- |
| Rues, immeubles, feux, lignes d'autobus | OpenStreetMap, par Overpass | ODbL | (téléchargées) |
| Comptages aux intersections | Ville de Montréal | CC-BY 4.0 | [Format des comptages](fr-Format-comptages) |
| Comptages de la communauté | `data/communaute/`, livrés avec l'application | ODbL 1.0 | [Données de la communauté](fr-Donnees-communaute) |
| Débits journaliers (DJMA) | ministère des Transports et de la Mobilité durable | CC-BY 4.0 | [Format des comptages](fr-Format-comptages) |
| Horaires d'autobus | votre fichier GTFS | celle de la société de transport | [Format GTFS](fr-Format-GTFS) |
| Plans de feux | votre fichier CSV | la vôtre | [Format des plans de feux](fr-Format-plans-de-feux) |
| Matrice Origine-Destination | votre fichier JSON | celle de l'enquête | [format-od.md](https://github.com/adryserage/Trafficity/blob/main/docs/format-od.md) |
| Fond de carte | OpenFreeMap | ODbL (données) | (affiché seulement) |

## OpenStreetMap

À l'import d'un secteur, Trafficity télécharge pour la case de 1 km : les rues et leurs attributs (classe, sens, voies, voies de virage, vitesse, stationnement), les pistes et bandes cyclables, les immeubles et leurs usages, les commerces et les équipements (écoles, hôpitaux), les lignes d'autobus et leurs arrêts, les feux, les arrêts obligatoires et les cédez-le-passage, les passages à niveau, les aménagements d'apaisement et les stationnements hors rue.

Quand une information manque dans OpenStreetMap, la valeur par défaut de la classe de rue s'applique et la fiche de la rue l'indique (« Origine : Défaut du Code de la sécurité routière »). Corriger OpenStreetMap améliore donc directement les résultats de tous les utilisateurs.

Les réponses d'Overpass sont gardées sur votre poste : un secteur déjà importé se rouvre sans nouveau téléchargement.

## Comptages réels

La section « Comptages réels » du panneau de gauche importe :

- « Ville de Montréal, intersections » : les comptages des véhicules, cyclistes et piétons aux intersections munies de feux, par tranche de 15 minutes. Trafficity garde la campagne la plus récente de chaque intersection.
- « Ministère des Transports, DJMA » : le débit journalier moyen annuel de chaque tronçon du réseau du Ministère.
- « Communauté, comptages vérifiés » : les comptages proposés par la communauté et vérifiés, livrés avec l'application ([Données de la communauté](fr-Donnees-communaute)).
- « Fichier CSV » : vos propres comptages, au format décrit dans [Format des comptages](fr-Format-comptages).

Chaque comptage est rattaché au nœud ou au tronçon le plus proche, à moins de 60 m. Le rapport compare ensuite le modèle et les comptages, site par site et heure par heure, avec l'indicateur GEH. La case « Recaler la demande sur les comptages importés » des hypothèses utilise ces comptages pour corriger la demande ([Le modèle](fr-Le-modele#recalage-sur-les-comptages)).

## Horaires d'autobus (GTFS)

Sans horaire, chaque ligne d'autobus d'OpenStreetMap suit la fréquence par défaut du modèle, et la liste de la section « Horaires d'autobus (GTFS) » l'indique ligne par ligne. Un fichier GTFS (le `.zip` publié par la société de transport : STM, RTC, exo, RTL, STL) donne les vrais passages par heure. Les sociétés ne permettent pas le téléchargement direct depuis un navigateur : téléchargez le zip sur leur page officielle, puis importez-le. Détails dans [Format GTFS](fr-Format-GTFS).

## Plans de feux

Ni Montréal ni le Ministère ne publient les minuteries des feux en données ouvertes. Chaque feu part donc d'un plan par défaut, que vous ajustez dans la fiche du feu ou importez en lot depuis un CSV ([Format des plans de feux](fr-Format-plans-de-feux)).

## Matrices Origine-Destination

Une matrice tirée d'une enquête Origine-Destination remplace la demande estimée d'après les immeubles. On l'importe depuis la section « Matrice Origine-Destination » du secteur actif, dans un fichier JSON au format `trafficity-od` de 20 Mo au plus. Le format complet, avec un exemple, est dans [`docs/format-od.md`](https://github.com/adryserage/Trafficity/blob/main/docs/format-od.md) du code source. Trafficity ne télécharge aucune enquête : le fichier est converti dans ce format avant l'import.
