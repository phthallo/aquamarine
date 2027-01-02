# syntax=docker/dockerfile:1
# check=error=true

# The server image. Built from the repo root:
#   docker build -f docker/server.Dockerfile .
# The context is filtered by docker/server.Dockerfile.dockerignore.
#
# The Image workflow builds the server and the web app outside Docker, where
# its caches work better, and passes them in:
#   docker build -f docker/server.Dockerfile --build-arg BIN_SOURCE=prebuilt .
# with the binary at ci-out/aquamarine-server and the client build at
# ci-out/web-dist. BuildKit then skips the build stages. A local build can
# pass --build-arg AQUAMARINE_GIT_SHA=<sha> to report its commit.
ARG BIN_SOURCE=server

# The toolchain from rust-toolchain.toml.
FROM docker.io/library/rust:1.101.0-slim-trixie@sha256:80ef3a39857119e38e07dec5b547e64e0834a0454a94786fd3b4addf82d18f97 AS toolchain
WORKDIR /src
RUN apt-get update -qq && \
    apt-get install --no-install-recommends -y ca-certificates curl pkg-config && \
    rm -rf /var/lib/apt/lists /var/cache/apt/archives
COPY rust-toolchain.toml ./
RUN rustup toolchain install && \
    cargo install --locked cargo-chef --version 0.1.78

# cargo-chef's recipe: the manifests and Cargo.lock with every source file
# left out, so the dependency layer below rebuilds only when it changes.
FROM toolchain AS planner
COPY Cargo.toml Cargo.lock ./
COPY crates crates
RUN cargo chef prepare --recipe-path recipe.json

# Third-party crates for the server build. The cook takes the build's
# profile and package, or the build compiles them again.
FROM toolchain AS deps
ENV CARGO_INCREMENTAL=0
COPY --from=planner /src/recipe.json recipe.json
RUN CARGO_BUILD_JOBS=2 cargo chef cook --locked --recipe-path recipe.json \
      --release -p aquamarine-server --bin aquamarine-server

# The client's date parser, crates/aquamarine-wasm, as clients/app/script/
# build-wasm.mjs builds it. The wasm-bindgen-cli version is the one
# crates/aquamarine-wasm/Cargo.toml pins.
FROM toolchain AS wasm
RUN cargo install --locked wasm-bindgen-cli --version 0.2.130
COPY Cargo.toml Cargo.lock ./
COPY crates crates
RUN CARGO_BUILD_JOBS=2 cargo build --locked -p aquamarine-wasm --target wasm32-unknown-unknown --profile wasm && \
    wasm-bindgen --target web --out-dir /out/wasm target/wasm32-unknown-unknown/wasm/aquamarine_wasm.wasm && \
    CARGO_BUILD_JOBS=2 cargo build --locked -p aquamarine-wasm-runs --target wasm32-unknown-unknown --profile wasm && \
    wasm-bindgen --target web --out-dir /out/wasm_runs target/wasm32-unknown-unknown/wasm/aquamarine_wasm_runs.wasm && \
    rm -rf target

# The client build: one Vite bundle serves the Tauri app and the web app at
# /:account/app, which reads it from clients/app/dist.
FROM docker.io/library/node:22-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee AS client
WORKDIR /client
RUN npm install -g pnpm@10
COPY clients/app/package.json clients/app/pnpm-lock.yaml clients/app/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY clients/app .
COPY --from=wasm /out/wasm src/wasm
COPY --from=wasm /out/wasm_runs src/wasm_runs
# The commit and build time the app and GET /version report; "dev" without them.
ARG AQUAMARINE_GIT_SHA= AQUAMARINE_BUILT_AT=
# `pnpm build` without its wasm step, which the stage above ran.
RUN pnpm exec vite build && node script/precompress.mjs dist && \
    mkdir -p /src/clients/app && mv dist /src/clients/app/dist

FROM deps AS server
ENV CARGO_BUILD_JOBS=2
COPY Cargo.toml Cargo.lock ./
COPY crates crates
# Files the server embeds with include_str! and include_bytes!.
COPY docs/extensions docs/extensions
COPY docs/changelog docs/changelog
COPY community community
COPY clients/app/src/extensions/relay.js clients/app/src/extensions/relay.js
COPY clients/app/src/demo/starter clients/app/src/demo/starter
COPY clients/app/src/styles/application.css clients/app/src/styles/application.css
COPY clients/app/src/styles/brand-buttons.css clients/app/src/styles/brand-buttons.css
COPY clients/app/src/assets/my-handwriting.woff2 clients/app/src/assets/my-handwriting.woff2
ARG AQUAMARINE_GIT_SHA= AQUAMARINE_BUILT_AT=
RUN cargo build --release --locked -p aquamarine-server --bin aquamarine-server && \
    install -D target/release/aquamarine-server /out/aquamarine-server && \
    rm -rf target
# After the build, so a client change does not rebuild the server.
COPY --from=client /src/clients/app/dist /src/clients/app/dist

# The same two outputs at the same paths, built by the Image workflow.
FROM scratch AS prebuilt
COPY ci-out/aquamarine-server /out/aquamarine-server
COPY ci-out/web-dist /src/clients/app/dist

FROM ${BIN_SOURCE} AS built

FROM docker.io/library/debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979

# curl is for the health check, Coolify's included.
RUN apt-get update -qq && \
    apt-get install --no-install-recommends -y ca-certificates curl && \
    rm -rf /var/lib/apt/lists /var/cache/apt/archives

RUN groupadd --system --gid 1000 aquamarine && \
    useradd aquamarine --uid 1000 --gid 1000 --no-create-home --shell /usr/sbin/nologin

WORKDIR /app
COPY --from=built /out/aquamarine-server /usr/local/bin/aquamarine-server
COPY --from=built /src/clients/app/dist clients/app/dist
COPY community community
# Attachments when no S3 bucket is set; lost on redeploy without a volume.
RUN mkdir -p storage/files && chown -R 1000:1000 storage

# Docker lets unprivileged users bind ports below 1024 inside the container
# (net.ipv4.ip_unprivileged_port_start=0).
ENV AQUAMARINE_ENV=production \
    AQUAMARINE_BIND=0.0.0.0:80 \
    AQUAMARINE_WEB_DIST=/app/clients/app/dist \
    AQUAMARINE_COMMUNITY_DIR=/app/community \
    AQUAMARINE_FILES_DIR=/app/storage/files

USER 1000:1000
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
    CMD curl -fsS -o /dev/null http://127.0.0.1/up || exit 1
CMD ["aquamarine-server"]
