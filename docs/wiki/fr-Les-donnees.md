[English version](Data)

<!-- D'où viennent les rues, les comptages, les horaires d'autobus, les plans de feux et les matrices de Trafficity, et comment importer vos propres fichiers. -->

# Les données

Trafficity part des données ouvertes que l'application télécharge elle-même, puis accepte vos fichiers pour les compléter, dans l'onglet « Données » du panneau de gauche. Le format attendu s'ouvre sous chaque bouton d'import de comptages, de plans de feux ou de matrice. Rien n'est envoyé ailleurs : vos fichiers restent dans le projet.

| Donnée | D'où elle vient | Licence | Format de vos fichiers |
| --- | --- | --- | --- |
| Rues, immeubles, feux, lignes d'autobus | OpenStreetMap, par Overpass | ODbL | (téléchargées) |
| Comptages aux intersections | Ville de Montréal | CC-BY 4.0 | [Format des comptages](fr-Format-comptages) |
| Comptages de la communauté | `data/communaute/`, livrés avec l'application | ODbL 1.0 | [Données de la communauté](fr-Donnees-communaute) |
| Débits journaliers (DJMA) | ministère des Transports et de la Mobilité durable | CC-BY 4.0 | [Format des comptages](fr-Format-comptages) |
| Horaires d'autobus | votre fichier GTFS, ou préchargés depuis le serveur du projet | celle de la société de transport | [Format GTFS](fr-Format-GTFS) |
| Plans de feux | votre fichier CSV | la vôtre | [Format des plans de feux](fr-Format-plans-de-feux) |
| Matrice Origine-Destination | votre fichier JSON | celle de l'enquête | [format-od.md](https://github.com/adryserage/Trafficity/blob/main/docs/format-od.md) |
| Fond de carte | OpenFreeMap | ODbL (données) | (affiché seulement) |

## OpenStreetMap

À l'import d'un secteur, Trafficity télécharge pour la case de 1 km : les rues et leurs attributs (classe, sens, voies, voies de virage, vitesse, stationnement), les pistes et bandes cyclables, les immeubles et leurs usages, les commerces et les équipements (écoles, hôpitaux), les lignes d'autobus et leurs arrêts, les feux, les arrêts obligatoires et les cédez-le-passage, les passages à niveau, les aménagements d'apaisement et les stationnements hors rue.

Quand une information manque dans OpenStreetMap, la valeur par défaut de la classe de rue s'applique et la fiche de la rue l'indique (« Origine : Défaut du Code de la sécurité routière »). Corriger OpenStreetMap améliore donc directement les résultats de tous les utilisateurs. Une vitesse affichée (`maxspeed`) hors de 5 à 130 km/h compte comme absente. Un point marqué `traffic_calming=no`, comme un passage pour piétons, ne ralentit pas la rue.

Les trottoirs, escaliers, voies de service et chemins privés ou fermés restent hors du réseau et ne coupent pas les rues qu'ils touchent. Un arrêt obligatoire, un cédez-le-passage ou un feu va à l'intersection et à l'approche les plus proches, quel que soit l'ordre de la réponse d'OpenStreetMap. Quand deux intersections sont aussi proches l'une que l'autre, il va à la plus à l'ouest, puis à la plus au sud. Quand deux approches sont aussi proches d'un panneau, il va à une rue qui amène des autos à l'intersection, puis au chemin OpenStreetMap de plus petit identifiant.

L'application de bureau demande d'abord ces données au serveur OpenStreetMap du projet, qui ne reçoit que la case de 1 km et le type de données. S'il ne répond pas, elle passe aux serveurs Overpass publics. Elle envoie une seule demande à la fois, et l'import demandé passe avant les cases voisines. Quand les serveurs sont occupés, le panneau affiche « Serveur OpenStreetMap occupé » avec le délai du prochain essai, et l'application réessaie seule après 10, 30 puis 60 secondes.

Les réponses d'Overpass sont gardées sur votre poste : un secteur déjà importé se rouvre sans nouveau téléchargement.

## Comptages réels

La section « Comptages réels » de l'onglet « Données » importe :

