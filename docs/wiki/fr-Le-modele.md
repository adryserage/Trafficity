[English version](The-model)

<!-- Comment Trafficity calcule la circulation : demande, choix du mode, affectation, feux et arrêts, niveau de service, calage sur les comptages et limites. -->

# Le modèle

Trafficity calcule une journée de semaine type, heure par heure, sur un secteur de 1 km de côté. Le calcul suit les quatre étapes classiques d'un modèle de transport : produire les déplacements, les répartir entre origines et destinations, choisir un mode, puis affecter chaque déplacement à un chemin. Toutes les valeurs par défaut ci-dessous se changent dans la section « Hypothèses du modèle » du panneau de gauche, et le rapport les reprend.

## Le réseau

Les rues viennent d'OpenStreetMap. Chaque rue reçoit une classe (autoroute, artère, collectrice, rue résidentielle, rue partagée, piste cyclable) qui fixe ses valeurs par défaut quand OpenStreetMap ne les donne pas :

| Classe | Vitesse par défaut | Capacité par voie |
| --- | --- | --- |
| Autoroute | 100 km/h | 1 900 véh./h |
| Artère principale | 50 km/h | 850 véh./h |
| Collectrice | 50 km/h | 650 véh./h |
| Rue résidentielle | 50 km/h | 450 véh./h |
| Rue partagée | 20 km/h | 200 véh./h |

La capacité par voie est une capacité pratique : elle tient compte de l'effet des intersections. La vitesse par défaut suit le Code de la sécurité routière (50 km/h en zone bâtie, 20 km/h sur une rue partagée). Le virage à droite au feu rouge est permis partout au Québec, sauf dans l'agglomération de Montréal ; un panneau qui l'interdit ailleurs s'ajoute comme règle sur l'intersection.

