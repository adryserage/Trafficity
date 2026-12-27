[Version française](README.fr.md)

# Community data

This folder holds the traffic counts proposed by the community and accepted after verification. The application ships them with each version: they are added to a sector with the "Communauté, comptages vérifiés" (community, verified counts) button of the "Comptages réels" (real counts) panel, with no network call.

## Licence

The data in this folder is published under the Open Database License 1.0 (ODbL 1.0), the same licence as OpenStreetMap: https://opendatacommons.org/licenses/odbl/1-0/. By proposing a count, you agree that it is published under this licence. The original source must allow this reuse; its own licence is recorded in the `licence` field of each count.

## How a count gets here

1. Propose it in a Discussion of the General category or with the "Local data" issue form.
2. The maintainer checks three points: the source is cited and can be consulted, the date of the count is known, the method is stated (manual, tube or camera).
3. The accepted count is added here by a pull request, then ships with the next published version.

## Format of a count

One JSON file per counted location, in `comptages/`, named in lower case without spaces (`saint-denis-rachel.json`). The file name becomes the identifier of the count. A file whose name starts with `_` is an example: the tests check it, but it never ships with the application.

Field names are in French, as the application reads them.

| Field | Required | Content |
| --- | --- | --- |
| `nom` | yes | Description of the location, for example "rue Saint-Denis au nord de la rue Rachel". |
| `lat`, `lon` | yes | Position of the count in decimal degrees (WGS 84). |
| `type` | yes | `segment` for both directions of a street link, `noeud` for vehicles entering an intersection. |
| `source` | yes | Web address or reference of the document where the count can be checked. |
| `licence` | yes | Licence of the original source, for example `CC-BY 4.0`. |
| `date` | yes | Day of the count, as YYYY-MM-DD. |
| `methode` | yes | `manuel` (manual), `tube` (pneumatic tube) or `camera`. |
| `auteur` | yes | Name or GitHub username of the person who proposes the count. |
| `debits` | yes | Vehicles per hour, by mode: `auto` (cars), `velo` (bicycles), `bus`, `camion` (trucks). Each mode has 24 values, from 0:00 to 23:00, with `null` for an hour that was not counted. At least one value is a number. Each number is between 0 and 9007199254740991. |

An unknown, empty or malformed field makes loading fail with the name of the file and of the field: a count is never skipped silently.

## Example

`comptages/_exemple.json`:

```json
{
  "nom": "Exemple : rue Saint-Denis au nord de la rue Rachel",
  "lat": 45.52262,
  "lon": -73.57891,
  "type": "segment",
  "source": "https://example.org/rapport-de-comptage-saint-denis.pdf",
  "licence": "CC-BY 4.0",
  "date": "2025-05-14",
  "methode": "manuel",
  "auteur": "exemple",
  "debits": {
    "auto": [null, null, null, null, null, null, null, 412, 538, 471, null, null, null, null, null, null, 455, 562, 498, null, null, null, null, null],
    "velo": [null, null, null, null, null, null, null, 96, 151, 104, null, null, null, null, null, null, 118, 167, 122, null, null, null, null, null]
  }
}
```

Street errors (name, direction, number of lanes) are not fixed here: fix them in OpenStreetMap, where Trafficity imports the network from.
