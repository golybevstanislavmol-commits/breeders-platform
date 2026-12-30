FROM node:24-bookworm-slim
WORKDIR /srv
# Build this Dockerfile from the repository root. Only the shadow dependencies,
# shared application sources and browser assets are included. No app entry point.
COPY shadow/package.json shadow/package-lock.json ./
RUN npm ci --ignore-scripts --omit=dev --no-audit --no-fund
COPY src ./src
COPY public ./public
WORKDIR /srv/shadow
COPY shadow/replay ./replay
COPY shadow/brand ./brand
COPY shadow/*.js shadow/*.css shadow/desktopPets.webp ./
# Prepare a blank PostgreSQL cluster before any source or buyer is available.
RUN node --liftoff-only v2Memory.js
# Baseline WebAssembly compilation keeps the embedded PostgreSQL startup peak low.
CMD ["node", "--liftoff-only", "server.js"]
