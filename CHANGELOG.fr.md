[English version](CHANGELOG.md)

# Journal des changements

Les changements visibles pour les utilisateurs de Trafficity, version par version. Les téléchargements sont sur la [page des versions](https://github.com/adryserage/Trafficity/releases).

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
