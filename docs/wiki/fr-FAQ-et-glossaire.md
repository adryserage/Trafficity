[English version](FAQ-and-glossary)

<!-- Les réponses aux questions fréquentes sur Trafficity et le sens de ses termes : capacité, GEH, niveau de service, uvp, DJMA, Origine-Destination. -->

# FAQ et glossaire

## Questions fréquentes

### Les résultats sont-ils fiables ?

Ce sont des ordres de grandeur pour comparer des options, pas des prévisions à la voiture près. Ils se rapprochent de la réalité quand vous importez des comptages et activez le recalage, puis vérifiez le GEH dans le rapport. Trafficity ne remplace pas une étude de circulation signée par un ingénieur.

### Pourquoi mon secteur fait-il 1 km de côté ?

La grille de 1 km garde le calcul rapide sur un ordinateur ordinaire et l'import d'OpenStreetMap léger. Pour une zone plus grande, importez plusieurs cases voisines : chaque case est un secteur, calculé seul.

### Le calcul est long, est-ce normal ?

Un secteur dense prend de 20 secondes à une minute par calcul : 24 heures, et pour chacune jusqu'à 5 itérations d'affectation. Le calcul se partage entre plusieurs fils du processeur quand le navigateur ou l'ordinateur le permet.

### Pourquoi la marche n'apparaît-elle pas ?

Le modèle n'a pas de mode marche. Le mode vélo représente l'ensemble des déplacements non motorisés, et c'est avec lui que la part « vélo et marche » des enquêtes est comparée.

### Mes feux ont tous le même réglage. Pourquoi ?

Les minuteries des feux ne sont publiées ni par Montréal ni par le Ministère. Chaque feu part d'un cycle de 90 s, à ajuster dans la fiche du feu ou à importer ([Format des plans de feux](fr-Format-plans-de-feux)).

### Une rue a une mauvaise vitesse ou un mauvais nombre de voies.

Corrigez-la dans le scénario pour votre étude. Pour corriger la source, modifiez la rue dans OpenStreetMap : tous les utilisateurs en profiteront au prochain import. Vous ne modifiez pas OpenStreetMap vous-même ? « Signaler une erreur de réseau », dans la fiche de la rue ou de l'intersection, ouvre une note OpenStreetMap que les contributeurs liront.

### Puis-je utiliser Trafficity hors du Québec ?

L'application fonctionne partout où OpenStreetMap a des données, mais ses valeurs par défaut (vitesses, virage à droite au feu rouge, enquêtes Origine-Destination) sont celles du Québec. Hors du Québec, vérifiez chaque hypothèse.

### Mes données quittent-elles mon poste ?

Non. Les fichiers que vous importez (comptages, GTFS, plans de feux, matrice) restent dans le projet, sur votre poste. Trafficity télécharge seulement les données ouvertes (OpenStreetMap, comptages publics) et le fond de carte. Le signalement d'une erreur de réseau ouvre la page de note d'OpenStreetMap à cet endroit, et la note ne part que si vous l'y envoyez.

## Glossaire

### Capacité

Nombre de véhicules qu'une voie peut écouler en une heure. Trafficity donne une capacité pratique par voie selon la classe de la rue (par exemple 450 véhicules par heure sur une rue résidentielle), qui tient compte de l'effet des intersections. Le rapport volume sur capacité (v/c) dit quelle part de la capacité le trafic prend : au-delà de 1, la rue est saturée.

### Créneau

Intervalle entre deux véhicules du flot prioritaire, assez long pour qu'un véhicule à l'arrêt s'insère ou tourne. Le créneau critique est le plus court intervalle accepté ; le temps de suite est l'intervalle entre deux véhicules qui profitent du même créneau. La capacité d'une approche à l'arrêt et d'un virage à gauche sans phase protégée en dépend. Un créneau critique sous la moitié du temps de suite donne un avertissement ([Le modèle](fr-Le-modele)).

### DJMA

Débit journalier moyen annuel : nombre moyen de véhicules par jour sur un tronçon, les deux sens ensemble. C'est la donnée que publie le ministère des Transports et de la Mobilité durable.

### GEH

Indicateur qui compare un volume modélisé M et un volume compté C sur une heure : GEH = √(2 × (M − C)² / (M + C)). Il pèse davantage un écart sur une petite rue qu'un écart égal sur une artère. Par exemple, un modèle à 150 voitures pour 100 comptées donne un GEH de 4,5. Plus il est bas, plus le modèle est proche du comptage.

### HCM

Highway Capacity Manual, le manuel américain de référence sur la capacité des routes et des carrefours. Trafficity reprend ses formules et ses seuils de l'édition 2000, en unités métriques.

### Niveau de service

Lettre de A (fluide) à F (saturé) qui résume le retard moyen par véhicule à une intersection, selon les seuils du HCM. Les seuils sont dans [Le modèle](fr-Le-modele#niveau-de-service).

### O-D (Origine-Destination)

Une matrice Origine-Destination donne le nombre de déplacements entre chaque paire de zones, par heure, motif et mode. Les grandes enquêtes Origine-Destination du Québec (région de Montréal, région de Québec) en produisent. Trafficity en lit une au format décrit dans [Les données](fr-Les-donnees#matrices-origine-destination).

### Retard des voitures

Temps perdu par l'ensemble des voitures par rapport à la circulation libre, attente aux feux comprise, en véhicules-heures (véh.-h) : 60 voitures qui perdent chacune une minute font 1 véh.-h.

### Scénario

Liste de changements appliqués au réseau actuel (rue fermée, sens changé, feu réglé, piste ajoutée). Voir [Scénarios et rapports](fr-Scenarios-et-rapports).

### Secteur

Case de 1 km de côté de la grille, importée depuis OpenStreetMap et calculée seule.

### Tronçon saturé

Tronçon de rue où le trafic d'une heure atteint 90 % de sa capacité ou plus. Le rapport les compte en tronçons-heures sur la journée.

### uvp

Unité de voiture particulière : un véhicule ramené à son équivalent en voitures. Une voiture vaut 1 uvp ; un camion ou un autobus en vaut 2 dans Trafficity. Les capacités et les débits de saturation s'expriment en uvp par heure.
