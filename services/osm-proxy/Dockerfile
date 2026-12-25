# Contexte de build : la racine du dépôt (le proxy importe les requêtes et la grille de l'app).
# La même image lance aussi le service de découpage des GTFS (gtfs-worker.ts), avec sa propre commande dans docker-compose.yml.
FROM node:26-alpine
WORKDIR /app
COPY package.json ./
COPY src/engine/overpassQueries.ts src/engine/
COPY src/engine/queryHash.ts src/engine/
COPY src/engine/studyArea.ts src/engine/
COPY src/engine/gtfs.ts src/engine/geo.ts src/engine/roadClasses.ts src/engine/zip.ts src/engine/gtfsCell.ts src/engine/gtfsSources.ts src/engine/
COPY src/state/tiles.ts src/state/
COPY services/osm-proxy/proxy.ts services/osm-proxy/server.ts services/osm-proxy/gtfs-volume.ts services/osm-proxy/gtfs-worker.ts services/osm-proxy/
# Volume des horaires découpés : créé ici au nom de node, pour qu'un volume neuf en prenne le propriétaire.
# npm ne sert pas ici, et son tar a des failles.
RUN npm uninstall -g npm
RUN mkdir -p /data/gtfs && chown node:node /data/gtfs
ENV NODE_ENV=production PORT=8080
USER node
EXPOSE 8080
CMD ["node", "services/osm-proxy/server.ts"]
