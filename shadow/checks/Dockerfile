# One-off private comparison. No web listener, gateway or application startup.
FROM node:24-bookworm-slim
WORKDIR /srv
COPY shadow/package.json shadow/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
WORKDIR /srv/shadow
COPY shadow/replay/ ./replay/
COPY shadow/amount.mts ./
COPY shadow/legacyBank.mts shadow/source.cts shadow/v2Database.cts shadow/v2Ledger.cts shadow/v2Sql.cts shadow/v2Import.cts shadow/v2Tables.cts shadow/v2Compare.cts ./
COPY shadow/checks/compareSnapshot.mts ./checks/
COPY src /srv/src
COPY public/deskRedemption.js public/loyaltyPoints.js public/productOffers.js public/shopOffers.js /srv/public/
COPY shadow/v2Onec.cts shadow/phoneRules.mts shadow/v2CustomersDelta.cts ./
COPY scripts/archive-addresses.js /srv/scripts/
COPY shadow/applicationCities.cts shadow/addressMerge.mts shadow/archiveFacts.mts shadow/archiveAddress.mts shadow/addressRules.mts shadow/shopAddresses.mts shadow/profilePages.mts ./
COPY shadow/archiveSnapshot.cts shadow/v2Delta.cts shadow/disabledTrials.cts ./
COPY shadow/checks/releaseStatus.mts shadow/checks/mergeSnapshot.mts shadow/checks/releaseReady.mts shadow/checks/legacyPayments.mts shadow/checks/releaseSites.mts shadow/checks/archiveStudy.mts ./checks/
COPY shadow/checks/archivePlan.mts ./checks/
COPY shadow/access.mts shadow/roles.mts shadow/historySource.cts ./
RUN node -e "require('./historySource.cts');require('./archiveFacts.mts');require('./v2Onec.cts');require('./v2CustomersDelta.cts')"
USER node
CMD ["node","checks/compareSnapshot.mts"]
