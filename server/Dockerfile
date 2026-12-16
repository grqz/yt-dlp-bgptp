FROM node:26-bookworm-slim AS install_tini
RUN apt-get update && apt-get install -y tini


FROM node:26-bookworm-slim AS install
USER node
WORKDIR /app
RUN mkdir config

COPY package.json package-lock.json ./

RUN --mount=type=cache,target=/home/node/.npm,uid=1000,gid=1000 \
    npm ci --omit=dev --no-audit --no-fund


FROM install AS build_base

RUN --mount=type=cache,target=/home/node/.npm,uid=1000,gid=1000 \
    npm ci --no-audit --no-fund

COPY tsconfig.base.json tsconfig.scripts.json ./
# create src folder with chown
COPY --chown=node:node src/scripts/embed_vmbuild.ts src/scripts/embed_vmbuild.ts
RUN npm run buildscripts

COPY tsconfig.vm.json ./
# chown so embed_vmbuild can write to it
COPY --chown=node:node src/vm src/vm/
COPY src/types src/types/
RUN mkdir -p src/main/generated && \
    npm run buildvm && \
    node build/scripts/embed_vmbuild.js


FROM build_base AS build_node
COPY tsconfig.json ./
COPY src/main/ src/main/
RUN npm run buildmain


FROM install AS server_node
ENV DISABLE_SYSTEM_FONTS_LOAD=1
ENV TZ=America/New_York

COPY --from=install_tini /usr/bin/tini /usr/bin/tini
COPY --from=build_node /app/build/main /app/build/main

EXPOSE 4421
ENTRYPOINT [ \
    "/usr/bin/tini", "--", \
    "/usr/local/bin/node", "--permission", "--allow-net", \
    "--allow-fs-read=/app/node_modules", "--allow-fs-read=/app/build/main", \
    "--allow-fs-read=/usr/bin/ldd", "--allow-fs-read=/app/config", \
    "--allow-addons", \
    "build/main/main.js", \
    "--host", "0.0.0.0"]
CMD ["--config-dir", "/app/config"]


FROM denoland/deno:debian-2.9.9 AS server_deno
USER deno
WORKDIR /app
# needed for @napi-rs/canvas
ENV DISABLE_SYSTEM_FONTS_LOAD=1
ENV TZ=America/New_York
ENV DENO_DIR=/app/.cache/deno
ENV DENO_NO_PROMPT=1 DENO_NO_UPDATE_CHECK=1

RUN mkdir config
COPY tsconfig.base.json tsconfig.json package.json deno.lock ./
COPY --from=install --chown=deno:deno /app/node_modules/ node_modules/
COPY --from=build_base --chown=deno:deno /app/src/main/ src/main/
COPY --chown=deno:deno src/main/ src/main/

RUN deno cache --frozen src/main/main.ts

EXPOSE 4421
# tini should come with the deno image
ENTRYPOINT [ \
    "/tini", "--", \
    "/usr/bin/deno", "run", "--allow-env", \
    "--allow-read=/app/node_modules,/usr/bin/ldd,/app/config", "--allow-ffi=/app/node_modules", \
    "--allow-net=www.google.com,0.0.0.0", \
    "/app/src/main/main.ts", \
    "--host", "0.0.0.0"]
CMD ["--config-dir", "/app/config"]
