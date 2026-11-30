# syntax=docker/dockerfile:1
# One image for every environment: the bundle carries no environment values.
# Keycloak settings come from the container environment at start
# (docker/runtime-config.sh), and /api/ is reached same-origin through
# whatever routes the host (a local reverse proxy, or a Kubernetes Ingress).

# The build stage only produces static files (HTML, JS, CSS), identical for any
# CPU, so it always runs on the machine that builds (an Apple Silicon Mac builds
# natively instead of emulating amd64). The final stage is multi-platform:
# `docker buildx build --platform linux/amd64,linux/arm64` still works.
FROM --platform=$BUILDPLATFORM node:22-alpine AS build
WORKDIR /app

# Layer 1: dependencies. Rebuilt only when package.json / package-lock.json
# change; npm's download cache survives even then.
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund

# Layer 2: build inputs, most stable first, so a change in src/ keeps the
# larger, rarely changing public/ assets (hero media) in cache.
COPY tsconfig.json tsconfig.app.json tsconfig.node.json tsconfig.test.json vite.config.ts vitest.config.ts index.html ./
COPY public ./public
COPY src ./src

# `npm run build` is `tsc -b && vite build`: the full type check stays. The
# TypeScript projects are incremental, and their build info lives in a cache
# mount, so a rebuild re-checks only what changed.
RUN --mount=type=cache,target=/app/node_modules/.tmp npm run build

FROM nginxinc/nginx-unprivileged:1.27-alpine
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --chmod=0755 docker/runtime-config.sh /docker-entrypoint.d/40-runtime-config.sh
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
