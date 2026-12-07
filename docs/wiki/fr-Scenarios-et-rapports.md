[English version](Scenarios-and-reports)

# Scénarios et rapports

Un scénario est une liste de changements appliqués au réseau actuel d'un secteur. Trafficity recalcule la journée après chaque changement et compare le résultat avec le réseau actuel. Le réseau actuel, lui, ne change jamais : vous pouvez toujours y revenir.

## Faire un changement

Cliquez sur la carte ce que vous voulez modifier : une rue, une intersection, un feu ou un immeuble. Une fiche s'ouvre avec ses chiffres à l'heure choisie et les changements possibles. Chaque changement s'ajoute à la section « Scénario » du panneau de gauche et le calcul repart (quelques secondes selon le secteur).

![La fiche de la rue Saint-Hubert : volumes à 8 h dans chaque sens, part de la capacité, et changements possibles](images/rue.png)

### Une rue

- Fermer la rue : plus aucune voiture n'y passe. « Rouvrir la rue » annule.
- Sens de circulation : double sens, sens unique dans le sens du tracé ou dans le sens inverse.
- Voies par sens : boutons − et +, jusqu'au maximum de la classe de rue.
- Limite de vitesse : de 20 à 100 km/h.
- Voies de virage à gauche, tout droit et à droite, pour chaque sens.
- Aménagement cyclable : aucun, bande cyclable ou piste séparée. Le vélo reste interdit sur les autoroutes et leurs bretelles.
- Stationnement sur rue, de chaque côté : aucun, parallèle, en angle ou perpendiculaire.
- Modifier le tracé ou supprimer la rue.

Chaque valeur indique son origine : lue sur OpenStreetMap, ou défaut du Code de la sécurité routière quand OpenStreetMap ne la donne pas.

### Une intersection ou un feu

- Contrôle de l'intersection : aucun panneau, arrêt sur certaines approches, cédez-le-passage sur certaines approches, arrêt toutes directions, ou feux de circulation.
- Pour un feu : durée du cycle (de 40 à 150 s), part du vert à l'axe principal (de 20 à 80 %) et part du cycle en virage à gauche protégé. La fiche affiche le vert utile qui en résulte pour chaque axe.
- La fiche donne aussi le niveau de service de chaque approche et de l'intersection, avec le retard moyen par véhicule.
- « Déplacer l'intersection » et « Retirer le feu » sont aussi dans la fiche.

Les boutons « Ajouter une rue » et « Ajouter un feu » de la section « Scénario » créent une rue ou un feu qui n'existe pas encore.

### Un immeuble

« Retirer l'immeuble » supprime les déplacements qui en partent ou qui y vont, pour étudier une démolition ou une expropriation.

### Les hypothèses

Les valeurs de la section « Hypothèses du modèle » s'appliquent au réseau actuel et au scénario à la fois : elles changent les deux calculs, pas l'écart seul. Voir [Le modèle](fr-Le-modele).

## Trois exemples

1. Fermer une rue : cliquez la rue, puis « Fermer la rue ». L'onglet « Écart » montre les rues voisines qui reprennent son trafic.
2. Changer un feu : cliquez le feu (point noir), puis allongez le cycle ou donnez plus de vert à l'axe principal. Le niveau de service des approches change dans la fiche.
3. Ajouter une piste cyclable : cliquez la rue, puis choisissez « Piste séparée » sous « Aménagement cyclable ». La ligne « Vélo » du panneau montre les déplacements gagnés ; l'onglet « Vélos » montre où ils passent.

## Lire l'écart

![L'onglet « Écart » après la fermeture de la rue Saint-Hubert : panneau comparé au réseau actuel et retard des voitures heure par heure](images/ecart.png)

- La carte, dans l'onglet « Écart », colore chaque rue selon la différence de voitures par heure entre le scénario et le réseau actuel : du bleu foncé (300 voitures par heure de moins) au rouge foncé (300 de plus), en passant par le gris clair (sans changement). Une rue fermée est en gris foncé. « Légende » donne l'échelle.
- Le panneau de gauche, intitulé « scénario comparé au réseau actuel », affiche l'écart sous chaque chiffre de l'heure choisie : déplacements et durée moyenne de chaque mode, retard des voitures, tronçons saturés, camions-km. Un écart en rouge est une dégradation. Les voitures-km n'y ont pas d'écart ; le rapport le donne pour la journée.
- Le graphique du bas montre, pour chaque heure, le retard des voitures du réseau actuel (gris) et du scénario (noir).

Un écart s'interprète avec prudence. Quelques déplacements de plus ou de moins sur une heure restent dans la marge du modèle. Comparez plutôt le retard des voitures et les tronçons saturés sur la journée, dans le rapport, et vérifiez que les rues qui gagnent du trafic sont plausibles.

## Annuler

Chaque changement de la liste « Scénario » se retire seul. « Revenir au réseau actuel » les retire tous.

## Le rapport d'étude

Le bouton « Rapport » s'active quand le calcul est à jour.

![Le rapport d'étude : en-tête du secteur, puis la table des hypothèses du calcul](images/rapport.png)

Le rapport contient :

1. L'en-tête : secteur, case de la grille, date d'import des données OpenStreetMap, date du rapport et année des comptages.
2. Les hypothèses : chaque paramètre du calcul et sa valeur, y compris celles que vous avez changées.
3. Les changements du scénario, dans l'ordre.
4. Les indicateurs heure par heure.
5. La comparaison avec le réseau actuel sur la journée complète : déplacements, durée moyenne et véhicules-km par mode, retard des voitures, tronçons saturés (en tronçons-heures) et déplacements impossibles, avec l'écart et l'écart relatif.
6. La validation contre les comptages, avec le GEH de chaque site et de chaque heure, quand le secteur a des comptages.

Dans l'application de bureau, « Imprimer ou enregistrer en PDF » produit le document à joindre à une discussion, et chaque tableau s'exporte en CSV (séparateur point-virgule, virgule décimale, pour Excel en français). La démo web affiche le rapport sans impression ni export.
