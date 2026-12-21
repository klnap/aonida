FROM node:26.13.1-bookworm-slim AS tools
WORKDIR /app
COPY --chmod=755 bun /usr/local/bin/bun
COPY package.json bun.lock aonida.tgz ./
RUN bun install --production --ignore-scripts --frozen-lockfile

FROM tools AS build
RUN bun install --ignore-scripts --frozen-lockfile
COPY app.config.ts orders.module.ts tsconfig.json ./
COPY src src
COPY models models
COPY events events
COPY operations operations
COPY migrations migrations
RUN AONIDA_BUILD_KEY=$(node -p "require('crypto').randomBytes(32).toString('base64')") DATABASE_URL=postgres://127.0.0.1:1/build bun run build
RUN chown node:node /app && chown -R node:node migrations .aonida
USER node

FROM tools AS server
COPY runtime-dependencies.mjs runtime-policy.mjs ./
RUN node runtime-dependencies.mjs

FROM node:26.13.1-bookworm-slim AS runtime
# Refresh only installed packages from signed Debian repositories.
# Capture the resulting OS inventory with the candidate. Rebuild with --no-cache
# for a new security review, then deploy the reviewed image by digest.
RUN apt-get update -qq \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends --only-upgrade \
    bsdutils libblkid1 libc-bin libc6 libmount1 libpam-modules libpam-modules-bin \
    libpam-runtime libpam0g libsmartcols1 libuuid1 libzstd1 login mount passwd \
    util-linux util-linux-extra zlib1g \
 && rm -r /var/lib/apt/lists/*
# Only the Node runtime is needed after packaging.
RUN rm /usr/local/bin/npm /usr/local/bin/npx && rm -r /usr/local/lib/node_modules/npm
WORKDIR /app
ENV NODE_ENV=production
COPY --from=server /runtime/ ./
COPY --from=build /app/.aonida/build .aonida/build
COPY package.json measure.mjs worker.mjs proxy.mjs probe.mjs ./
COPY migrations migrations
USER node
CMD ["node","--import","./measure.mjs","node_modules/.bin/aonida","start"]
