FROM node:24-bookworm-slim
WORKDIR /srv
ENV NODE_ENV=production
COPY package.json package-lock.json ./
# An inherited Railway start command may invoke npm start. It must not boot V1.
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm pkg set scripts.start="node routing.cts"
COPY src ./src
# Legacy payment validation imports shared JS and district data from public.
# Only the fixed payment asset list in routing.cts can be served over HTTP.
COPY public ./public
COPY routing.cts ./
RUN chmod -R a+rX src public routing.cts package.json
USER node
RUN node -e "require('./routing.cts').gateway('maintenance');require('node:assert/strict').equal(require('./package.json').scripts.start,'node routing.cts')"
CMD ["node", "routing.cts"]
