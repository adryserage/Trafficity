[English version](Home)

<!-- Le mode d'emploi de Trafficity, le logiciel libre qui simule une journée de circulation dans un quartier du Québec : premiers pas, scénarios, modèle, données. -->

# Guide de Trafficity

Trafficity est un logiciel libre d'étude de la circulation routière au Québec. On choisit un secteur de 1 km de côté sur la carte, Trafficity importe ses rues depuis OpenStreetMap et simule une journée de semaine, heure par heure, pour les voitures, les vélos, les autobus et les camions. On modifie ensuite le réseau (fermer une rue, changer un sens, régler un feu, ajouter une piste cyclable) et on compare le résultat avec le réseau actuel. Chaque hypothèse est visible dans l'interface et dans le rapport, et on peut la changer.

![Un secteur du Plateau-Mont-Royal importé et calculé : la carte colore chaque rue selon sa charge à 8 h](images/secteur.png)

## Le problème qu'il aide à régler

Une question de circulation (« si on met cette rue en sens unique, où va le trafic ? ») demande d'habitude une étude payée, des semaines de travail et un logiciel spécialisé. Beaucoup de projets de quartier se discutent donc sans aucun chiffre. Trafficity donne une première lecture en quelques minutes, avec des hypothèses écrites et modifiables, pour que la discussion parte des mêmes ordres de grandeur.

## Pour qui

- Les urbanistes, ingénieures et ingénieurs en transport qui veulent une première lecture d'un secteur avant une étude détaillée.
- Les élus et les employés municipaux qui veulent voir l'effet d'une fermeture, d'un sens unique ou d'une piste cyclable avant d'en discuter.
- Les citoyens qui veulent comprendre ce que changerait un projet de rue dans leur quartier.
- Les étudiants qui veulent voir comment un modèle de trafic arrive à ses résultats.

## Ce qu'il ne fait pas

- Il ne remplace pas une étude de circulation signée par un ingénieur. Les résultats sont des ordres de grandeur.
- Il ne simule pas la marche : le mode vélo représente tous les déplacements non motorisés.
- Il ne couvre que le Québec dans sa version 1. Quand OpenStreetMap n'a pas l'information, les valeurs par défaut suivent le Code de la sécurité routière du Québec.
- Il ne télécharge aucune enquête ni aucun horaire privé : les matrices Origine-Destination, les horaires GTFS et les plans de feux s'importent depuis vos fichiers.

## Par où commencer

1. [Prise en main](fr-Prise-en-main) : ouvrir la démo ou installer l'application, importer un secteur, essayer un scénario.
2. [Scénarios et rapports](fr-Scenarios-et-rapports) : chaque changement possible et la lecture des écarts.
3. [Le modèle](fr-Le-modele) : ce que Trafficity calcule, avec ses hypothèses et ses limites.
4. [Les données](fr-Les-donnees) : d'où viennent les rues, les comptages, les horaires et les matrices, et les formats de fichier.
5. [FAQ et glossaire](fr-FAQ-et-glossaire) : les termes (uvp, capacité, niveau de service, O-D) et les questions fréquentes.

Pour proposer une idée, signaler un bogue ou envoyer du code, voir [Contribuer](fr-Contribuer). Pour proposer un comptage de circulation, voir [Données de la communauté](fr-Donnees-communaute).

## Liens

- Démo web : https://trafficity-quebec.vercel.app
- Code source : https://github.com/adryserage/Trafficity
- Versions publiées : https://github.com/adryserage/Trafficity/releases
- Discussions : https://github.com/adryserage/Trafficity/discussions

Trafficity est publié sous la licence GNU Affero General Public License v3.0 seulement (AGPL-3.0-only).
