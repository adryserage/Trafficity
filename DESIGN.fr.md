[English version](DESIGN.md)

# Système visuel

Ces valeurs sont communes à l'application (`src/index.css`, `src/ui/`) et à la page de présentation (`site/`). `docs/design.test.ts` vérifie que le code et ce document concordent. Une valeur se change aux deux endroits, dans la même PR.

## Texte

Cinq tailles, à partir d'une racine de 15 px. `src/index.css` n'en écrit aucune autre.

| Jeton | Valeur | Usage |
| --- | --- | --- |
| `--text-xs` | `0.8rem` | 12 px : légende, en-têtes de tableau, mentions sur la carte |
| `--text-s` | `0.9rem` | 13,5 px : notes, champs, listes, titres de troisième niveau |
| `--text-m` | `1rem` | 15 px : texte courant, boutons, titres de section |
| `--text-l` | `1.2rem` | 18 px : nom de l’application, titres du rapport |
| `--text-xl` | `1.6rem` | 24 px : titre du rapport |

Les noms de rues sur la carte font 12 px à tous les zooms.

## Couleurs et coins

| Jeton | Valeur | Usage |
| --- | --- | --- |
| `--ink` | `#1e2a30` | Texte principal, barres du scénario, anneau de focus |
| `--ink-2` | `#4d5b61` | Texte secondaire |
| `--surface` | `#f5f7f6` | Fond du panneau et de la page |
| `--raised` | `#ffffff` | Fiches, champs, boutons courants, texte sur encre ou sur rouge |
| `--line` | `#d6dddc` | Séparateurs |
| `--line-strong` | `#aeb9bb` | Bordures des boutons et des champs |
| `--marking` | `#f2b705` | Jaune de marquage : sélection et action principale |
| `--marking-ink` | `#6b4f00` | Bordure à côté du jaune |
| `--better` | `#1b64be` | Écart qui améliore |
| `--worse` | `#b3261e` | Écart qui dégrade, confirmation d’une suppression |
| `--error-bg` | `#fbeae8` | Fond d’un message d’erreur |
| `--error-ink` | `#7c1c15` | Texte d’un message d’erreur |
| `--marking-soft` | `rgb(242 183 5 / 0.25)` | Case choisie, heure choisie |
| `--overlay` | `rgb(255 255 255 / 0.95)` | Blocs posés sur la carte |
| `--outline` | `rgb(30 42 48 / 0.25)` | Contour des pastilles d’immeubles |
| `--shadow` | `rgb(30 42 48 / 0.14)` | Ombre de la fiche |
| `--bar-base` | `#b9c3c6` | Barres du réseau actuel |
| `--closed` | `#5b6669` | Rue fermée, dans la légende |
| `--closed-mark` | `#c42e2f` | Croix d’une rue fermée, dans la légende |
| `--bike` | `#0b7a6a` | Bandes et pistes cyclables, dans la légende |
| `--radius` | `6px` | Fiches |
| `--radius-small` | `4px` | Boutons et champs |

`src/index.css` n'écrit aucune couleur hors de `:root`.

## Jaune

Dans l'interface, le jaune marque deux choses : ce qui est sélectionné, et l'action principale. Le focus est à l'encre, et le jaune ne sert jamais de décor.

Quatre exceptions :

- le signe de Trafficity ;
- ce qui est jaune dans une vraie rue : ligne centrale, feu jaune ;
- les échelles de données et les dessins de véhicules ;
- le dernier bloc de la page de présentation, qui est un appel à l'action.

## Boutons

| Style | Niveau | Usage |
| --- | --- | --- |
| `button.primary` | Principal | L'action suivante. Une seule à la fois dans le panneau. Jaune, texte à l'encre, graisse 600. |
| `button` | Courant | Les autres actions. Blanc, avec une bordure. |
| `button.quiet` | Discret | Annuler, fermer, revenir aux valeurs par défaut, actions secondaires. Ni fond ni bordure ; la bordure apparaît au survol. |

`button.link` (dans une phrase ou un message) et `.icon-button` (icône seule) sont deux autres formes du niveau discret. `button.danger` est l'état d'un bouton qui attend la confirmation d'une suppression, pas un quatrième niveau. Un outil actif (`aria-pressed`) est une sélection : il est jaune et perd son niveau `primary`.

