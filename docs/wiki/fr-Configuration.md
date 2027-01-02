[English version](Configuration)

<!-- Les variables d'environnement de l'application Trafficity et de son proxy OpenStreetMap, avec l'effet et la valeur par défaut de chacune. -->

# Configuration

Trafficity lit ses réglages dans des variables d'environnement. Toutes sont facultatives : sans aucune, l'application fonctionne comme décrit dans la [Prise en main](fr-Prise-en-main). Le fichier `.env.example`, à la racine du dépôt, liste les variables de l'application avec leurs valeurs par défaut. Copiez-le en `.env` pour les changer.

## Application

Les variables de l'application commencent par `VITE_`. Vite les lit quand il construit l'application (`npm run build`) ou démarre le serveur de développement (`npm run dev`), et les copie telles quelles dans le JavaScript qu'il publie. Toute personne qui ouvre le site peut les lire : n'y mettez jamais de clé ni de secret. Un fond de carte qui exige une clé dans son adresse (`?key=…`) la montre à chaque visiteur : prenez une clé limitée à votre domaine. Pour changer une valeur, construisez de nouveau l'application ou relancez `npm run dev`.

| Variable | Effet | Valeur par défaut |
| --- | --- | --- |
| `VITE_MAP_STYLE_URL` | Adresse du style du fond de carte. Une valeur vide donne la valeur par défaut. | `https://tiles.openfreemap.org/styles/positron` |
| `VITE_OVERPASS_URLS` | Serveurs Overpass, séparés par des virgules. L'application interroge le premier et passe au suivant seulement en cas d'échec du précédent. Une liste vide donne la valeur par défaut. Avec un proxy, l'application de bureau ne se tourne vers ces serveurs que si le proxy échoue ; la démo web utilise le proxy seul. | `https://overpass-api.de/api/interpreter,https://maps.mail.ru/osm/tools/overpass/api/interpreter` |
| `VITE_OSM_PROXY_URL` | Adresse d'un proxy OSM (voir plus bas), avec ou sans barre finale. Défini, l'application demande chaque case de 1 km au proxy avant d'interroger Overpass. | aucun : l'application de bureau passe par le relais du projet, `npm run dev` interroge Overpass directement |
| `VITE_OVERPASS_CACHE_DAYS` | Nombre de jours pendant lesquels une réponse Overpass téléchargée reste sur votre ordinateur avant d'être téléchargée de nouveau. Prenez un nombre positif : 0, un nombre négatif ou une valeur qui n'est pas un nombre donne la valeur par défaut. | `30` |
| `VITE_SECTOR_GROUPS` | Coupe les [groupes de secteurs](fr-Groupes-de-secteurs) quand la valeur est `0`. Toute autre valeur, ou aucune, les laisse activés. | activé |
| `VITE_GTFS_PRELOAD` | Précharge les horaires d'autobus (GTFS) de chaque case à l'import d'un secteur ou d'un groupe quand la valeur est `1` : l'application les demande au proxy OSM, ou au relais du projet dans l'application de bureau. Toute autre valeur, ou aucune, n'envoie aucune demande d'horaires. | désactivé |
| `VITE_DEMO` | Construit la démo web quand la valeur est `1` : 10 secteurs au plus, pas d'enregistrement dans un fichier, et le mot « démo » dans l'en-tête. Toute autre valeur, ou aucune, construit l'application complète. | désactivé |
| `VITE_OPENPANEL_API_URL` | Adresse d'une API OpenPanel, avec ou sans barre oblique finale. Dans la démo web (`VITE_DEMO=1`) et avec `VITE_OPENPANEL_CLIENT_ID`, chaque chargement de page envoie une vue de page à OpenPanel, sans témoin. Rien ne part quand le navigateur demande de ne pas être suivi (Global Privacy Control ou Do Not Track), ni depuis l'application de bureau. | aucun, rien n'est envoyé |
| `VITE_OPENPANEL_CLIENT_ID` | Client ID du projet OpenPanel qui reçoit les vues de page. Les deux variables sont nécessaires. | aucun, rien n'est envoyé |

