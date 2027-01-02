FROM node:24-bookworm-slim AS ui
WORKDIR /srv/shadow
COPY shadow/package.json shadow/package-lock.json ./
RUN npm ci --include=dev --ignore-scripts --no-audit --no-fund
COPY shadow/ui ./ui
COPY shadow/checks/build.mts ./checks/build.mts
COPY shadow/tsconfig.json shadow/*.mts ./
COPY src/delivery/geo.js /srv/src/delivery/geo.js
RUN npm run build

FROM node:24-bookworm-slim
WORKDIR /srv
# Build this Dockerfile from the repository root. Only the shadow dependencies,
# shared application sources and browser assets are included. No app entry point.
COPY shadow/package.json shadow/package-lock.json ./
RUN npm ci --ignore-scripts --omit=dev --no-audit --no-fund
COPY src ./src
COPY scripts/archive-addresses.js ./scripts/archive-addresses.js
COPY public ./public
WORKDIR /srv/shadow
COPY shadow/replay ./replay
COPY shadow/brand ./brand
COPY shadow/*.cts shadow/*.mts shadow/*.css shadow/desktopPets.webp ./
COPY --from=ui /srv/shadow/dist ./dist
COPY shadow/checks/*.mts ./checks/
RUN node -e "require('./history.cts');require('./customerHistory.cts')"
USER node
CMD ["node","checks/compareSnapshot.mts"]
