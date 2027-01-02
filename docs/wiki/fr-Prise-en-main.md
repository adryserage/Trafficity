[English version](Getting-started)

<!-- Ouvrez Trafficity, importez un kilomètre carré de rues, fermez une rue et comparez le résultat au réseau actuel. Comptez 10 minutes dans la démo web. -->

# Prise en main

Cette page vous mène de l'ouverture de Trafficity à un premier scénario comparé au réseau actuel. Comptez 10 minutes dans la démo web.

## 1. Ouvrir Trafficity

Deux choix :

- La démo web, sans rien installer : https://trafficity-quebec.vercel.app. Elle garde 10 secteurs au plus et n'enregistre pas de fichier de projet ; l'impression du rapport et l'export CSV y sont désactivés. L'en-tête affiche « Trafficity · démo ».
- L'application de bureau (Windows, Linux, macOS). Quand une version fournit des installateurs, ils sont joints à cette version dans les [versions publiées](https://github.com/adryserage/Trafficity/releases). Ils ne sont pas signés : Windows et macOS affichent un avertissement à l'installation. Sans installateur publié, lancez Trafficity depuis le code source (Node.js 22 et npm) :

```sh
git clone https://github.com/adryserage/Trafficity.git
cd Trafficity
npm install
npm run dev
```

Ouvrez ensuite http://localhost:5173.

## 2. Choisir un secteur

La carte s'ouvre sur Montréal, découpée en cases de 1 km de côté (les lignes grises). La grille apparaît quelques secondes après l'ouverture.

![La carte au démarrage, avec la grille des cases de 1 km. Les onglets sont en bas à gauche de la carte, juste au-dessus du graphique de la journée, et y restent après l'import. L'échelle de distance est en haut à droite, sous les boutons + et −](images/grille.png)

La démo rouvre le travail de votre visite précédente. Pour repartir de zéro, cliquez sur l'icône de corbeille « Retirer le secteur » à droite de chaque secteur de la liste.

Le panneau de gauche suit le travail en quatre onglets : « Secteur », « Scénario », « Résultats » et « Données ». La barre du projet et l'avancement des calculs restent visibles au-dessus.

1. Déplacez la carte (glisser) et zoomez (molette ou boutons + et −) jusqu'au quartier qui vous intéresse.
2. Cliquez sur une case. Le panneau de gauche ouvre l'onglet « Secteur » et affiche « Case de 1 km² choisie sur la carte ». Sur la ligne en dessous, le bouton « Annuler », à côté de « Importer ce secteur », la désélectionne.
3. Cliquez sur « Importer ce secteur ». La carte zoome sur la case importée.

Trafficity télécharge la case depuis OpenStreetMap en deux étapes, chacune avec sa barre d'avancement en haut du panneau : « Étape 1 sur 2 : rues, feux et panneaux d'arrêt », puis « Étape 2 sur 2 : immeubles, commerces et lignes d'autobus ». Pendant l'étape 2, le secteur est déjà calculé une première fois sans les immeubles : Vélo et Autobus restent à 0.

Une barre « Cases voisines : 3 sur 8 », avec son pourcentage, peut apparaître sous les deux premières : Trafficity charge en plus les rues des cases autour, pour les afficher et lire leurs comptages. Elle n'entre pas dans le calcul ; vous pouvez continuer sans l'attendre.

La barre « Simulation de la journée, heure par heure », sous les autres, montre l'avancement du calcul de la journée en pourcentage. Attendez la fin des trois barres (étape 1, étape 2 et simulation) : tant que l'une d'elles est affichée, les chiffres sont incomplets. Vélo et Autobus restent à 0, et ceux de Voiture changent encore. Comptez de quelques secondes à une minute selon la case et votre ordinateur.

- La démo limite le nombre d'imports par minute. Si elle affiche « Trop d'imports en peu de temps », attendez une minute, puis cliquez de nouveau sur « Importer ce secteur ».

## 3. Lire la carte et les chiffres

