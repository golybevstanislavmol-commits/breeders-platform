FROM node:24-bookworm-slim
WORKDIR /srv/shadow
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --omit=dev --no-audit --no-fund
COPY replay ./replay
COPY catalog.js catalogPhotos.js catalogView.js catalog.css ./
COPY sales.js movements.js invoice.js amount.js server.js access.js store.js sync.js http.js view.js style.css source.js onec.js ./
CMD ["node", "server.js"]