Une rue apaisée (dos d'âne, table, coussin, chicane), lue sur OpenStreetMap, roule à 25 km/h pour un dos d'âne et 30 km/h pour les autres, comme en zone scolaire. Un passage à niveau ajoute une attente moyenne de 30 s, réglable de 0 à 3 600 s.

## Demande de déplacements

Sans matrice Origine-Destination importée, la demande vient des immeubles du secteur (modèle gravitaire).

- Le secteur est découpé en zones de demande de 250 m de côté.
- Chaque zone produit des déplacements selon la surface de ses logements : 3 déplacements par jour pour 100 m² de logement.
- Chaque zone attire des déplacements selon ses usages : pour 100 m², 0,3 pour un logement, 4 pour un commerce, 1,2 pour une industrie. Une école, un cégep, une université ou un hôpital ont en plus leur propre rythme horaire.
- Pour la production comme pour l'attraction, un immeuble compte au plus 10 000 000 m² de surface de plancher. Ce maximum se change dans « Hypothèses du modèle ».
- Entre deux zones, la demande baisse avec la distance : facteur e^(−0,095 × distance en km). Cette valeur par défaut est calée sur la médiane de la distance de navettage du recensement 2021 (Statistique Canada, tableau 98-10-0461-01) dans un carré de 16 km centré sur Montréal.
- Les déplacements de la journée se répartissent par heure selon un profil de semaine type, avec des pointes vers 7 h et vers 16 h. La part des départs qui quittent les logements change aussi dans la journée : le matin, on sort ; le soir, on revient.

Le trafic qui entre par les bords du secteur vient des rues qui le traversent, selon leur classe et leur nombre de voies. Par défaut, 70 % de ce trafic de bord traverse le secteur sans s'y arrêter.

## Matrice Origine-Destination

Une matrice importée remplace le modèle gravitaire entre les zones qu'elle couvre, heure par heure. Le trafic qui traverse le secteur reste au modèle. Une zone d'enquête qui a au moins 95 % de sa surface dans le secteur y compte entière. Le format est décrit dans [Les données](fr-Les-donnees#matrices-origine-destination).

## Choix du mode

Chaque déplacement de personne choisit entre voiture, vélo et autobus par un modèle logit : la probabilité d'un mode croît avec sa préférence et baisse avec la durée du trajet.

- Préférence : 0 pour la voiture, −1 pour le vélo, −0,8 pour l'autobus.
- Poids d'une minute de trajet : 0,08. Il va de 0 à 100, et chaque préférence va de −1 000 à 1 000.
- Vitesse à vélo : 16 km/h. Elle va de 1 à 100 km/h. Une rue sans aménagement paraît plus longue à vélo selon sa classe ; une bande ou une piste réduit cet effort.
- Autobus : marche jusqu'à l'arrêt de 400 m au plus, attente moyenne égale à 30 minutes divisées par le nombre de passages par heure. Une heure compte au plus 1 000 000 de passages, dans les réglages comme dans l'horaire d'une ligne. Une ligne d'un projet ouvert qui dépasse ce nombre perd son horaire et prend la fréquence par défaut. Un trajet en autobus de plus de 10²⁰⁰ minutes compte comme aucun autobus.

Une voiture porte en moyenne 1,2 personne. Les préférences peuvent être calées sur l'enquête Origine-Destination de la région (bouton « Caler les préférences vélo et autobus sur l'enquête ») :

| Enquête | Auto | Transport en commun | Vélo et marche |
| --- | --- | --- | --- |
| Montréal 2018 (ARTM) | 56,3 % | 25,3 % | 17,6 % |
| Québec-Lévis 2017 (CMQ et MTMD) | 78,5 % | 7 % | 10,4 % |

Les parts publiées sont ramenées à 100 % sur ces trois modes. Le reste du Québec prend l'enquête de Québec-Lévis.

Les camions sont une part des véhicules selon la classe de la rue (par exemple 1 % sur une rue résidentielle, 6 % sur une artère principale), modulée par heure. Un camion compte comme 2 voitures dans la charge d'une rue, comme un autobus.

## Affectation

Chaque heure, les voitures, les camions et les autobus sont affectés au réseau par la méthode des moyennes successives : chaque itération envoie les déplacements sur les chemins les plus rapides du moment, puis fait la moyenne avec les itérations précédentes. Le calcul s'arrête après 5 itérations au plus, ou plus tôt quand aucun tronçon ne dépasse 60 % de sa capacité, ou quand les volumes bougent de moins de 1 %.

Le temps de parcours d'un tronçon suit la fonction BPR : temps = temps libre × (1 + 0,15 × (volume / capacité)^4). S'y ajoute le retard à l'intersection du bout du tronçon.

Les voitures cherchent le chemin le plus rapide. Avec un coût par kilomètre au-dessus de 0, elles évitent aussi les détours ; la valeur du temps vient du guide d'analyse avantages-coûts du ministère des Transports et de la Mobilité durable (édition 2023, dollars de 2019) : 16,67 $ l'heure pour le conducteur et 15,95 $ pour un passager.

## Feux, arrêts et capacité (HCM)

- Un feu sans plan connu a un cycle de 90 s, dont 60 % du vert utile à l'axe principal. L'axe principal suit la direction de la rue de plus haute classe ; entre rues de même classe, la direction qui a le plus de voies. Les rues qui le croisent prennent le reste du vert. Chaque cycle perd 8 s en jaune et en rouge intégral. Le retard au feu suit la formule de Webster.
- Le débit de saturation de base aux feux est de 1 800 uvp/h par voie. Le Highway Capacity Manual 2000 (HCM) donne 1 900 ; Trafficity garde 1 800.
- Aux arrêts, la capacité d'un mouvement vient des créneaux dans le trafic prioritaire.
- Les ajustements du HCM (largeur des voies, stationnement sur rue, créneau par mouvement aux arrêts) sont désactivés par défaut, car ils changent les résultats. Une case des hypothèses les active. La largeur de voie de référence va de 2,4 à 4,8 m, un créneau critique de 1 à 15 s et un temps de suite de 1 à 10 s.
- Un avertissement s'affiche sous un mouvement dont le créneau critique est inférieur à la moitié du temps de suite : la capacité à l'arrêt monte alors avec le trafic à croiser. Les valeurs et les résultats restent tels que saisis.

## Niveau de service

Le niveau de service d'une approche va de A (fluide) à F (saturé), selon le retard moyen par véhicule, comme au HCM :

| Niveau | Feu (retard au plus) | Arrêt (retard au plus) |
| --- | --- | --- |
| A | 10 s | 10 s |
| B | 20 s | 15 s |
| C | 35 s | 25 s |
| D | 55 s | 35 s |
| E | 80 s | 50 s |

Au-delà, ou dès que la demande dépasse la capacité, le niveau est F.

## Recalage sur les comptages

Avec des comptages importés, la case « Recaler la demande sur les comptages importés » corrige la demande pour rapprocher le modèle des comptages. Un site où le modèle donne plus de 3 fois son comptage, ou moins du tiers, est ignoré pour l'heure. Le facteur de correction reste entre 0,1 et 10. L'écart entre modèle et comptage se lit avec l'indicateur GEH ([FAQ et glossaire](fr-FAQ-et-glossaire#geh)).

## Confiance des comptages

Chaque comptage montre sa source, sa date et un niveau de confiance dans sa fenêtre sur la carte, dans la section « Comptages réels » et dans le rapport.

    confiance = poids de la source × poids de la méthode × 0,5^(âge en années / demi-vie)

| Valeur | Par défaut |
| --- | --- |
| Demi-vie d'un comptage | 5 ans |
| Facteur d'âge sans date | 0,5 |
| Source | Ville de Montréal 1, MTMD 1, communauté 0,9, fichier importé 0,7 |
| Méthode | caméra 1, tube pneumatique 0,95, comptage manuel 0,95, inconnue 0,9 |
| Seuils | élevée à partir de 0,7, moyenne à partir de 0,4, faible sinon |

L'âge d'une année seule se compte depuis son milieu. La méthode n'est connue que pour les comptages de la communauté. Ces valeurs sont un choix de départ de Trafficity, sans source publiée. Elles se modifient dans « Hypothèses du modèle », section « Confiance des comptages ». La confiance ne change ni le calcul du trafic ni le recalage de la demande.

## Limites connues

- Un secteur de 1 km ne contient pas les longs trajets : les déplacements internes y sont plus courts qu'à l'échelle de la ville. Le panneau des hypothèses compare la distance simulée des déplacements de travail avec celle du recensement de 2021.
- Le modèle n'a pas de marche ni de piétons : les passages piétons sont affichés mais n'entrent pas dans le calcul.
- Les minuteries des feux ne sont publiées ni par Montréal ni par le Ministère : chaque feu part du plan par défaut, à ajuster ou à importer.
- Les autobus suivent la fréquence par défaut du modèle tant qu'aucun horaire GTFS n'est importé.
- Les résultats décrivent une journée de semaine type. Les fins de semaine, les travaux, les événements et la météo ne sont pas modélisés.
