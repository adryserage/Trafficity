[Version française](fr-Donnees-communaute)

<!-- Propose a traffic count for the next version of Trafficity: what to send, how it is verified, and the licence it is published under. -->

# Community data

You have a traffic count that Trafficity does not have yet: a report from your city, a count made by your neighbourhood association, a published study. Propose it. Once verified, it goes into the next version of the application, and anyone who studies that sector can compare it with the model.

This first version accepts counts only. Origin-Destination matrices and signal plans are imported from your own files ([Data](Data)).

## Proposing a count

Two paths, your choice:

- a Discussion in the General category: https://github.com/adryserage/Trafficity/discussions/categories/general;
- the "Local data" issue form: https://github.com/adryserage/Trafficity/issues/new/choose.

In both cases, give:

1. the location of the count (street, intersection, coordinates if you have them);
2. the source: the web address or the reference of the document where the figures can be checked;
3. the licence of that source, or "unknown";
4. the date of the count, as YYYY-MM-DD;
5. the method: manual count, pneumatic tube or camera;
6. the hourly volumes, by mode (cars, bicycles, buses, trucks).

## Verification

The maintainer checks each proposal on three points:

- the source is cited and can be consulted;
- the date of the count is known;
- the method is stated.

A proposal missing one of these three points stays open until it is provided. The licence of the source must also allow republication.

## Adding and publishing

An accepted count becomes a JSON file in the `data/communaute/comptages/` folder of the source code, added by a pull request. The format is described in [`data/communaute/README.md`](https://github.com/adryserage/Trafficity/blob/main/data/communaute/README.md). You can also write this file yourself and open the pull request: loading rejects an incomplete file and names the missing field.

The count ships with the next published version. In the application, the "Communauté, comptages vérifiés" (community, verified counts) button of the "Comptages réels" (real counts) section adds the community counts located in the active sector. The tooltip of each count on the map gives its source, licence, method, date and the person who proposed it, and the report repeats them.

## Licence

The data in `data/communaute/` is published under the Open Database License 1.0 (ODbL 1.0), the same licence as OpenStreetMap: https://opendatacommons.org/licenses/odbl/1-0/. By proposing a count, you agree that it is published under this licence. Trafficity's code stays under AGPL-3.0-only.

## Fixing a street

A wrong street name, one-way direction, number of lanes or traffic signal is not fixed here: Trafficity imports streets from OpenStreetMap. Fix them in OpenStreetMap:

1. open https://www.openstreetmap.org at the location of the error;
2. create an account, then click "Edit";
3. select the street, correct the attribute (`oneway`, `lanes`, `maxspeed`, `name`) and save with a comment.

The fix reaches Trafficity at the next import of the sector, once the Overpass database is updated (usually within a day). For a change you do not know how to make, leave a note on the OpenStreetMap map ("Add a note" button).
