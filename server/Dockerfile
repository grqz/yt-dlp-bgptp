FROM node:26-bookworm-slim AS install_tini
RUN apt-get update && apt-get install -y tini

FROM node:26-bookworm-slim AS install
USER node
WORKDIR /app

COPY package.json package-lock.json ./

RUN --mount=type=cache,target=/home/node/.npm,uid=1000,gid=1000 \
    npm ci --omit=dev --no-audit --no-fund

FROM install AS build_base

RUN --mount=type=cache,target=/home/node/.npm,uid=1000,gid=1000 \
    npm ci --no-audit --no-fund

COPY tsconfig.base.json tsconfig.vm.json tsconfig.scripts.json tsconfig.json ./
COPY --chown=node:node src/ src/
RUN npm run embed

FROM build_base AS build_node
RUN npm run build

FROM install AS server_node
COPY --from=install_tini /usr/bin/tini /usr/bin/tini
COPY --from=build_node /app/build/main /app/build/main

EXPOSE 4421
ENTRYPOINT [ \
    "/usr/bin/tini", "--", \
    "/usr/local/bin/node", "--permission", "--allow-ffi", "--allow-net", \
    "--allow-fs-read=/app/node_modules", "--allow-fs-read=/app/build/main", \
    "build/main/main.js"]
CMD ["--host", "0.0.0.0"]

FROM denoland/deno:debian-2.9.9 AS server_deno
USER deno
WORKDIR /app
ENV DENO_DIR=/app/.cache/deno
ENV DENO_NO_PROMPT=1 DENO_NO_UPDATE_CHECK=1

COPY --from=install_tini /usr/bin/tini /usr/bin/tini
COPY tsconfig.base.json tsconfig.json package.json deno.lock ./
COPY --from=install --chown=deno:deno /app/node_modules/ node_modules/
COPY --from=build_base --chown=deno:deno /app/src/main/ src/main/

RUN deno cache --frozen src/main/main.ts

EXPOSE 4421
ENTRYPOINT [ \
    "/usr/bin/tini", "--", \
    "/usr/bin/deno", "run", "--allow-env", "--allow-net", \
    "--allow-ffi=/app/node_modules", "--allow-read=/app/node_modules", \
    "/app/src/main/main.ts"]
CMD ["--host", "0.0.0.0"]