## Proxy OSM

Le proxy OSM (`services/osm-proxy/` dans le dépôt) se place entre la démo web et un serveur Overpass. Il répond à un seul type de demande, les rues ou le contexte d'une case de 1 km, et limite le nombre de demandes par visiteur. L'application de bureau et la démo web du projet joignent le proxy du projet par un relais. Vous n'avez besoin de votre propre proxy que pour héberger votre propre démo web.

Le proxy lit ces variables à son démarrage. Pour les nombres lus par `RATE_LIMIT_PER_MIN`, `MAX_QUEUE`, `CACHE_HOURS`, `CACHE_MAX_MB` et `UPSTREAM_TIMEOUT_S`, une valeur absente, vide, négative ou non numérique donne la valeur par défaut, et 0 est accepté. `UPSTREAM_TIMEOUT_S` est arrondi à la milliseconde supérieure, et une valeur de plus de `2147483.647` (environ 24 jours) donne la valeur par défaut. Un `CACHE_HOURS` ou un `CACHE_MAX_MB` si grand que sa conversion en millisecondes ou en octets n'est plus un nombre fini donne aussi la valeur par défaut.

| Variable | Effet | Valeur par défaut |
| --- | --- | --- |
| `PORT` | Port sur lequel le proxy écoute. | `8080` |
| `OVERPASS_URL` | Adresse du serveur Overpass que le proxy interroge, sans barre finale. | `http://overpass` |
| `ALLOWED_ORIGINS` | Origines web autorisées à lire les réponses dans un navigateur, séparées par des virgules. Mettez-y l'adresse de votre démo web. | aucune, aucune origine n'est autorisée |
| `RATE_LIMIT_PER_MIN` | Demandes autorisées par minute pour chaque adresse de visiteur. | `30` |
| `MAX_CONCURRENT` | Requêtes Overpass qui tournent en même temps. Entier d'au moins 1, sinon le proxy refuse de démarrer. | `2` |
| `MAX_QUEUE` | Requêtes autorisées à attendre leur tour. Au-delà, le proxy répond 503, aussi à `/api/status` et `/api/timestamp` quand ils doivent interroger Overpass. | `20` |
| `CACHE_HOURS` | Heures pendant lesquelles une réponse reste dans le cache du proxy. | `6` |
| `CACHE_MAX_MB` | Taille du cache en mégaoctets. | `256` |
| `UPSTREAM_TIMEOUT_S` | Secondes d'attente d'Overpass avant que le proxy abandonne. | `95` |
| `RELAIS_SECRET` | Secret partagé avec un relais placé devant le proxy. Quand il est défini, le proxy répond 403 à toute demande qui ne porte pas ce secret dans `X-Trafficity-Relais`, et la limite par visiteur compte l'adresse que le relais donne dans `X-Trafficity-Client-Ip`. | aucun, le proxy sert toutes les demandes, ignore ces deux en-têtes et compte l'adresse de la connexion |
| `GTFS_ACTIVE` | Sert les horaires d'autobus des sociétés de transport, découpés par case de 1 km, sur `/api/gtfs` quand la valeur est `oui`. Le service de découpage du fichier Compose ne les télécharge, une fois par jour, qu'avec la même valeur. | désactivé, `/api/gtfs` répond 404 |
| `GTFS_DIR` | Dossier où le proxy lit les horaires découpés. | `/data/gtfs` |

Le fichier `docker-compose.yml` du proxy lui transmet `ALLOWED_ORIGINS`, `RATE_LIMIT_PER_MIN`, `MAX_CONCURRENT`, `CACHE_HOURS`, `CACHE_MAX_MB`, `RELAIS_SECRET` et `GTFS_ACTIVE`, avec les valeurs par défaut ci-dessus, et fixe `OVERPASS_URL` sur son propre service Overpass. Il ne transmet pas `PORT`, `MAX_QUEUE`, `UPSTREAM_TIMEOUT_S` ni `GTFS_DIR` : les définir dans l'environnement de l'hôte ne change rien tant que vous ne les ajoutez pas à la section `environment` de ce fichier.
