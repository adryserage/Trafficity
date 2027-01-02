[Version française](DESIGN.fr.md)

# Visual system

These values are shared by the application (`src/index.css`, `src/ui/`) and the landing page (`site/`). `docs/design.test.ts` checks that the code and this document agree. Change a value in both, in the same PR.

## Text

Five sizes, from a root of 15 px. No other size is written in `src/index.css`.

| Token | Value | Use |
| --- | --- | --- |
| `--text-xs` | `0.8rem` | 12 px: legend, table headings, notes on the map |
| `--text-s` | `0.9rem` | 13.5 px: notes, fields, lists, third-level headings |
| `--text-m` | `1rem` | 15 px: body text, buttons, section headings |
| `--text-l` | `1.2rem` | 18 px: name of the application, headings of the report |
| `--text-xl` | `1.6rem` | 24 px: title of the report |

Street names on the map are 12 px at every zoom.

## Colours and corners

| Token | Value | Use |
| --- | --- | --- |
| `--ink` | `#1e2a30` | Main text, bars of the scenario, focus ring |
| `--ink-2` | `#4d5b61` | Secondary text |
| `--surface` | `#f5f7f6` | Background of the panel and the page |
| `--raised` | `#ffffff` | Cards, fields, plain buttons, text on ink or red |
| `--line` | `#d6dddc` | Separators |
| `--line-strong` | `#aeb9bb` | Borders of buttons and fields |
| `--marking` | `#f2b705` | Road marking yellow: selection and main action |
| `--marking-ink` | `#6b4f00` | Border next to the yellow |
| `--better` | `#1b64be` | A difference that improves |
| `--worse` | `#b3261e` | A difference that gets worse, confirmation of a deletion |
| `--error-bg` | `#fbeae8` | Background of an error message |
| `--error-ink` | `#7c1c15` | Text of an error message |
| `--marking-soft` | `rgb(242 183 5 / 0.25)` | Selected square, selected hour |
| `--overlay` | `rgb(255 255 255 / 0.95)` | Boxes laid over the map |
| `--outline` | `rgb(30 42 48 / 0.25)` | Outline of the building swatches |
| `--shadow` | `rgb(30 42 48 / 0.14)` | Shadow of the street card |
| `--bar-base` | `#b9c3c6` | Bars of the current network |
| `--closed` | `#5b6669` | Closed street, in the legend |
| `--closed-mark` | `#c42e2f` | Crosses of a closed street, in the legend |
| `--bike` | `#0b7a6a` | Cycle lanes and tracks, in the legend |
| `--radius` | `6px` | Cards |
| `--radius-small` | `4px` | Buttons and fields |

`src/index.css` writes no colour outside `:root`.

## Yellow

In the interface, yellow marks two things: what is selected, and the main action. Focus is drawn in ink, and yellow is never decoration.

Four exceptions:

- the sign of Trafficity;
- what is yellow on a real street: centre line, amber light;
- data scales and vehicle drawings;
- the last block of the landing page, which is a call to action.

## Buttons

| Style | Level | Use |
| --- | --- | --- |
| `button.primary` | Main | The next action. One at a time in the panel. Yellow, ink text, weight 600. |
| `button` | Standard | The other actions. White with a border. |
| `button.quiet` | Quiet | Cancel, close, return to default values, secondary actions. No background or border; the border shows on hover. |

`button.link` (inside a sentence or a message) and `.icon-button` (icon alone) are two other forms of the quiet level. `button.danger` is the state of a button waiting for the confirmation of a deletion, not a fourth level. A tool that is on (`aria-pressed`) is a selection: it is yellow and loses its `primary` level.

In the panel, `src/ui/nextAction.ts` chooses the main action: import the square picked, then add a street, then open the report once the scenario has a change.

## Map

The load of the streets is what the map is for. Below zoom 16.5, everything else steps back:

- buildings share one neutral tint, `#e1dfdb`, and take the colour of their kind from zoom 16.5;
- direction arrows show only on the street hovered or selected; from zoom 16.5 they are painted in each lane.

At every zoom, cycle lanes and tracks are drawn at 35% opacity outside the "Vélos" view, and off-street paths in `#9fd3c7`. In the "Vélos" view, lanes and tracks are at full opacity and off-street paths take the colour of their volume.

| Element | Colours |
| --- | --- |
| Ink, outlines, signals | `#1e2a30`, `rgba(30,42,48,0.25)` |
| Selection, start of a drawn street | `#f2b705` |
| Square picked | `#6b4f00` |
| Ground of the sector | `#f2f3f0` |
| Buildings: residential, commercial, industrial, other | `#cdd6da`, `#f1d49a`, `#bcc8a9`, `#e1dfdb` |
| Asphalt, centre line, white paint | `#6f7a80`, `#f2c94c`, `#ffffff` |
| Closed street | `#5b6669` |
| Cycle lanes and tracks, at sector scale and close up | `#0b7a6a`, `#2a9d8f` |
| Off-street path | `#9fd3c7` |
| Street names and their halo | `#3b4a51`, `rgba(255,255,255,0.9)` |

Data scales:

| Scale | Colours |
| --- | --- |
| Load | `#a9b6ba`, `#f0c46e`, `#ec8a3a`, `#d4442a`, `#871c16` |
| Level of service, A to F | `#2e9e5b`, `#8cbf3f`, `#e4cf3a`, `#ec8a3a`, `#d4442a`, `#871c16` |
| Bicycles | `#cfe3e0`, `#7cc2b6`, `#21907f`, `#0b5c50` |
| Buses | `#d7e3f4`, `#84b9f3`, `#2370cd`, `#0e3d7e` |
| Difference | `#1b64be`, `#84b9f3`, `#c9d0d2`, `#f4a2a2`, `#c42e2f` |
| Match with the counts: good, fair, poor, unknown | `#0aac23`, `#fbb315`, `#dc3c3d`, `#9aa4a7` |

Drawings (`src/ui/vehicleIcons.ts`):

| Drawing | Colours |
| --- | --- |
| Cars | `#d64541`, `#f2a93b`, `#4a7bd0`, `#eef1f2`, `#39454c`, `#5fa463` |
| Buses and trucks | `#2a6fb0`, `#c9792a`, `#e9eef2`, `#c7d0d6` |
| Windows, headlights, brake lights on and off | `#26343b`, `#fff4c2`, `#ff3b30`, `#8c2a24` |
| Outlines and highlights | `rgba(20,28,32,0.55)`, `rgba(20,28,32,0.6)`, `rgba(255,255,255,0.18)` |
| Bicycles | `#0b7a6a`, `#f2b705` |
| Traffic lights: red, amber, green, off | `#ff3b30`, `#ffcc00`, `#34c759`, `#46545b` |
| Road signs | `#c42e2f`, `#ffffff` |

## Sign

`public/favicon.svg` stands before the name Trafficity, 22 px high, with an empty `alt` since the name follows. `site/favicon.svg` is the same file.

## Landing page

`site/page.css` uses the same ink, yellow, paper, secondary text and button corners, and the same main button. It has its own rules for:

- the night background, `#11181c`, and its light text;
- large headings, whose size follows the width of the window;
- the main button, which gets lighter on hover because an ink border would not show on the night background.

`site/guide.css` comes after it on the pages of the guide: light background, smaller headings, a menu beside the text. `scripts/guide.ts` builds these pages from `docs/wiki/`.
