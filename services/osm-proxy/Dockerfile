# Contexte de build : la racine du dépôt (le proxy importe les requêtes et la grille de l'app).
FROM node:26-alpine
WORKDIR /app
COPY package.json ./
COPY src/engine/overpassQueries.ts src/engine/
COPY src/engine/queryHash.ts src/engine/
COPY src/engine/studyArea.ts src/engine/
COPY src/state/tiles.ts src/state/
COPY services/osm-proxy/proxy.ts services/osm-proxy/server.ts services/osm-proxy/
ENV NODE_ENV=production PORT=8080
USER node
EXPOSE 8080
CMD ["node", "services/osm-proxy/server.ts"]
