[English version](Community-data)

<!-- Proposez un comptage de circulation pour la prochaine version de Trafficity : quoi envoyer, comment il est vérifié et sous quelle licence il est publié. -->

# Données de la communauté

Vous avez un comptage de circulation que Trafficity n'a pas encore : un rapport de votre ville, un comptage fait par votre association de quartier, une étude publiée. Proposez-le. Une fois vérifié, il entre dans la version suivante de l'application, et chaque personne qui étudie ce secteur peut le comparer au modèle.

Cette première version accepte les comptages seulement. Les matrices Origine-Destination et les plans de feux s'importent depuis vos fichiers ([Les données](fr-Les-donnees)).

## Proposer un comptage

Deux chemins, au choix :

- une Discussion dans la catégorie General : https://github.com/adryserage/Trafficity/discussions/categories/general ;
- le formulaire d'issue « Données locales » : https://github.com/adryserage/Trafficity/issues/new/choose.

Donnez dans les deux cas :

1. le lieu du comptage (rue, intersection, position si vous l'avez) ;
2. la source : l'adresse web ou la référence du document où l'on peut vérifier les chiffres ;
3. la licence de cette source, ou « inconnue » ;
4. la date du comptage, au format AAAA-MM-JJ ;
5. la méthode : comptage manuel, tube pneumatique ou caméra ;
6. les débits par heure, par mode (voitures, vélos, autobus, camions).

## Vérification

Le mainteneur vérifie chaque proposition sur trois points :

- la source est citée et on peut la consulter ;
- la date du comptage est connue ;
- la méthode est indiquée.

Une proposition sans l'un de ces trois points reste ouverte jusqu'à ce qu'il soit fourni. La licence de la source doit aussi permettre la republication.

## Ajout et publication

Le comptage accepté devient un fichier JSON dans le dossier `data/communaute/comptages/` du code source, ajouté par une PR. Le format est décrit dans [`data/communaute/README.fr.md`](https://github.com/adryserage/Trafficity/blob/main/data/communaute/README.fr.md). Vous pouvez aussi écrire ce fichier vous-même et ouvrir la PR : le chargement refuse un fichier incomplet en nommant le champ qui manque.

Le comptage entre dans la version publiée suivante. Dans l'application, le bouton « Communauté, comptages vérifiés » de la section « Comptages réels » ajoute au secteur actif les comptages de la communauté qu'il contient. L'infobulle de chaque comptage sur la carte donne sa source, sa licence, sa méthode, sa date et la personne qui l'a proposé, et le rapport les reprend.

## Licence

Les données de `data/communaute/` sont publiées sous la licence Open Database License 1.0 (ODbL 1.0), la même que celle d'OpenStreetMap : https://opendatacommons.org/licenses/odbl/1-0/. En proposant un comptage, vous acceptez qu'il soit publié sous cette licence. Le code de Trafficity reste sous AGPL-3.0-only.

## Corriger une rue

Un nom de rue, un sens unique, un nombre de voies ou un feu faux ne se corrige pas ici : Trafficity importe les rues depuis OpenStreetMap. Corrigez-les dans OpenStreetMap :

1. ouvrez https://www.openstreetmap.org à l'endroit de l'erreur ;
2. créez un compte, puis cliquez sur « Modifier » ;
3. sélectionnez la rue, corrigez l'attribut (`oneway`, `lanes`, `maxspeed`, `name`) et enregistrez avec un commentaire.

La correction arrive dans Trafficity au prochain import du secteur, une fois la base Overpass mise à jour (en général dans la journée). Pour une modification que vous ne savez pas faire, laissez une note sur la carte d'OpenStreetMap (bouton « Ajouter une note »).