- « Ville de Montréal, intersections » : les comptages des véhicules, cyclistes et piétons aux intersections munies de feux, par tranche de 15 minutes. Trafficity garde la campagne la plus récente de chaque intersection. Une ligne est ignorée quand sa classe de véhicule (`Code_Banque`) est inconnue, vide ou absente, ou quand sa latitude est hors de −90 à 90 ou sa longitude hors de −180 à 180. Une date qui n'est pas écrite `AAAA-MM-JJ` compte comme vide : le comptage est gardé sans année et passe après les comptages datés de la même intersection. Quand un comptage donne à une intersection plusieurs noms ou positions, l'intersection prend le premier nom dans l'ordre des caractères (noms vides à part) et la position la plus à l'ouest, puis la plus au sud. Une heure où un quart d'heure de la même classe revient deux fois n'a pas de valeur. Les espaces autour de `Id_Intersection`, `Id_Reference` et `Date` sont ignorés.
- « Ministère des Transports, DJMA » : le débit journalier moyen annuel de chaque tronçon du réseau du Ministère.
- « Communauté, comptages vérifiés » : les comptages proposés par la communauté et vérifiés, livrés avec l'application ([Données de la communauté](fr-Donnees-communaute)).
- « Fichier CSV » : vos propres comptages, au format décrit dans [Format des comptages](fr-Format-comptages).

Chaque comptage est rattaché au nœud ou au tronçon le plus proche, à moins de 60 m. Le rapport compare ensuite le modèle et les comptages, site par site et heure par heure, avec l'indicateur GEH. La case « Recaler la demande sur les comptages importés » des hypothèses utilise ces comptages pour corriger la demande ([Le modèle](fr-Le-modele#recalage-sur-les-comptages)).

## Horaires d'autobus (GTFS)

Sans horaire, chaque ligne d'autobus d'OpenStreetMap suit la fréquence par défaut du modèle, et la liste des lignes, à ouvrir dans la section « Horaires d'autobus (GTFS) », l'indique ligne par ligne. OpenStreetMap décrit souvent une ligne par une relation par sens : les relations de même réseau (`network`, sinon `operator`) et de même numéro comptent une seule fois dans chaque sens d'une rue. Un sens écrit après une espace ou un trait d'union (`107-N`, `100 S`) ne fait pas partie du numéro ; une lettre collée (`12E`) n'est un sens que si le même réseau a aussi la lettre opposée (`12O`). Une relation sans réseau ni exploitant, ou sans numéro, compte pour elle seule. Un secteur importé avant cette règle doit être importé de nouveau. Un fichier GTFS (le `.zip` publié par la société de transport : STM, RTC, exo, RTL, STL) donne les vrais passages par heure. Le RTL et la STL permettent le téléchargement direct de leur fichier depuis un navigateur ; la STM, le RTC et exo ne le permettent pas. Trafficity ne le télécharge pas lui-même chez la société : téléchargez le zip sur sa page officielle, puis importez-le. Détails dans [Format GTFS](fr-Format-GTFS).

### Horaires préchargés

Quand le préchargement est activé (`VITE_GTFS_PRELOAD=1`, voir [Configuration](fr-Configuration)), l'import d'un secteur ou d'un groupe demande aussi les horaires de chaque case au serveur OpenStreetMap du projet, qui les découpe chaque jour dans les fichiers de la STM, du RTC, du RTL, de la STL et d'exo. La demande part après les lignes d'autobus et ne retarde pas la carte. Une case qui touche plusieurs sociétés reçoit les horaires de chacune.

La section « Horaires d'autobus (GTFS) » dit alors « Horaires chargés automatiquement » et cite chaque société : son nom, la date de son fichier, la journée décrite, les lignes reliées et créées, et la mention exigée par sa licence. Le rapport cite aussi chaque société et la date de son fichier. Si le serveur ne répond pas, ou répond dans un format inconnu, le secteur garde la fréquence par défaut et une note le dit ; l'import du secteur réussit quand même.

Le bouton « Retirer les horaires préchargés » remet les lignes à la fréquence par défaut et retire les lignes créées depuis les arrêts. Les horaires ne reviennent pas seuls, ni à la réouverture du projet ni au recalcul. Un fichier GTFS importé ensuite remplace les horaires préchargés, ou les remet après un retrait.

## Plans de feux

Ni Montréal ni le Ministère ne publient les minuteries des feux en données ouvertes. Chaque feu part donc d'un plan par défaut, que vous ajustez dans la fiche du feu ou importez en lot depuis un CSV ([Format des plans de feux](fr-Format-plans-de-feux)).

