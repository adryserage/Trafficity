[English version](Contributing)

# Contribuer

Trafficity avance grâce aux personnes qui l'utilisent : une idée, un résultat qui semble faux, un comptage local ou une correction de code aident tous. Voici le chemin d'une contribution.

## 1. Commencer par une discussion

Une idée, une question ou un résultat surprenant se discute d'abord dans les [Discussions](https://github.com/adryserage/Trafficity/discussions) du projet. Choisissez la catégorie qui correspond ([idées](https://github.com/adryserage/Trafficity/discussions/categories/ideas), [questions et réponses](https://github.com/adryserage/Trafficity/discussions/categories/q-a), [présentation d'une étude](https://github.com/adryserage/Trafficity/discussions/categories/show-and-tell)) et décrivez :

- le secteur (ville, rues) et ce que vous avez essayé ;
- ce que vous attendiez et ce que Trafficity a donné ;
- pour une idée, le problème qu'elle règle et pour qui.

La discussion permet de vérifier que l'idée va dans le sens du projet avant que quelqu'un y passe du temps.

## 2. Ouvrir une issue

Quand une idée est acceptée dans la discussion, ou pour un bogue clair, ouvrez une [issue](https://github.com/adryserage/Trafficity/issues/new/choose) avec le gabarit qui convient :

- « Bogue » : ce qui se passe, les étapes pour le reproduire, la version ou la démo utilisée.
- « Idée » : le besoin et la solution proposée, avec le lien de la discussion.
- « Données locales » : comptages, plans de feux, enquête Origine-Destination ou règles municipales. Dites d'où viennent les données et sous quelle licence elles sont publiées.

## 3. Proposer une PR

Une fois l'issue ouverte, vous pouvez proposer le changement vous-même :

1. Faites une copie du dépôt (fork) et travaillez sur une branche.
2. Avant d'envoyer, lancez les tests du moteur et la vérification des types (`npx vitest run src/engine` et `npx tsc -b`).
3. Ouvrez une PR vers `main` qui cite l'issue.
4. Signez l'accord de contribution une seule fois : un robot vous le demande sur votre première PR.

Un petit correctif (faute, lien cassé, erreur évidente d'une ligne) peut venir directement en PR, sans discussion ni issue.

Le détail (règles du modèle, parcours d'une PR, accord de contribution, licence) est dans [`CONTRIBUTING.md`](https://github.com/adryserage/Trafficity/blob/main/CONTRIBUTING.md). La participation suit le [code de conduite](https://github.com/adryserage/Trafficity/blob/main/CODE_OF_CONDUCT.md).

## Améliorer ce Wiki

Les pages de ce Wiki sont des fichiers du code source, dans le dossier `docs/wiki/`. Chaque page est en anglais, avec une jumelle française dont le nom commence par `fr-`. Pour corriger une page, proposez une PR qui modifie le fichier de la page, et sa jumelle si le changement vaut pour les deux ; le Wiki est mis à jour à la version suivante.

## Améliorer OpenStreetMap

Trafficity lit les rues dans OpenStreetMap. Une limite de vitesse, un nombre de voies, un sens unique ou une piste cyclable corrigé dans [OpenStreetMap](https://www.openstreetmap.org) améliore les résultats de tous les utilisateurs, dès le prochain import du secteur.
