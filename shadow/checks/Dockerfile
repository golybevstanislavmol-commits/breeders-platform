# One-off private comparison. No web listener, gateway or application startup.
FROM node:24-bookworm-slim
WORKDIR /srv/shadow
COPY shadow/package.json shadow/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY shadow/source.cts shadow/v2Database.cts shadow/v2Ledger.cts shadow/v2Sql.cts shadow/v2Import.cts shadow/v2Tables.cts shadow/v2Compare.cts ./
COPY shadow/checks/compareSnapshot.mts ./checks/
USER node
CMD ["node","checks/compareSnapshot.mts"]
