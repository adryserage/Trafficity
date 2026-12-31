[English version](CONTRIBUTING.md)

# Contribuer à Trafficity

Merci de l'intérêt que vous portez à Trafficity. La participation suit le [code de conduite](CODE_OF_CONDUCT.fr.md). Vous pouvez écrire en français ou en anglais.

## Lancer le projet

Il faut Node.js 22 et npm.

```sh
npm install
npm run dev
```

Ouvrez http://localhost:5173. Pour fabriquer la version de production : `npm run build`.

## Vérifier votre changement

Avant d'ouvrir une PR, lancez :

```sh
npm run verifier
```

Cette commande contrôle les types, les règles de lint et le noyau WebAssembly, puis lance les tests que votre changement peut toucher. Elle compare votre branche à `origin/main` : lancez d'abord `git fetch origin`. Dans une copie du dépôt (fork), mettez son `main` à jour.

GitHub lance toute la suite sur chaque PR, y compris `src/accessibility.test.ts`, qui parcourt l'application au clavier et la contrôle avec axe. Pour le lancer vous-même après un changement de l'interface, il faut Google Chrome : `npx vitest run src/accessibility.test.ts`.

Un changement du moteur (`src/engine/`) garde `src/engine/engine*.test.ts` verts.

## Règle du modèle

Toute hypothèse du modèle est visible et modifiable dans l'interface. Une valeur par défaut (vitesse, capacité, durée de cycle d'un feu, part de chaque mode, etc.) apparaît dans le panneau d'hypothèses et dans le rapport, et l'utilisateur peut la changer. Une valeur cachée dans le code ne sera pas reprise telle quelle.

Quand OpenStreetMap n'a pas l'information, la valeur par défaut suit le Code de la sécurité routière du Québec.

L'interface de l'application est en français : un nouveau texte d'interface s'écrit en français.

## Système visuel

Les tailles de texte, les couleurs et les niveaux de boutons sont dans [`DESIGN.fr.md`](DESIGN.fr.md). Un nouvel écran n'utilise que ces valeurs ; `npx vitest run docs` le vérifie.

## Parcours d'une PR

1. Une idée commence dans les [Discussions, catégorie Ideas](https://github.com/adryserage/Trafficity/discussions/categories/ideas). Quand les mainteneurs l'acceptent, elle devient une issue, puis une PR. Un petit correctif peut venir directement en PR.
2. Faites une copie du dépôt (fork), travaillez sur une branche et ouvrez une PR vers `main`.
3. Signez l'accord de contribution une seule fois. Un robot (CLA Assistant) vous le demande sur votre première PR, et le texte est dans [`CLA.md`](CLA.md). Sans signature, la PR ne peut pas être fusionnée.
4. Un mainteneur relit la PR et peut demander des changements.
5. Si la PR est acceptée et que son contrôle est vert, un mainteneur la fusionne dans `main`. Le changement sort avec la version suivante.

## Publier une version (mainteneurs)

1. Dans une PR, lancez `npm version X.Y.Z --no-git-tag-version`, ajoutez la version à `CHANGELOG.md` et `CHANGELOG.fr.md`, puis fusionnez.
2. Étiquetez le commit fusionné : `git fetch origin && git tag vX.Y.Z origin/main && git push origin vX.Y.Z`.
3. Construisez les installateurs : `gh workflow run windows.yml --ref vX.Y.Z`. L'exécution laisse une release en brouillon avec les builds signés de Windows, Linux et macOS, les notes tirées des deux journaux des changements et les empreintes SHA-256. Rien n'est encore public.
4. Relisez le brouillon et essayez ses installateurs. Publiez-le ensuite : `gh release edit vX.Y.Z --draft=false --latest`. Les applications installées proposent la mise à jour dès ce moment.

## Vos données de signature

CLA Assistant garde les signatures de l'accord, avec votre identifiant GitHub. Le service est hébergé en Europe. Le dépôt ne contient aucun registre de signatures.

## Licence

Une contribution est publiée sous la licence du projet, [AGPL-3.0-only](LICENSE), et sous les termes de l'accord de contribution. Les sources de données et les composants tiers sont décrits dans [`NOTICE`](NOTICE).

Les données de la communauté, dans [`data/communaute/`](data/communaute/README.fr.md), sont publiées sous la licence ODbL 1.0, comme OpenStreetMap. Un comptage proposé y entre par une PR après vérification de sa source, de sa date et de sa méthode ; le format est décrit dans [`data/communaute/README.fr.md`](data/communaute/README.fr.md).
