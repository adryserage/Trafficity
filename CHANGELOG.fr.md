[English version](CHANGELOG.md)

# Journal des changements

Les changements visibles pour les utilisateurs de Trafficity, version par version. Les téléchargements sont sur la [page des versions](https://github.com/adryserage/Trafficity/releases).

## À venir

### Ajouté

- Le guide est aussi sur le [site](https://adryserage.github.io/Trafficity/guide/), en français et en anglais. « À propos » y mène.

### Corrigé

- Dans un navigateur sans WebGL2, l'application reste affichée et explique pourquoi la carte manque. Avant, la page était vide.
- Couper une rue après avoir déplacé une de ses intersections place la nouvelle intersection à l'endroit du clic. Avant, elle tombait sur l'ancien tracé.
- Avec « Ajouter une rue », choisir deux fois le départ ne crée plus de rue sans longueur, et une rue finie par un double-clic s'arrête à l'endroit du clic. Avant, elle le dépassait puis revenait.
- Quand l'application ne peut pas lire les trajets des véhicules, elle retire ceux de l'ancien calcul de la carte et affiche un message. Avant, ils restaient sans avertissement. Le message dit comment retrouver l'animation et disparaît dès qu'un autre secteur est affiché. Pendant ce temps, la carte ne montre ni feux animés ni heure simulée.
- Avec « Modifier le tracé », un double-clic hors du secteur ne termine plus la forme sans son dernier point : les points restent.
- Annuler un changement pendant un calcul ne fige plus l'animation. Les véhicules reviennent avec le résultat des rues affichées.
- Un fichier de comptages enregistré par Excel en français garde ses accents. Avant, les noms de rues les perdaient, et un fichier avec une colonne `véhicules` était refusé.
- Les hypothèses du rapport distinguent les approches en cédez-le-passage de celles à l'arrêt. Avant, les entrées d'un carrefour giratoire y comptaient comme des arrêts.
- Un nouveau secteur prend le nom de ses deux plus longues rues. Avant, il prenait celui des rues tracées avec le plus de points.
- À un feu où se croisent deux rues de même classe, une seule a le vert à la fois. Avant, les deux avaient ensemble le vert de l'axe principal, ce qui sous-estimait les retards. L'axe principal est maintenant celui qui a le plus de voies, et une rue qui change de classe au feu garde le même vert des deux côtés. Les retards des secteurs existants changent.
- La fiche d'un feu nomme l'axe principal, et son vert utile tient compte du virage à gauche protégé.
- Changer la vitesse, les voies, le sens, le nom, la voie cyclable ou le tracé d'une rue coupée ne remet plus l'autre moitié à son état d'avant. Déplacer une intersection une seconde fois ne décale plus les coupes faites depuis le premier déplacement.
- Sans le modèle de poursuite, un véhicule ne s'arrête plus un instant quand celui de devant passe à la rue suivante.

### Modifié

- Le calcul du trafic prend environ 15 % de temps processeur en moins et donne les mêmes résultats.

## 0.3.0 (2026-12-28)

### Ajouté

- L'application s'utilise au clavier seul : choisir une case, une rue ou une intersection au centre de la carte, tracer une rue, déplacer une intersection, changer de vue et d'heure. La liste « Rues et intersections » ouvre la fiche d'une rue ou d'une intersection par son nom.

### Modifié

- Sur un écran large, la fiche d'une rue ou d'une intersection s'ouvre à côté de la carte, et la rue choisie reste visible.
- La charge des rues ressort sur la carte d'un secteur. Les immeubles sont neutres et prennent la couleur de leur type quand on zoome, les flèches de sens apparaissent sur la rue survolée ou sélectionnée, et les bandes et pistes cyclables pâlissent hors de l'onglet « Vélos ».
- Dans le panneau de gauche, un bouton jaune montre l'étape suivante : importer la case, ajouter une rue, puis ouvrir le rapport. Les boutons moins importants, comme « Annuler » et « À propos », perdent leur bordure.
- L'interface utilise cinq tailles de texte, et le jaune ne marque que la sélection et l'action principale. L'application et la page de présentation ont les mêmes couleurs et le même signe devant le nom. `DESIGN.fr.md` décrit l'ensemble.
- Le panneau de gauche est découpé en quatre onglets : « Secteur », « Scénario », « Résultats » et « Données ». Choisir une case sur la carte ouvre « Secteur », et prendre un outil ouvre « Scénario ». Les hypothèses du modèle et la conduite des véhicules sont au bas de « Données ».
- Les formats de fichiers et la liste des lignes d'autobus sont repliés et s'ouvrent à la demande.

### Corrigé

- La fiche d'une rue, la couleur des rues et le rapport volume sur capacité (v/c) des approches comptent maintenant les camions, comme le calcul du trafic. Certaines rues changent de couleur, et une approche que ses camions chargent au-delà de sa capacité passe au niveau F.
- Au clavier, retirer un feu ou le dernier arrêt d'une intersection garde le focus dans sa fiche.

## 0.2.0 (2026-12-26)

### Ajouté

- Chaque comptage montre maintenant sa source, sa date et un niveau de confiance : dans sa fenêtre sur la carte, dans la section « Comptages réels » et dans le rapport. La confiance vient de la source, de la méthode et de l'âge du comptage, et chaque valeur de la règle se modifie dans « Hypothèses du modèle ». Elle ne change ni le calcul du trafic ni le recalage de la demande. Un fichier CSV de comptages peut maintenant donner une date (`AAAA` ou `AAAA-MM-JJ`).
- « Signaler une erreur de réseau », dans la fiche d'une rue ou d'une intersection, copie votre description et ouvre une note OpenStreetMap à cet endroit. Rien ne part tant que vous n'y envoyez pas la note.

### Corrigé

- L'en-tête du rapport ne dit plus « Aucun comptage » quand le secteur a des comptages sans date : il dit « date inconnue », à côté des années connues s'il y en a.
- Dans l'application de bureau, les quatre liens vers les pages de téléchargement des horaires d'autobus (STM, RTC, Données Québec et STL) s'ouvrent maintenant dans le navigateur.
- Le texte des boutons d'import reste à côté de son icône.
- Dans l'animation, le nombre d'autobus montrés pour une ligne ne dépend plus de l'ordre de ses rues dans les données.

## 0.1.8 (2026-12-25)

### Modifié

- Les installateurs Windows, macOS et Linux sont de nouveau publiés, pour la première fois depuis la 0.1.2. Ils apportent les changements des versions 0.1.3 à 0.1.7, sorties seulement en code source et dans la démo web.
- Le développement se fait maintenant dans ce dépôt : une PR acceptée est fusionnée dans `main` et sort avec la version suivante.

## 0.1.7 (2026-12-10)

### Modifié

- Dans le README public, le badge des vues est sous le titre et le graphique passe dans une dernière section « Visites ». Le graphique trace maintenant le total cumulé des vues en courbe au trait de croquis, avec des libellés anglais dans le README anglais.

## 0.1.6 (2026-12-10)

### Ajouté

- Le README du dépôt public affiche le nombre de vues de la démo web et un graphique des vues par jour, lus dans OpenPanel et mis à jour dans l'heure.

## 0.1.5 (2026-12-10)

### Modifié

- Le README du dépôt public montre trois captures de l'application et un lien vers la démo web.

## 0.1.4 (2026-12-10)

### Ajouté

- La démo web compte ses visites avec OpenPanel, sans témoin : une vue de page par chargement, avec l'adresse de la page, son titre et le site d'où vient le visiteur. Rien ne part quand le navigateur demande de ne pas être suivi (Global Privacy Control ou Do Not Track), et l'application de bureau n'envoie rien.

### Modifié

- Le bouton « Simuler tous les secteurs », au bas de la liste des secteurs et hors de l'écran dès qu'il y en a quelques-uns, devient « Recalculer tous les secteurs » dans la barre du projet, à côté de « Tout réinitialiser ». Il s'affiche dès deux secteurs et calcule chaque secteur dont les résultats manquent ou ne suivent plus ses données.

## 0.1.3 (2026-12-10)

### Modifié

- Les passages piétons ressemblent maintenant à ceux de la rue : des bandes blanches peintes sur la chaussée, parallèles à la circulation, visibles dès le zoom 17. Un passage qu'aucune rue ne porte reste un point blanc cerclé de noir. Le modèle ne se sert toujours pas des passages.

### Corrigé

- À un carrefour de deux routes à chaussées séparées, où OpenStreetMap pose un feu sur chacun des quatre croisements, une voiture s'arrête maintenant à un seul feu au lieu de deux. Les courts tronçons à l'intérieur du carrefour, de 30 m au plus entre deux de ses feux, n'ajoutent plus de retard au feu et ne réduisent plus la capacité. La carte montre un feu par approche, au bord du trottoir, et dans l'animation les quatre feux changent ensemble.
- Dans l'animation, une voiture arrêtée par un feu rouge ou un arrêt attend maintenant avant la rue qu'elle croise, et non au milieu du carrefour. Une voiture déjà engagée quand le feu passe au rouge dégage le carrefour.
- Horaires d'autobus préchargés : deux sociétés qui ont une ligne de même numéro, comme la 44 de la STM et la 44 du RTL, s'additionnent maintenant sur une rue commune. Elles recevaient la moyenne de leurs fréquences, donc la rue avait trop peu d'autobus. Le préchargement reste désactivé par défaut.

## 0.1.2 (2026-12-08)

### Nouveau

- Les comptages de Montréal donnent maintenant les volumes observés de chaque mouvement tournant, comparés aux mouvements du modèle de même nom. Dans l'agglomération de Montréal, les mouvements sont nommés selon la grille de rues, tournée de 57° par rapport au nord, comme sur les feuilles de comptage de la Ville : une auto qui va tout droit vers l'est de la grille est `EBT`. La fiche d'intersection et le rapport prennent ces codes et le disent. Les comptages déjà importés restent tels quels jusqu'à un nouvel import.
- Horaires d'autobus fournis par le serveur du projet, désactivés par défaut et activés seulement dans une version construite pour cela : l'import d'un secteur ou d'un groupe demande alors les horaires d'autobus de chaque case, société par société (STM, RTC, RTL, STL et exo), cite chaque société dans le panneau et le rapport, et le bouton « Retirer les horaires préchargés » les retire. Sans cela, l'application ne demande rien et donne les mêmes résultats.
- Réglages de la capacité des carrefours : un avertissement s'affiche sous un mouvement dont le créneau critique est inférieur à la moitié du temps de suite, parce que la capacité à l'arrêt monte alors avec le trafic à croiser. Les valeurs et les résultats restent les mêmes.

### Modifié

- Un groupe de secteurs compte maintenant jusqu'à 10 cases, au lieu de 4.
- L'application de bureau importe maintenant les données d'OpenStreetMap par le serveur du projet, avec les serveurs Overpass publics en secours. Avant, elle interrogeait seule ces serveurs publics saturés et affichait souvent « Les serveurs OpenStreetMap ne répondent pas pour le moment ». L'application envoie une requête à la fois, le secteur demandé avant ses voisins, et quand un serveur est occupé elle réessaie après 10, 30 puis 60 secondes en affichant « Serveur OpenStreetMap occupé, nouvel essai dans N s ».
- Le virage à droite au rouge suit maintenant la limite de l'agglomération de Montréal tirée d'OpenStreetMap. Il est interdit par défaut à Verdun, à Pointe-Saint-Charles, à L'Île-des-Sœurs et à Montréal-Nord, qui tombaient hors de l'ancien contour, et permis à Pont-Viau, à Laval. Une règle posée sur une intersection passe toujours en premier.
- « Simuler tous les secteurs » lance maintenant un seul calcul à la fois et relit chaque secteur à son tour, ce qui saute un secteur retiré entre-temps. Le cliquer pendant un calcul ne calcule plus deux fois le même secteur, ne fait plus disparaître sa barre de progression trop tôt et ne ramène plus le scénario d'une modification déjà retirée.
- L'import GTFS mesure maintenant la distance d'un arrêt au tracé même de la rue. Un arrêt au milieu d'une longue rue droite ne passe plus pour hors du réseau et va à la rue la plus proche, et l'appariement des arrêts est environ 18 fois plus rapide sur un grand secteur de Montréal. Les secteurs déjà importés restent tels quels jusqu'à un nouvel import du fichier GTFS.
- L'import GTFS ne garde que les lignes d'autobus : les lignes de métro, de train et de taxi collectif du fichier sont écartées.
- Avec l'outil feu ou arrêt actif, la carte montre maintenant les emplacements possibles en quelques millisecondes. Sur un secteur de 3 km à Montréal, chaque changement prenait plus de 3 secondes.
- L'import d'un grand secteur est plus rapide : les passages piétons, les dispositifs de modération de la circulation et les passages à niveau sont rattachés à leur rue beaucoup plus vite, avec les mêmes résultats.

### Corrigé

- À l'import d'un secteur, la place des arrêts, des cédez-le-passage et des feux ne dépend plus de l'ordre de la réponse d'OpenStreetMap. Quand deux intersections sont aussi proches l'une que l'autre, le contrôle va à la plus à l'ouest, puis à la plus au sud. Quand deux approches sont aussi proches d'un panneau, il va à une rue qui amène des autos à l'intersection : un panneau ne se perd plus sur une rue à sens unique qui s'en éloigne. Les secteurs déjà importés gardent leurs contrôles jusqu'à un nouvel import.
- Les autobus ne sont plus comptés en double quand un fichier GTFS a deux lignes lettrées comme `34E` et `34O` qui sont les deux sens d'une même ligne, c'est-à-dire qu'un même réseau d'OpenStreetMap a les deux. Une rue parcourue par les deux reçoit maintenant dans chaque sens leur moyenne au lieu de leur somme, ce qui change aussi la circulation calculée à cet endroit, et l'animation suit. Pour un secteur importé avec la version 0.1.1 ou une version plus ancienne, importez le fichier GTFS de nouveau.
- Import GTFS : quand le fichier a deux lignes lettrées comme `34E` et `34O` sans `34`, les autres lignes d'autobus du même numéro dans ce réseau d'OpenStreetMap (`34`, `34-N`) reçoivent maintenant un des deux horaires, choisi selon leurs arrêts, au lieu de la fréquence par défaut. Importez le fichier GTFS de nouveau pour corriger un secteur.
- Import GTFS : quand le fichier a la ligne `34E` sans `34O` ni `34` et qu'un même réseau d'OpenStreetMap a les lignes d'autobus `34E` et `34O`, tous les sens de la ligne reçoivent maintenant l'horaire. Avant, `34O` gardait la fréquence par défaut : une rue parcourue par les deux comptait l'horaire et cette fréquence. Importez le fichier GTFS de nouveau pour corriger un secteur.
- Sans fichier GTFS, les autobus ne sont plus comptés en double sur une rue à double sens quand OpenStreetMap décrit une ligne par une relation par sens (`1` et `1`, `107-N` et `107-S`) : chaque sens de la rue reçoit maintenant une fois la fréquence par défaut, ce qui change aussi la circulation calculée à cet endroit, et l'animation ne montre plus les autobus de la ligne en double. Les secteurs déjà importés restent tels quels jusqu'à un nouvel import.
- Quand plusieurs lignes du GTFS veulent la même ligne d'autobus d'OpenStreetMap, leur ordre dans `routes.txt` ne décide plus laquelle l'obtient. Le numéro passe d'abord, puis la plus grande part d'arrêts près de ses rues, puis le plus petit `route_id`. Les secteurs déjà importés restent tels quels jusqu'à un nouvel import du fichier GTFS.
- L'animation de la circulation ne montre plus environ le double d'autobus quand un horaire GTFS est porté par deux lignes OpenStreetMap, souvent une par sens. Deux lignes d'un même numéro qui passent par les mêmes rues montrent maintenant les autobus d'une seule ligne à la moyenne de leurs fréquences. La circulation calculée ne change pas.
- Import d'un secteur : les trottoirs, escaliers, allées de service et voies privées ou interdites ne coupent plus les rues qu'ils touchent. Une rue nouvellement importée a des tronçons moins nombreux et plus longs : un dispositif de modération ralentit donc une plus grande longueur et les résultats de simulation peuvent changer un peu. Les secteurs déjà enregistrés restent tels quels jusqu'à leur prochain import.
- Quand une ligne du GTFS est rattachée par ses arrêts et que plusieurs lignes d'autobus d'OpenStreetMap en ont autant près de leurs rues, l'ordre des données d'OpenStreetMap ne décide plus laquelle reçoit l'horaire : le plus petit numéro de relation est choisi. Les secteurs déjà importés restent tels quels jusqu'à un nouvel import du fichier GTFS.
- Les autobus ne sont plus comptés en double quand un fichier GTFS publie une ligne par sens sous le même numéro, comme la STL à Laval. Une rue parcourue par les deux lignes reçoit maintenant dans chaque sens leur moyenne au lieu de leur somme, ce qui change aussi la circulation calculée à cet endroit. Un horaire déjà importé reste tel quel jusqu'à un nouvel import.
- L'import d'un fichier GTFS rattache maintenant les lignes d'autobus d'OpenStreetMap dont le numéro porte le sens (`44-N`, `100 S`, `12O`), comme à Montréal, à Laval et chez exo. Avant, ces lignes gardaient la fréquence par défaut et une deuxième ligne était créée sur les mêmes rues : les autobus comptaient deux fois. Importez le fichier GTFS de nouveau pour corriger un secteur.
- L'import des comptages de Montréal ne coupe plus un comptage en deux quand des espaces entourent sa référence (`Id_Reference`) ou sa date (`Date`) sur certaines lignes seulement, ce qui pouvait laisser des heures vides. Ces espaces ne changent plus non plus lequel de deux comptages du même jour est retenu. Les comptages déjà importés restent tels quels jusqu'à un nouvel import.
- Dans les fichiers CSV du rapport, un texte qui commence par `=`, `+`, `-`, `@`, une tabulation ou un saut de ligne, comme un nom de rue ou de site de comptage, est maintenant précédé d'une apostrophe, pour qu'Excel ne le lise pas comme une formule. Les nombres sont écrits comme avant.
- Une voie OpenStreetMap de moins de deux points distincts, une erreur de saisie, ne coupe plus en deux la rue qui passe par son point. Un ralentisseur couvre de nouveau tout le tronçon. Les secteurs déjà importés gardent la coupure jusqu'à un nouvel import.
- L'import des comptages de Montréal ne crée plus deux lieux pour une même intersection quand des espaces entourent son identifiant (`Id_Intersection`) sur certaines lignes seulement, par exemple dans un fichier modifié à la main. Les comptages déjà importés restent tels quels jusqu'à un nouvel import.
- Quand un fichier de comptages de Montréal place une intersection à plusieurs positions, de part et d'autre du bord de la zone chargée, le site est maintenant gardé ou écarté en entier, selon sa position (la plus à l'ouest, puis la plus au sud, de son comptage le plus récent). Avant, seules les lignes dans la zone étaient lues, ce qui pouvait laisser des heures vides ou ramener un comptage plus ancien. Les comptages déjà importés restent tels quels jusqu'à un nouvel import.
- À l’ouverture d’un projet dont une ligne d’autobus créée depuis un fichier GTFS est illisible, le nombre de lignes créées depuis les arrêts baisse maintenant. Avant, la ligne était retirée mais restait comptée. Un projet déjà enregistré ainsi est corrigé à l’ouverture.
- À l’ouverture d’un projet où une ligne d’autobus reliée à OpenStreetMap par un fichier GTFS, ou son horaire, est illisible, le nombre de lignes reliées affiché baisse maintenant. Avant, l’élément était retiré mais la ligne restait comptée. Un projet déjà enregistré ainsi est corrigé à l’ouverture.
- Dans un fichier de comptages de Montréal où un même comptage donne à une intersection plusieurs noms ou positions, l'ordre des lignes ne choisit plus ceux du site : le premier nom dans l'ordre des caractères (noms blancs mis à part) et la position la plus à l'ouest, puis la plus au sud. Les comptages déjà importés restent tels quels jusqu'à un nouvel import.
- L'import des comptages, d'un fichier CSV ou des données de Montréal, ignore maintenant une ligne dont la latitude est hors de -90 à 90 ou la longitude hors de -180 à 180. Avant, un fichier CSV pouvait ajouter au secteur un lieu à une position impossible. Les comptages déjà importés restent tels quels.
- L'import des comptages de Montréal ne perd plus le comptage le plus récent quand le fichier contient une date qui n'est pas écrite `AAAA-MM-JJ`, par exemple `31/12/2020` ou `n/d`. Une telle date est maintenant traitée comme une date vide : le comptage est gardé sans année et passe après tout comptage daté de la même intersection. Les espaces autour d'une date sont ignorés. Les comptages déjà importés restent tels quels jusqu'à un nouvel import.
- Quand l'horaire illisible d'une ligne d'autobus créée par un import GTFS est retiré avant l'arrivée du contexte du secteur, les autres routes du fichier GTFS gardent le leur. Avant, une route en attente du contexte pouvait perdre son horaire au profit d'une route plus loin dans le fichier GTFS. Un projet déjà enregistré après ce retrait est aussi corrigé, tant que son contexte n'est pas arrivé.
- Un nombre énorme de passages d'autobus par heure, saisi dans les réglages ou écrit dans un fichier de projet ou dans la sauvegarde du navigateur, ne donne plus de volumes d'autobus infinis. Une heure compte maintenant au plus 1 000 000 de passages. Un fichier de projet dont le réglage dépasse ce nombre est refusé, et la sauvegarde du navigateur revient à la valeur par défaut. Une ligne dont l'horaire le dépasse prend la fréquence par défaut. Une allure d'horaire ou une fréquence extrême ne donne plus non plus de temps moyen infini en transport en commun.
- Un sommet de rue ou une intersection très loin du secteur, par exemple à 0, 0 dans un fichier de projet, ne fige plus le calcul.
- L'import des comptages de Montréal ignore maintenant une ligne dont la classe de véhicule (`Code_Banque`) est inconnue, vide ou absente. Avant, une telle ligne pouvait compléter une heure qui n'avait que trois quarts d'heure de données, ou faire remplacer un comptage complet par un plus récent. Les comptages déjà importés restent tels quels jusqu'à un nouvel import.
- Une ligne d'autobus abîmée, dans un fichier de projet ou dans la sauvegarde du navigateur, ne fait plus échouer le calcul, le panneau du transport en commun ni l'import GTFS. Une ligne illisible ou à l'identifiant répété est retirée, et un numéro ou un nom illisible est réparé.
- Dans les hypothèses du modèle, renommer une ligne `landuse` par un nombre entier comme `12` ne la fait plus sauter en tête de liste. Ce nom est maintenant refusé et le champ reprend l'ancien.
- Dans un fichier de comptages de Montréal, l'ordre des lignes ne choisit plus les chiffres d'une intersection quand un même identifiant de comptage porte deux dates ou deux intersections, ou quand deux comptages ont la même intersection et la même date. Les premiers restent séparés ; dans le second cas, celui au plus grand identifiant est gardé.
- Un passage piéton cartographié sur une jonction est maintenant rattaché au même tronçon quel que soit l'ordre de la réponse OpenStreetMap : celui dont le chemin OpenStreetMap a le plus petit identifiant. La rue la plus proche affichée dans son infobulle ne dépend plus de cet ordre. Les secteurs déjà importés gardent leur accrochage jusqu'à un nouvel import.
- Un fichier `.trafficity` enregistré par la version 0.1.0 ou 0.1.1 avec un comptage négatif s'ouvre : cette heure est lue comme non comptée.
- Un tel comptage gardé dans la sauvegarde du navigateur est aussi lu comme non compté à la reprise du projet. Avant, il pouvait afficher « GEH NaN » et fausser le calage.
- Quand plusieurs ralentisseurs sont cartographiés sur un même tronçon, celui-ci garde maintenant le plus lent aux vitesses par défaut (le dos d'âne d'abord), quel que soit l'ordre de la réponse OpenStreetMap. Avant, un secteur et un groupe de secteurs pouvaient en garder des différents. Les secteurs déjà importés gardent leur type jusqu'à un nouvel import.
- Un fichier de projet ou une sauvegarde du navigateur dont l'horaire d'une ligne d'autobus est illisible ou négatif s'ouvre maintenant sans faire échouer le panneau du transport en commun ni le calcul. Cette ligne prend la fréquence par défaut du modèle, et un nouvel import du fichier GTFS ramène son horaire.
- Une intersection sans longitude ou latitude lisible, dans un fichier de projet ou dans la sauvegarde du navigateur, ne donne plus de longueurs de rue fausses ou absentes et ne fait plus échouer le rapport. Elle reste à sa place dans la liste et reprend la position du bout d'une rue qui y aboutit, sinon celle du centre du secteur.
- Un ralentisseur ou un passage à niveau cartographié exactement sur une jonction va maintenant au même tronçon quel que soit l'ordre de la réponse OpenStreetMap : celui dont le chemin OpenStreetMap a le plus petit identifiant. Les secteurs déjà importés gardent leur accrochage jusqu'à un nouvel import.
- Une vitesse à vélo négative ne fait plus apparaître de cyclistes, et des hypothèses extrêmes du choix modal ne font plus disparaître des déplacements ni donner des totaux illisibles. La vitesse à vélo va de 1 à 100 km/h, le poids d'une minute de 0 à 100, les préférences de -1 000 à 1 000, l'équivalent voiture d'un camion de 1 à 100, et la marche jusqu'à l'arrêt ne peut plus être négative. Un fichier hors de ces bornes est refusé.
- Un immeuble ou un lieu dont la position est très loin des rues, dans un fichier de projet ou dans la sauvegarde du navigateur, ne fige plus le calcul.
- Retirer un immeuble n'en retire plus un autre de même identifiant. Un fichier de projet qui répète l'identifiant d'un immeuble dans un secteur ou un groupe est maintenant refusé ; dans la sauvegarde du navigateur, seul le premier de ces immeubles est gardé.
- Un point marqué `traffic_calming=no` dans OpenStreetMap, comme un passage piéton, ne ralentit plus la rue comme le ferait un apaisement. Les secteurs déjà importés gardent ce ralentisseur jusqu'à un nouvel import.
- Un nom de rue qui n'est pas un texte, dans un fichier de projet ou dans la sauvegarde du navigateur, ne fait plus échouer les infobulles de la carte ni l'inspecteur. La rue est traitée comme sans nom.
- Un passage piéton abîmé, dans un fichier de projet ou dans la sauvegarde du navigateur, ne fait plus échouer la couche des passages de la carte ni son résumé. Un passage illisible est retiré et les autres renseignements illisibles sont réparés. Un type de passage comme `constructor` s'affiche maintenant tel quel.
- Les voies réservées aux autobus écrites dans un fichier de projet ou dans la sauvegarde du navigateur sur une rue fermée aux autos, comme une piste cyclable, ou avec un nombre illisible, sont maintenant retirées. L'inspecteur n'y annonce plus de voie réservée.
- L'import d'un secteur ne compte plus deux fois un point qu'OpenStreetMap renvoie plus d'une fois, comme un commerce qui a aussi `amenity=`, un arrêt d'autobus avec abri ou un passage piéton surélevé. Un commerce cartographié comme stationnement ou station de vélos en libre-service n'ajoute plus de point d'activité en plus. Les secteurs déjà importés gardent leurs doublons jusqu'à un nouvel import.
- Un fichier de projet dont un tronçon n'a pas ses extrémités ou son tracé ne s'ouvre plus pour ensuite faire échouer le calcul : il est refusé. Les feux, arrêts, virages interdits et règles de virage à droite au feu rouge qui nomment une intersection ou une rue absente du réseau sont retirés. Dans le projet enregistré dans le navigateur, un tronçon sans extrémité reste à sa place sans circulation, et un tronçon sans tracé est dessiné en ligne droite.
- Un fichier de projet ou une sauvegarde du navigateur dont le réseau n'a pas de date d'import lisible ne fait plus échouer le rapport d'étude et n'y met plus une fausse date comme 1969-12-31. La date reste vide.
- Dans l'animation, une ligne d'autobus dont les rues ne sont pas reliées entre elles, ou sont des sens uniques qui se font face ou partent en sens opposés, montre maintenant des autobus.
- Un stationnement sur rue abîmé dans un fichier de projet ou dans la sauvegarde du navigateur ne compte plus comme des autos garées, ce qui baissait la capacité quand les ajustements HCM sont activés. Un stationnement sans deux côtés lisibles est retiré ; avec deux côtés lisibles et une source illisible, les côtés sont gardés et notés comme valeur par défaut.
- Un nombre de voies presque nul dans un fichier de projet ou dans la sauvegarde du navigateur ne donne plus de temps de parcours ni de retards infinis ou illisibles. Le calcul compte au moins 0,001 voie pour un sens ouvert.
- Une largeur de voie abîmée dans un fichier projet ou dans la sauvegarde du navigateur ne donne plus de capacités ni de retards faux, négatifs ou absents quand les ajustements HCM sont activés. Une largeur hors de 2,4 à 4,8 m est retirée.
- Une rangée de `calendar.txt` d'un GTFS dont la date de début ou de fin est vide ou illisible est maintenant ignorée. Avant, son service pouvait rouler sans limite de ce côté et changer la journée type.
- Dans un groupe de secteurs, une modification d'un morceau de rue de longueur nulle, laissé par une coupe au bout d'un morceau, ne passe plus à un autre morceau sans avis. Quand le groupe ne peut pas savoir de quel morceau il s'agit, la modification n'est pas reportée et un avis la nomme.
- Dans l'animation, une ligne d'autobus dont le trajet OpenStreetMap suit aussi une piste cyclable ne perd plus ses autobus.
- Un groupe de secteurs se rouvre maintenant quand une modification de voies d'un secteur dépasse ce que permettent les rues du groupe. Cette modification n'est pas reportée, et le groupe le signale dans ses avertissements.
- Dans un groupe de secteurs, une modification sans effet dans son secteur, parce que la rue ou l'intersection qu'elle nomme a été annulée, n'est plus reportée : elle est signalée dans les avis du groupe. Un feu annulé de cette façon pouvait réapparaître dans le groupe.
- Un immeuble abîmé dans un fichier projet ou dans la sauvegarde du navigateur ne fait plus échouer le calcul et ne change plus les débits sans message. Un fichier dont un immeuble n’a pas d’identifiant ou de position lisible est refusé ; dans la sauvegarde du navigateur, cet immeuble est retiré. Les autres informations illisibles sont réparées.
- Dans un groupe de secteurs, la capacité corrigée d'un stationnement ne peut plus passer à un autre de même identifiant OpenStreetMap et de même centre. Trafficity garde maintenant si un stationnement est un point ou une surface dans OpenStreetMap, et ne reporte la correction que sur le même. Sinon, un avis la nomme. Les secteurs importés avant cette version n'ont pas cette information : quand plusieurs stationnements partagent les deux, la correction n'est pas reportée et un avis la nomme.
- Un GTFS dont les identifiants de service contiennent `|` ne peut plus donner une mauvaise journée type : deux ensembles de services différents sont maintenant toujours comptés à part.
- Un GTFS dont le calendrier contient une date vide ou illisible n'est plus refusé pour cette seule raison et ne bloque plus l'import : seules les vraies dates écrites `AAAAMMJJ` délimitent la période où chercher la journée type. Un service qui se termine le 31 décembre 9999 ne le bloque plus non plus.
- Dans le panneau « Stationnement hors rue », corriger une capacité ne change plus que ce stationnement. Avant, un autre stationnement de même identifiant OpenStreetMap changeait aussi.
- Un nombre de voies négatif ou illisible, ou un réglage de feu hors bornes, dans le réseau d'un fichier de projet ou de la sauvegarde du navigateur n'atteint plus le calcul. Le nombre de voies est mis à 0 et le feu reprend sa valeur par défaut.
- Une ligne d'autobus tracée sur des pistes cyclables ne donne plus accès au transport en commun aux lieux près de ces pistes. Une ligne dessert maintenant un lieu seulement depuis les rues où roulent ses autobus.
- Dans un groupe de secteurs, une modification d'arrêts dont la liste des approches qui cèdent le passage vaut `null` dans le fichier de projet est maintenant reportée, au lieu d'être signalée comme non reportée.
- Un nom de secteur ou de rue très long ne coupe plus un avertissement de groupe de secteurs : les noms sont raccourcis, et l'avertissement dit encore ce qui n'est pas reporté dans le groupe.
- Un fichier de projet dont une modification de voies ou de feu sort de ce que l'application permet de régler est maintenant refusé. Dans le projet enregistré dans le navigateur, cette modification est retirée, et une nouvelle rue revient à 1 voie.
- Un nombre d'étages énorme dans OpenStreetMap ne donne plus de débits infinis ou illisibles. La demande compte maintenant au plus 10 000 000 m² de plancher par immeuble, une hypothèse du modèle que vous pouvez changer.
- Un immeuble dont la surface de plancher est illisible ou négative, dans un fichier de projet ou dans la sauvegarde du navigateur, ne fausse plus les débits. Sa surface est mise à 0 m², comme l'affiche sa fiche.
- Un rythme de lieu concentré sur des heures où presque personne ne se déplace ne donne plus de débits infinis ou illisibles, ni d'animation vide.
- Un fichier de projet dont une modification a un champ absent ou une mauvaise valeur est maintenant refusé, au lieu de faire échouer le calcul. Dans le projet enregistré dans le navigateur, seule cette modification est retirée.
- La note « Stationnement hors rue » accorde maintenant ses noms avec les nombres : « 1 stationnement » et « 1 place » au lieu du pluriel.
- Un poids d'attraction ou un rythme de lieu très grand ne donne plus de débits infinis ou illisibles. Un poids d'attraction va maintenant jusqu'à 1 000 000 : un fichier au-dessus est refusé.
- Une modification « piste hors rue » porte maintenant ce nom dans la liste des changements et dans le rapport d'étude. Avant, elle était écrite « piste séparée ».
- Importés avant le contexte d'un secteur, les horaires d'une ligne d'autobus dont aucun arrêt n'est près d'une rue rejoignent maintenant la ligne OpenStreetMap du même numéro à l'arrivée du contexte.
- Un fichier `.trafficity` ou une sauvegarde du navigateur dont les renseignements sur les horaires sont illisibles s'ouvre maintenant : ces renseignements sont retirés, et un nouvel import du fichier GTFS les ramène.
- Un stationnement hors rue dont la capacité est illisible, dans un fichier de projet ou dans la sauvegarde du navigateur, ne fausse plus le total des places. La capacité est arrondie, ou mise à 0 et marquée « estimée ». Un fichier dont la liste des stationnements est illisible est refusé.
- Une décroissance avec la distance très forte ne fait plus disparaître les déplacements entre les zones : ils vont aux destinations les plus proches.
- Un GTFS qui répète l'identifiant d'un arrêt ou d'un voyage donne maintenant le même résultat quel que soit l'ordre de ses lignes.
- À l'import GTFS, une ligne d'autobus d'OpenStreetMap tracée seulement sur des pistes cyclables ne prend plus l'horaire de la ligne du même numéro : les autobus roulent sur les rues près de leurs arrêts.
- L'avertissement d'un groupe de secteurs sur la capacité d'un stationnement écrit maintenant « 0 place » et « 1 place » au lieu du pluriel.
- Un stationnement hors rue dont des renseignements sont illisibles, dans un fichier de projet ou dans la sauvegarde du navigateur, ne fait plus échouer le panneau du stationnement ni le groupe de secteurs. Un fichier dont un stationnement n'a pas d'identifiant ou de position lisible est refusé ; dans la sauvegarde du navigateur, seul ce stationnement est retiré.
- L'animation montre maintenant le trafic de transit, celui qui entre dans le secteur et en ressort, et suit les facteurs de recalage sur les comptages.
- Un GTFS qui ajoute et retire à la fois un service à la même date donne maintenant le même résultat quel que soit l'ordre de ses lignes : le service ne roule pas ce jour-là.
- Un GTFS sans la colonne `route_id` dans `routes.txt` ou `trips.txt` est maintenant refusé avec un message. Un GTFS qui n’a qu’une des deux colonnes de nom de ligne ne perd plus, à la réouverture du projet, les horaires en attente du contexte du secteur.
- Un fichier GTFS auquel manque une colonne nécessaire à la lecture est maintenant refusé avec un message qui nomme la colonne et le fichier. Avant, l'import pouvait donner des horaires faux ou aucune ligne, sans explication.
- Une rue au nombre de voies absurde, venu d’un fichier de projet ou d’OpenStreetMap, n’a plus une capacité infinie.
- Dans un fichier de projet ou une sauvegarde du navigateur abîmés, les identifiants de rues qui ne suivent pas leur place dans la liste sont maintenant renumérotés. Un fichier avec une entrée de rue tout à fait illisible est refusé avec un message.
- Comptages de Montréal : un mode (autos, camions, vélos ou autobus) sans ligne à l'un des quatre quarts d'une heure n'a plus de valeur à cette heure, au lieu d'un total partiel ou de 0. Les lignes de piétons ne complètent plus un quart d'heure. Importez de nouveau les comptages pour appliquer ce changement à ceux déjà importés.
- Dans une fenêtre basse, les boutons de vue restent dans la carte et se cliquent : la légende ouverte rétrécit et défile quand la place manque. Sous 860 px de haut, la carte garde au moins 400 px.
- Rouvrir le projet pendant un calcul ne fait plus disparaître la barre « Simulation de la journée » jusqu'à la fin du calcul.
- Rouvrir le projet pendant le calcul d'un scénario ne laisse plus le secteur avec un scénario mais sans résultat de référence.
- Quand la référence d'un secteur est recalculée, ou que le calcul d'un scénario échoue, l'ancien scénario ne reste plus affiché à côté de la nouvelle référence. Revenir à des modifications déjà calculées efface maintenant l'erreur de calcul.
- Pendant « Simuler tous les secteurs » ou un calage, retirer un secteur groupé, ou un enregistrement ou une ouverture qui échoue, ne réactive plus le bouton pendant que la boucle tourne. L'avis ou le message attend maintenant la fin, puis s'affiche, dans l'ordre.
- Ouvrir un projet pendant un calage, un import ou un autre traitement est maintenant refusé, et le bouton est désactivé. Avant, le traitement écrivait dans le projet ouvert, et un secteur de la même case pouvait recevoir les données de l'ancien.
- Les plans de feux vont maintenant au secteur ou au groupe actif au moment du choix du fichier, comme le dit leur avis, même si vous en changez pendant la lecture. Si ce secteur ou ce groupe a été retiré entre-temps, rien n'est écrit et un message le dit.
- Lire un fichier GTFS pendant le chargement du contexte d'un secteur n'efface plus les immeubles, les arrêts et les lignes d'autobus arrivés entre-temps.
- Les horaires GTFS importés avant l'arrivée du contexte d'un secteur, après « Réessayer » ou un contexte lent, ne se perdent plus à son arrivée. Les lignes connues d'OpenStreetMap prennent leurs horaires sans doublon, les autres restent créées, et le panneau les recompte.
- Charger des comptages remplace maintenant un site de comptage de même identifiant venu d'une autre source. Un secteur ne se retrouve plus avec deux sites au même identifiant après un fichier `.trafficity` modifié à la main.
- L'import des comptages de Montréal ignore maintenant une ligne qu'il ne peut pas lire en entier : une heure (`Heure`) vide ou à virgule, une minute (`Minute`) autre que 0, 15, 30 ou 45, une ligne coupée avant sa date, ses mouvements ou ses identifiants, et une ligne dont l'identifiant d'intersection (`Id_Intersection`) est vide. Avant, une telle ligne pouvait faire échouer tout l'import, compléter une heure avec des zéros ou créer un site nommé `montreal:` ou `montreal:undefined`. Une heure qui a deux lignes pour le même quart d'heure et la même classe de véhicule n'est plus publiée, alors que ces lignes étaient additionnées. Les comptages déjà importés restent tels quels jusqu'à un nouvel import.
- Dans les comptages de Montréal, une cellule de mouvement négative, infinie ou supérieure à 9 007 199 254 740 991 compte maintenant pour 0, comme une cellule vide, et les autres mouvements de la ligne restent comptés. Avant, un site pouvait afficher -20 autos, ou un total et un GEH infinis. Les comptages déjà importés restent tels quels jusqu'à un nouvel import.
- L'import d'un fichier CSV de comptages ignore maintenant une ligne dont le nombre de véhicules est négatif ou supérieur à 9 007 199 254 740 991, ce qui faussait les totaux, le GEH et les facteurs de calage. Un fichier de comptages de la communauté avec un tel nombre est refusé, avec le nom du fichier et du champ. Un fichier de comptages vide reçoit maintenant le message qui liste les colonnes attendues, au lieu d'une erreur sans explication.
- Débits du ministère des Transports (DJMA) : une section présente deux fois dans la réponse du Ministère compte maintenant une fois, avec les tracés des deux copies. Une section sans aucun point ne fait plus échouer tout le chargement, deux sections sans identifiant propre ne sont plus confondues en un seul site, et un DJMA supérieur à 9 007 199 254 740 991 est ignoré, ce qui fait essayer une autre année de la section.
- Quand deux sections du ministère des Transports sont à la même distance d'une entrée du secteur, le DJMA retenu ne dépend plus de l'ordre de la réponse du Ministère : la section la plus récente passe d'abord, puis le DJMA le plus élevé, puis le premier identifiant, et le rapport l'écrit.
- Des volumes de circulation très grands, par exemple venus d'un DJMA énorme mais accepté, ne donnent plus de temps de parcours, de délais ou de retard des autos infinis ou illisibles dans les statistiques et le rapport. À un feu sans phase protégée, un virage à gauche sans auto qui tourne ne reçoit plus un délai illisible quand le débit opposé ne laisse aucun créneau.
- L'ouverture d'un fichier `.trafficity` refuse maintenant un DJMA aberrant ou un comptage négatif, un site de comptage dont le nom, la source, la position, l'année ou la provenance est illisible, un nombre trop grand pour s'écrire, comme `1e999`, et un fichier imbriqué sur plus de 64 niveaux. Avant, le fichier s'ouvrait, puis la simulation donnait 0 auto, la carte ou le rapport échouait, ou le projet ne pouvait plus être enregistré. La bulle d'un site de comptage n'affiche plus « +Infinity % » quand l'écart ne peut pas se calculer.
- Un fichier de projet dont les paramètres HCM, le délai de passage à niveau ou les hypothèses de la demande sortent de ce que les panneaux permettent est maintenant refusé, avec le nom du paramètre. Dans la sauvegarde du navigateur, ce paramètre reprend sa valeur par défaut. Le délai de passage à niveau s'arrête maintenant à 3 600 s, un nombre de passages à niveau inutilisable compte pour 0, et les déplacements par 100 m² de logement, le multiplicateur du trafic de bord et la part de bretelle du trafic de bord vont de 0 à 1 000 000, dans le panneau aussi. Avant, ces valeurs pouvaient donner des capacités, des volumes et des temps de parcours négatifs ou infinis.
- Une vitesse de rue hors de 5 à 130 km/h, venue d'OpenStreetMap (`maxspeed=0` ou un nombre démesuré), d'un fichier de projet ou de la sauvegarde du navigateur, prend maintenant la vitesse par défaut de sa classe de rue, au lieu de donner des temps de parcours infinis, nuls ou illisibles. Un fichier de projet avec une modification de vitesse ou une vitesse de rue apaisée inutilisable est refusé avec un message ; dans la sauvegarde du navigateur, cette modification est retirée ou remise au défaut. Une rue déjà enregistrée avec une telle vitesse est corrigée à l'ouverture du projet.
- Un fichier de projet avec une classe de rue ou un aménagement cyclable inconnu ne s'ouvre plus pour ensuite faire échouer le calcul. Un tronçon de classe inconnue devient une rue non classée, et un aménagement cyclable inconnu est retiré, sauf sur une piste cyclable. Une nouvelle rue ou une modification à la valeur inconnue fait refuser le fichier avec un message qui nomme le secteur ou le groupe. Dans la sauvegarde du navigateur, une telle nouvelle rue devient résidentielle et une telle modification est retirée.
- Des voies d'auto ou une modification de sens écrites dans un fichier de projet sur une piste cyclable sont maintenant ignorées : la piste garde 0 voie d'auto et aucune voie de virage. Une ligne d'autobus n'y passe plus, ce qui pouvait laisser l'animation sans ses autobus, et la piste ne compte plus comme approche d'un carrefour.
- Retirer ou renommer une ligne `landuse` par défaut dans les hypothèses du modèle, puis enregistrer, ne donne plus un fichier `.trafficity` que l'application refuse d'ouvrir. Un fichier dont une ligne `landuse` a un type inconnu est refusé avec le nom de la ligne, et la sauvegarde du navigateur répare une telle ligne au démarrage.
- Les balises d'OpenStreetMap et les valeurs de fichier qui portent un nom interne, comme `highway=constructor` ou `parking=toString`, sont maintenant lues comme toute autre valeur inconnue. Avant, elles pouvaient créer une rue sans vitesse, rendre le réseau impossible à enregistrer, faire accepter un mauvais fichier de comptages de la communauté, faire échouer un import des comptages de Montréal ou donner une attraction illisible. Dans les hypothèses du modèle, une ligne `landuse` peut maintenant être renommée `constructor` ; le champ reprenait l'ancien nom sans message.
- Un `building:levels` ou un `parking:levels` énorme dans OpenStreetMap, comme `1e308`, ne donne plus une surface de plancher ou une capacité de stationnement infinie : la balise est lue comme illisible, l'immeuble prend donc 2 étages s'il est résidentiel et 1 sinon, et le stationnement 2 étages. Le panneau du stationnement hors rue n'affiche plus « ∞ places » quand les capacités dépassent ensemble le plus grand nombre. Les secteurs déjà importés restent tels quels jusqu'à un nouvel import.
- Ajouter une intersection sur une rue ne compte plus de nouveau le délai de son passage à niveau sur chaque nouveau morceau, et ne change plus en arrêt un cédez-le-passage au bout de cette rue.
- Un profil horaire dont les 24 poids valent 0, ou sont très grands, ne donne plus de parts horaires illisibles ou nulles, et l'animation ne montre plus de véhicules que les résultats n'ont pas. À une heure de poids 0, l'animation montre maintenant les autobus et les déplacements de la matrice Origine-Destination que les résultats comptent, et aucun mode auquel les résultats ne donnent rien.
- Sur la carte, un point laissé sans aucune rue par l'import ne se sélectionne plus comme une intersection, un feu sans rue n'est plus dessiné, et un groupe de secteurs ne reporte plus une modification sur un tel point. Un secteur nouvellement importé ne marque plus d'entrée du secteur sur un nœud sans rue ouverte aux autos.
- L'import d'un secteur ne jette plus une rue courte qui touche le bord du secteur à un nœud d'OpenStreetMap posé exactement sur le bord, ni un morceau de moins de 0,5 m entre deux nœuds, ce qui pouvait détacher une rue du reste du réseau. Les secteurs déjà importés restent tels quels jusqu'à un nouvel import.
- Dans un groupe de secteurs, le premier secteur qui pose une valeur sur un tronçon la garde maintenant. Un changement ou une coupe venant d'un autre secteur, ou d'un autre morceau de la même rue du secteur, n'est pas reporté, et un avis sous « Avis sur le groupe actif » nomme le premier secteur. Avant, la valeur suivante la remplaçait sans avis, par exemple 40 km/h partout après 20 km/h sur un morceau et 40 km/h sur l'autre.
- Import GTFS : une position d'arrêt illisible, une heure de plus de trois chiffres, des lignes de `stop_times.txt` hors d'ordre et un `stop_sequence` répété, vide ou illisible ne changent plus le rythme prévu ou les heures de passage d'une ligne, et ne la font plus disparaître. Un arrêt sans position lisible est traité comme absent, et le rythme se mesure du premier au dernier arrêt positionné. Importez le fichier GTFS de nouveau pour corriger un secteur.
- Un GTFS dont le `routes.txt` répète un `route_id` ne crée plus une seconde ligne qui compte ses autobus deux fois : la première rangée est gardée. Importez le fichier GTFS de nouveau pour corriger un secteur.
- Une ligne d'autobus créée à partir des arrêts du GTFS ne se pose plus sur une piste cyclable, où ses autobus ne roulaient nulle part. Les arrêts ne s'accrochent plus qu'aux rues ouvertes aux autos, pour les lignes créées comme pour l'appariement avec les lignes d'OpenStreetMap. Importez le fichier GTFS de nouveau pour corriger un secteur.
- Quand l'horloge de l'ordinateur recule, une case d'OpenStreetMap gardée dans le cache de l'application est téléchargée de nouveau, au lieu d'être servie au-delà de sa durée de validité.

## 0.1.1 (2026-12-07)

### Nouveau

- Groupes de secteurs : Ctrl + clic (Cmd + clic sur macOS) réunit de 2 à 4 secteurs importés voisins en une seule étude, simulée comme un seul réseau. Voir [Groupes de secteurs](https://github.com/adryserage/Trafficity/wiki/fr-Groupes-de-secteurs) dans le Wiki.

### Corrigé

- Choisir un autre secteur pendant un calcul calcule maintenant le secteur choisi. Avant, il restait sans résultat.
- Une correction du stationnement faite sur la seconde moitié d'une rue coupée est maintenant enregistrée.
- La frise des heures et les boutons de vue ne cachent plus le bas du secteur cadré.
- Dans le rapport, les comptages de la communauté à partir du deuxième ne débordent plus dans la colonne des libellés.
- Un site de comptage présent deux fois avec le même identifiant (dans un fichier `.trafficity` ou un fichier de comptages du ministère des Transports) n'est gardé qu'une fois.
- Calcul plus rapide pour les secteurs dont une partie du réseau est coupée du reste.

## 0.1.0 (2026-12-07)

Première version publique.

- Démo web et application de bureau pour Windows, macOS (puce Apple) et Linux. L'application installée se met à jour seule.
- Import d'un secteur de 1 km depuis OpenStreetMap et simulation d'une journée de semaine, heure par heure, pour les voitures, les vélos, les autobus et les camions.
- Scénarios (fermetures, sens, feux, pistes cyclables) comparés au réseau actuel, avec un rapport imprimable.
- Comparaison avec les comptages publiés par la Ville de Montréal et le ministère des Transports du Québec.
