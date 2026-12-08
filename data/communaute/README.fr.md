[English version](README.md)

# Données de la communauté

Ce dossier contient les comptages de circulation proposés par la communauté et acceptés après vérification. L'application les embarque à chaque version : ils s'ajoutent à un secteur par le bouton « Communauté, comptages vérifiés » du panneau « Comptages réels », sans appel réseau.

## Licence

Les données de ce dossier sont publiées sous la licence Open Database License 1.0 (ODbL 1.0), la même que celle d'OpenStreetMap : https://opendatacommons.org/licenses/odbl/1-0/. En proposant un comptage, vous acceptez qu'il soit publié sous cette licence. La source d'origine doit permettre cette réutilisation ; sa propre licence est notée dans le champ `licence` de chaque comptage.

## Comment un comptage entre ici

1. Proposez-le dans une Discussion de la catégorie Données ou avec le formulaire d'issue « Données locales ».
2. Le mainteneur vérifie trois points : la source est citée et consultable, la date du comptage est connue, la méthode est indiquée (manuel, tube ou caméra).
3. Le comptage accepté est ajouté ici par une PR, puis il entre dans la version publiée suivante.

## Format d'un comptage

Un fichier JSON par lieu compté, dans `comptages/`, nommé en minuscules sans espace (`saint-denis-rachel.json`). Le nom du fichier devient l'identifiant du comptage. Un fichier dont le nom commence par `_` est un exemple : il est vérifié par les tests mais n'entre jamais dans l'application.

| Champ | Obligatoire | Contenu |
| --- | --- | --- |
| `nom` | oui | Description du lieu, par exemple « rue Saint-Denis au nord de la rue Rachel ». |
| `lat`, `lon` | oui | Position du comptage en degrés décimaux (WGS 84). |
| `type` | oui | `segment` pour les deux sens d'un tronçon de rue, `noeud` pour les véhicules qui entrent dans une intersection. |
| `source` | oui | Adresse web ou référence du document où l'on peut vérifier le comptage. |
| `licence` | oui | Licence de la source d'origine, par exemple `CC-BY 4.0`. |
| `date` | oui | Jour du comptage, au format AAAA-MM-JJ. |
| `methode` | oui | `manuel`, `tube` (tube pneumatique) ou `camera`. |
| `auteur` | oui | Nom ou identifiant GitHub de la personne qui propose le comptage. |
| `debits` | oui | Véhicules par heure, par mode : `auto`, `velo`, `bus`, `camion`. Chaque mode a 24 valeurs, de 0 h à 23 h, avec `null` pour une heure non comptée. Au moins une valeur est un nombre. Chaque nombre va de 0 à 9007199254740991. |

Un champ inconnu, vide ou mal formé fait échouer le chargement avec le nom du fichier et du champ : un comptage n'est jamais ignoré en silence.

## Exemple

`comptages/_exemple.json` :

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

Les erreurs de rues (nom, sens, nombre de voies) ne se corrigent pas ici : elles se corrigent dans OpenStreetMap, d'où Trafficity importe le réseau.