## Matrices Origine-Destination

Une matrice tirée d'une enquête Origine-Destination remplace la demande estimée d'après les immeubles. On l'importe depuis la section « Matrice Origine-Destination » du secteur actif, dans un fichier JSON au format `trafficity-od` de 20 Mo au plus. Le format complet, avec un exemple, est dans [`docs/format-od.md`](https://github.com/adryserage/Trafficity/blob/main/docs/format-od.md) du code source. Trafficity ne télécharge aucune enquête : le fichier est converti dans ce format avant l'import.

### Enquêtes publiées

| Enquête | Éditeur | Périodes | Contours des zones | Dans Trafficity |
| --- | --- | --- | --- | --- |
| Montréal 2023 | ARTM | pointe du matin (6 h à 8 h 59), journée de 24 heures | GeoPackage, 168 secteurs | converti par un script |
| Montréal 2018 | ARTM | pointe du matin, journée de 24 heures | les secteurs de 2023 | converti par le même script |
| Québec 2023 | ministère des Transports et de la Mobilité durable | 24 heures, pointe du matin, hors pointe du jour, pointe du soir | carte PDF seulement | non converti |

Les matrices de Montréal sont dans un classeur Excel par enquête, sur le [catalogue de données de l'ARTM](https://donnees.artm.quebec/catalogue/dataset/enquete-metropolitaine-2023-perspectives-mobilite). Le catalogue les classe sous la licence « Other (Not Open) », en accès public. Celles de Québec sont sur la page de l'enquête 2023 du Ministère, mais leurs secteurs ne sont publiés que sur une carte PDF : sans contours en données, Trafficity ne peut pas les placer sur la carte.

### Convertir le classeur de Montréal

1. Téléchargez `pm23_matrice_2b4.xlsx` (matrices de déplacements) et `limgeo_epm23.gpkg` (limites géographiques) sur la page de l'enquête 2023 du catalogue de l'ARTM. Pour 2018, prenez `eod18_matrice_2b5b.xlsx` sur la page de l'enquête 2018, avec le même `limgeo_epm23.gpkg`.
2. Dans le dossier du code source, construisez le script : `npx rolldown scripts/convertir-od-artm.ts -f esm -d .bench --platform node`.
3. Lancez-le avec la boîte de votre secteur, en degrés (ouest, sud, est, nord) : `node .bench/convertir-od-artm.js pm23_matrice_2b4.xlsx limgeo_epm23.gpkg --bbox=-73.582,45.517,-73.569,45.527 --sortie od.json`. Ajoutez `--annee 2018` pour le classeur de 2018.
4. Importez `od.json` dans la section « Matrice Origine-Destination » du secteur.

Le classeur ne donne que la pointe du matin et la journée entière. Le script répartit les autres heures selon le profil de semaine du modèle, et le champ `source` du fichier nomme ce profil. Cette hypothèse, les options du script et ce que la conversion garde sont décrits dans [`docs/format-od.fr.md`](https://github.com/adryserage/Trafficity/blob/main/docs/format-od.fr.md#convertir-les-matrices-de-lartm-région-de-montréal).

### Pourquoi aucune matrice n'est préchargée

Trafficity ne télécharge pas ces matrices à l'import d'un secteur : mesurées contre les comptages, elles ne rapprochent pas le modèle de la réalité assez souvent. Sur 16 cases de 1 km de Montréal qui ont au moins 3 intersections comptées par la Ville (fichier 2026 à 2028), le modèle a été calculé avec et sans la matrice 2023 convertie. La médiane du GEH des voitures, par site et par heure, baisse dans 8 cases sur 16 sans recalage et dans 9 avec le recalage sur les comptages, alors que le seuil fixé pour un préchargement était de 4 secteurs sur 5. Sur l'ensemble des 545 heures comptées, elle passe de 11,8 à 11,2 sans recalage, et de 5,3 à 5,8 avec.

Les secteurs de l'enquête sont grands : une case de 1 km en touche de 2 à 6. Entre les cellules d'une case, la matrice donne au plus quelques centaines de personnes par jour ; elle change surtout les 4 000 à 11 000 voitures par jour qui entrent dans la case ou en sortent. Et seule la pointe du matin vient de l'enquête : les autres heures suivent le profil du modèle.