Dans le panneau, `src/ui/nextAction.ts` choisit l'action principale : importer la case choisie, puis ajouter une rue, puis ouvrir le rapport dès que le scénario a un changement.

## Carte

La carte sert d'abord à lire la charge des rues. Sous le zoom 16,5, le reste s'efface :

- les immeubles ont une seule teinte neutre, `#e1dfdb`, et prennent la couleur de leur type à partir du zoom 16,5 ;
- les flèches de sens n'apparaissent que sur la rue survolée ou sélectionnée ; à partir du zoom 16,5, elles sont peintes dans chaque voie.

À tous les zooms, les bandes et pistes cyclables sont à 35 % d'opacité hors de la vue « Vélos », et les pistes hors rue en `#9fd3c7`. Dans la vue « Vélos », les bandes et pistes sont pleines et les pistes hors rue prennent la couleur de leur volume.

| Élément | Couleurs |
| --- | --- |
| Encre, contours, feux | `#1e2a30`, `rgba(30,42,48,0.25)` |
| Sélection, départ d'une rue tracée | `#f2b705` |
| Case choisie | `#6b4f00` |
| Sol du secteur | `#f2f3f0` |
| Immeubles : résidentiel, commerce, industriel, autre | `#cdd6da`, `#f1d49a`, `#bcc8a9`, `#e1dfdb` |
| Asphalte, ligne centrale, peinture blanche | `#6f7a80`, `#f2c94c`, `#ffffff` |
| Rue fermée | `#5b6669` |
| Bandes et pistes cyclables, à l'échelle du secteur et de près | `#0b7a6a`, `#2a9d8f` |
| Piste hors rue | `#9fd3c7` |
| Noms de rues et leur halo | `#3b4a51`, `rgba(255,255,255,0.9)` |

Échelles de données :

| Échelle | Couleurs |
| --- | --- |
| Charge | `#a9b6ba`, `#f0c46e`, `#ec8a3a`, `#d4442a`, `#871c16` |
| Niveau de service, de A à F | `#2e9e5b`, `#8cbf3f`, `#e4cf3a`, `#ec8a3a`, `#d4442a`, `#871c16` |
| Vélos | `#cfe3e0`, `#7cc2b6`, `#21907f`, `#0b5c50` |
| Autobus | `#d7e3f4`, `#84b9f3`, `#2370cd`, `#0e3d7e` |
| Écart | `#1b64be`, `#84b9f3`, `#c9d0d2`, `#f4a2a2`, `#c42e2f` |
| Accord avec les comptages : bon, moyen, mauvais, inconnu | `#0aac23`, `#fbb315`, `#dc3c3d`, `#9aa4a7` |

Dessins (`src/ui/vehicleIcons.ts`) :

| Dessin | Couleurs |
| --- | --- |
| Voitures | `#d64541`, `#f2a93b`, `#4a7bd0`, `#eef1f2`, `#39454c`, `#5fa463` |
| Autobus et camions | `#2a6fb0`, `#c9792a`, `#e9eef2`, `#c7d0d6` |
| Vitres, phares, feux de freinage allumés et éteints | `#26343b`, `#fff4c2`, `#ff3b30`, `#8c2a24` |
| Contours et reflets | `rgba(20,28,32,0.55)`, `rgba(20,28,32,0.6)`, `rgba(255,255,255,0.18)` |
| Vélos | `#0b7a6a`, `#f2b705` |
| Feux : rouge, jaune, vert, éteint | `#ff3b30`, `#ffcc00`, `#34c759`, `#46545b` |
| Panneaux | `#c42e2f`, `#ffffff` |

## Signe

`public/favicon.svg` se place devant le nom Trafficity, à 22 px de haut, avec un `alt` vide puisque le nom suit. `site/favicon.svg` est le même fichier.

## Page de présentation

`site/page.css` reprend l'encre, le jaune, le papier, le texte secondaire, les coins des boutons et le bouton principal. Elle a ses propres règles pour :

- le fond de nuit, `#11181c`, et son texte clair ;
- les grands titres, dont la taille suit la largeur de la fenêtre ;
- le bouton principal, qui s'éclaircit au survol, car une bordure à l'encre ne se verrait pas sur le fond de nuit.

`site/guide.css` s'y ajoute sur les pages du guide : fond clair, titres plus petits, menu à côté du texte. `scripts/guide.ts` construit ces pages depuis `docs/wiki/`.
