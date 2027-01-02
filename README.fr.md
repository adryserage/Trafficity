[English version](README.md)

# Trafficity

Trafficity est un logiciel libre d'étude de la circulation routière au Québec. On importe un secteur depuis la carte, on simule une journée de semaine pour les voitures, les vélos et les autobus, puis on modifie le réseau (sens des rues, nombre de voies, vitesses, pistes cyclables, feux) et on compare le résultat avec le réseau actuel.

Toutes les hypothèses du modèle sont affichées dans l'interface, et on peut les modifier.

Le projet expliqué en une page : [adryserage.github.io/Trafficity](https://adryserage.github.io/Trafficity/).

On peut l'essayer dans le navigateur, sans rien installer : [démo web](https://trafficity-quebec.vercel.app/?utm_source=github&utm_campaign=readme) (10 secteurs au plus, pas d'enregistrement dans un fichier). L'application complète s'installe depuis la [page des versions](https://github.com/adryserage/Trafficity/releases).

![Vues de pages de la démo web](https://trafficity-osm.pages.dev/api/stats/visites.svg?lang=fr)

![Un secteur du Plateau-Mont-Royal importé et calculé : la carte colore chaque rue selon sa charge à 8 h](docs/wiki/images/secteur.png)

## À qui il sert

- Aux urbanistes, ingénieures et ingénieurs en transport qui veulent une première lecture d'un secteur avant une étude détaillée.
- Aux élus et aux employés municipaux qui veulent voir l'effet d'une fermeture de rue, d'un sens unique ou d'une piste cyclable avant d'en discuter.
- Aux citoyens qui veulent comprendre ce que changerait un projet de rue dans leur quartier.
- Aux étudiants qui veulent comprendre comment un modèle de trafic donne ses résultats.
- Aux personnes qui veulent régler un problème de circulation dans leurs rues : analyser le secteur, mener une étude, essayer des scénarios et garder celui qui améliore la situation.

Trafficity ne remplace pas une étude de circulation signée par un ingénieur. La version 1 se limite au Québec : quand OpenStreetMap n'indique pas de limite de vitesse, le modèle suit le Code de la sécurité routière.

L'application est en français.

## Essayer un scénario

Fermez une rue, ajoutez un feu à une intersection ou mettez une piste cyclable sur une rue. Le calcul repart de lui-même : la vue « Écart » de la carte montre où le trafic des voitures monte ou baisse, et les statistiques comparent les déplacements et les temps de parcours de chaque mode avec le réseau actuel. Un changement s'annule d'un clic.

![La fiche de la rue Saint-Hubert : volumes à 8 h dans chaque sens, part de la capacité, et changements possibles](docs/wiki/images/rue.png)

![L'onglet « Écart » après la fermeture de la rue Saint-Hubert : panneau comparé au réseau actuel et retard des voitures heure par heure](docs/wiki/images/ecart.png)

## Ce qu'il fait

- Importe un secteur de 1 km de côté depuis OpenStreetMap : rues, pistes et bandes cyclables, immeubles, commerces, lignes d'autobus, feux, voies de virage et stationnements.
- Estime la demande à partir des immeubles et des entrées en bordure du secteur, puis répartit les déplacements entre voiture, vélo et autobus.
- Affecte le trafic heure par heure, avec les délais aux feux et les mouvements tournants.
- Compare le résultat avec les comptages publiés par la Ville de Montréal et par le ministère des Transports et de la Mobilité durable (indicateur GEH).
- Lit une matrice Origine-Destination, des horaires GTFS et des plans de feux fournis par l'utilisateur. Le format de la matrice est décrit dans [`docs/format-od.fr.md`](docs/format-od.fr.md).
- Produit un rapport d'étude imprimable, avec les hypothèses complètes.

## Lancer le projet

Il faut Node.js 22 et npm.

```sh
npm install
npm run dev
```

Ouvrez ensuite http://localhost:5173.

Tous les réglages sont facultatifs. Les variables d'environnement de l'application et du proxy OSM, avec leurs valeurs par défaut, sont listées dans [`.env.example`](.env.example) et sur la page [Configuration](https://adryserage.github.io/Trafficity/guide/configuration/) du guide.

Autres commandes :

- `npx vitest run src/engine` : tests du moteur.
- `npx tsc -b` : vérification des types.
- `npm run build` : version de production dans `dist/`.

L'application de bureau (Windows, Linux et macOS) utilise Tauri 2 et demande Rust : `npm run tauri dev` pour la lancer, `npm run tauri build` pour fabriquer l'installateur. Quand une version fournit des installateurs, ils sont joints à cette version dans les [versions publiées](https://github.com/adryserage/Trafficity/releases) et ne sont pas signés.

## Comment aider

- Un bogue ou un résultat qui vous semble faux : [ouvrez une issue](https://github.com/adryserage/Trafficity/issues/new/choose) avec le gabarit « Bogue ».
- Une idée : lancez une discussion dans les [Discussions, catégorie Ideas](https://github.com/adryserage/Trafficity/discussions/categories/ideas). Quand les mainteneurs l'acceptent, elle devient une issue, puis une PR.
- Des données locales (comptages, plans de feux, enquête Origine-Destination, règles municipales) : suivez la page [Données de la communauté](https://adryserage.github.io/Trafficity/guide/donnees-communaute/). Dites d'où elles viennent et sous quelle licence elles sont publiées.
- Du code, des tests ou de la documentation : lisez d'abord [`CONTRIBUTING.fr.md`](CONTRIBUTING.fr.md). Une contribution demande de signer une fois l'accord de contribution ([`CLA.md`](CLA.md)).
- Une question ou une discussion : les [Discussions](https://github.com/adryserage/Trafficity/discussions).
- Prendre Trafficity en main, pas à pas : le [guide](https://adryserage.github.io/Trafficity/guide/), aussi dans le [Wiki](https://github.com/adryserage/Trafficity/wiki/fr-Accueil).

La participation suit le [code de conduite](CODE_OF_CONDUCT.fr.md). Les issues et les discussions sont les bienvenues en français ou en anglais.

## Données et licences

Trafficity s'appuie sur des données ouvertes :

- OpenStreetMap, via Overpass (ODbL).
- Ville de Montréal, comptages des véhicules, cyclistes et piétons aux intersections munies de feux (CC-BY 4.0).
- Ministère des Transports et de la Mobilité durable, débits de circulation DJMA (CC-BY 4.0).
- Fond de carte OpenFreeMap.

Les minuteries des feux ne sont publiées en données ouvertes ni par Montréal ni par le Ministère. Chaque feu part donc d'un plan par défaut que l'utilisateur ajuste.

Les sources, leurs licences et les composants tiers livrés avec l'application sont listés dans [`NOTICE`](NOTICE).

## Auteur

Trafficity est créé et maintenu par [Adryan Serage](https://adryanserage.ca/).

## Licence

Trafficity est publié sous la licence [GNU Affero General Public License v3.0 seulement](LICENSE) (AGPL-3.0-only).

## Visites

![Vues de pages cumulées de la démo web depuis le lancement (10 décembre 2026)](https://trafficity-osm.pages.dev/api/stats/graphique.svg?lang=fr)