![Le secteur calculé, vu de près après l'import : rues colorées selon leur charge et tableau des déplacements à 8 h](images/secteur.png)

- La carte colore chaque rue selon sa charge à l'heure choisie. Ouvrez « Légende » sous les onglets pour lire les couleurs. Ouverte, la légende fait remonter les onglets et la case « Passages piétons » vers le milieu de la carte ; refermez-la pour les ramener en bas.
- Les petits points noirs aux intersections sont les feux (« Feu de circulation » dans la légende). Les passages piétons sont dessinés comme sur la rue, en bandes blanches peintes sur la chaussée (« Passage piéton (bandes sur la chaussée) » dans la légende) ; un passage qu'aucune rue ne porte reste un cercle blanc bordé de noir (« Passage piéton hors d’une rue »). La case « Passages piétons », cochée par défaut sous les onglets, les affiche à partir du zoom 17, quand les rues sont dessinées à leur vraie largeur. Les passages piétons n'entrent pas dans le calcul.
- Les onglets « Voitures », « Vélos », « Autobus », « Niveau de service » et « Écart » changent ce que la carte montre. « Écart » ne s'active qu'avec un scénario.
- Le graphique du bas donne le retard des voitures pour chaque heure de la journée. Cliquez sur une barre pour passer à cette heure ; la carte et le panneau suivent.
- L'onglet « Résultats » du panneau de gauche porte l'heure choisie et le titre « réseau actuel » (par exemple « À 8 h réseau actuel »). Il donne les déplacements et la durée moyenne de chaque mode, le retard des voitures (en véhicules-heures), le nombre de tronçons saturés, les voitures-km, puis « Camions et camions-km » : deux valeurs, le nombre de camions et la distance qu'ils parcourent.
- « Déplacements impossibles », en rouge, apparaît quand des déplacements de l'heure n'ont aucun chemin dans le secteur (par exemple une zone que l'import a coupée du reste du réseau). Le calcul n'est pas en erreur : ces déplacements sont comptés à part, hors des autres chiffres.
- Les véhicules animés sur la carte montrent la circulation de l'heure ; ils n'entrent pas dans le calcul. À gauche du graphique, l'icône de pause, nommée « Arrêter les véhicules » au survol, les met en pause (elle devient une icône de lecture, « Animer les véhicules ») et le menu « Vitesse » (de ×0,5 à ×30) règle leur vitesse.

Cliquez sur une rue pour voir ses volumes à l'heure choisie, dans chaque sens, et la part de sa capacité qu'ils prennent.

### Au clavier

Tout le parcours de cette page se fait sans souris.

- Tab amène le focus sur la carte ; une mire en marque le centre. Les flèches déplacent la carte, à petits pas avec Maj ; + et − zooment. Entrée ou Espace choisit ce qui est sous la mire : une case, une rue, une intersection ou un immeuble.
- La section « Rues et intersections » de l'onglet « Secteur » donne les mêmes rues et intersections en liste. Tapez un nom dans « Filtrer par nom de rue », avec ou sans accents, puis ouvrez la fiche avec Entrée. Au-delà de 50 noms, « Précédents » et « Suivants » parcourent la liste.
- Pendant un tracé, Espace place un point et Entrée termine. Échap annule l'outil, ferme la fiche ou ferme le rapport.
- Les flèches changent d'onglet et, sur le graphique du bas, d'heure.

## 4. Faire un premier scénario

1. Cliquez sur une rue de la carte, de préférence une rue chargée (orange ou rouge) : fermer une petite rue ne change presque rien. Une fiche s'ouvre à droite de la carte (par-dessus la carte dans une fenêtre étroite), avec le nom de la rue, son type (rue résidentielle, artère principale…), sa longueur et ses volumes. Cliquez loin des carrefours : un clic près d'un carrefour ouvre la fiche de l'intersection, titrée elle aussi du nom des rues qui s'y croisent, avec « Virages permis », « Déplacer l'intersection » et « Supprimer l'intersection ». Fermez-la et cliquez plus au milieu de la rue.
2. Cliquez sur « Fermer la rue ». Le bouton devient « Rouvrir la rue » et la fiche affiche « Fermée dans ce scénario ». Après le recalcul, les volumes de la rue passent à 0 et la colonne « Capacité » affiche « n/d » : une rue fermée n'a plus de capacité, la part qu'en prennent les volumes ne se calcule pas.
3. Attendez le recalcul, qui prend quelques secondes. Ouvrez l'onglet « Scénario » du panneau de gauche : le changement y apparaît sous la forme « Fermer » suivi du nom de la rue. Le nombre de changements s'affiche à la fin du résumé du secteur, dans l'onglet « Secteur » (« 17 lignes, 1 changement »).

![La fiche d'une rue, avec ses volumes et les changements possibles](images/rue.png)

La fiche permet aussi de changer le sens de circulation et la limite de vitesse, et de retirer la rue du réseau (« Supprimer la rue », au bas de la fiche). Le reste est dans des sections à déplier : « Voies et virages » (nombre de voies, voies de virage), « Vélo et stationnement » (aménagement cyclable, stationnement sur rue) et « Nom et tracé » (« Nom de la rue », « Modifier le tracé »). Le détail est dans [Scénarios et rapports](fr-Scenarios-et-rapports).

## 5. Comparer

Dès le premier changement, l'onglet « Résultats » du panneau de gauche porte le titre « scénario comparé au réseau actuel » et affiche l'écart sous chaque chiffre.

1. Cliquez sur l'onglet « Écart » de la carte. Elle montre où le trafic des voitures change par rapport au réseau actuel : en rouge, les rues qui gagnent des voitures ; en bleu, celles qui en perdent ; en gris clair, celles qui ne changent pas. La rue fermée est en gris foncé.
2. Lisez les écarts dans l'onglet « Résultats ». Un écart en rouge est une dégradation : durée moyenne plus longue, pour chaque mode (Vélo et Camion compris), retard ou tronçons saturés en hausse. Un écart en bleu est une amélioration (durée, retard ou tronçons saturés en baisse). Les écarts de déplacements et de kilomètres restent en gris, et un chiffre qui ne bouge pas affiche « sans changement ».
3. Le graphique du bas montre deux barres par heure : le réseau actuel en gris et le scénario en noir.

Pour revenir en arrière, cliquez sur « Revenir au réseau actuel » dans l'onglet « Scénario », ou retirez un changement avec la flèche de retour à droite de sa ligne, nommée « Annuler ce changement » au survol.

## 6. Produire le rapport

Ouvrez l'onglet « Résultats », puis cliquez sur « Rapport ». Le bouton reste inactif tant que le calcul n'est pas fini. Le rapport donne les hypothèses, les changements du scénario, les indicateurs heure par heure, la comparaison avec le réseau actuel et la validation contre les comptages. Sans comptage importé, la validation affiche « Aucune validation : pas de comptage. » Le rapport se ferme avec le bouton « Fermer » en haut ou la touche Échap. Dans l'application de bureau, il s'imprime ou s'enregistre en PDF, et chaque tableau s'exporte en CSV.

## Et ensuite

- Enregistrer votre travail (application de bureau) : menu « Enregistrer sous… », qui crée un fichier `.trafficity`. « Ouvrir un projet » le relit. Un fichier avec une valeur hors de ses bornes ou un élément brisé est refusé avec un message qui le nomme ; un détail illisible, comme l'horaire d'un autobus, est retiré. La sauvegarde gardée par le navigateur est plutôt réparée : une valeur hors de ses bornes revient à sa valeur par défaut, et seul l'élément fautif est retiré.
- Rapprocher le modèle de la réalité : importez des comptages, des horaires GTFS ou une matrice Origine-Destination depuis l'onglet « Données » ([Les données](fr-Les-donnees)).
- Comprendre un résultat : [Le modèle](fr-Le-modele) explique chaque étape du calcul et la section « Hypothèses du modèle », au bas de l'onglet « Données », montre chaque valeur.
