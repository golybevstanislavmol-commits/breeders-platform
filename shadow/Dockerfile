FROM node:24-bookworm-slim AS ui
WORKDIR /srv/shadow
COPY shadow/package.json shadow/package-lock.json ./
RUN npm ci --include=dev --ignore-scripts --no-audit --no-fund
COPY shadow/ui ./ui
COPY shadow/checks/build.mjs ./checks/build.mjs
COPY shadow/tsconfig.json shadow/discountRules.mts shadow/phoneRules.mts shadow/applicationRules.mts ./
COPY public/deskPrice.js public/deskNotes.js public/deskAddress.js public/checkoutAddress.js /srv/public/
COPY src/delivery/geo.js /srv/src/delivery/geo.js
RUN npm run build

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
COPY shadow/*.js shadow/*.mts shadow/*.css shadow/desktopPets.webp ./
COPY --from=ui /srv/shadow/dist ./dist
RUN node -e "require('./server');require('./v2Checkout').checkout().close()"
CMD ["node", "server.js"]
