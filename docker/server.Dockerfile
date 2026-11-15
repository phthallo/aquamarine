# syntax=docker/dockerfile:1
# check=error=true

# The Rust server image that replaces the Rails one at the cutover
# (docs/rewrite/cutover.md). Built from the repo root:
#   docker build -f docker/server.Dockerfile .
# The context is filtered by docker/server.Dockerfile.dockerignore.
#
# The Image workflow builds the server and the web app outside Docker, where
# its caches work better, and passes them in:
#   docker build -f docker/server.Dockerfile --build-arg BIN_SOURCE=prebuilt .
# with the binary at ci-out/aquamarine-server and the web app at
# ci-out/web-dist. BuildKit then skips the build stages.
ARG BIN_SOURCE=server

# The toolchain from rust-toolchain.toml, with the wasm32 target. The wasm
# tools below are x86_64 builds, so this image builds on x86_64 hosts only.
FROM docker.io/library/rust:1.95.0-slim-trixie AS toolchain
WORKDIR /src
RUN apt-get update -qq && \
    apt-get install --no-install-recommends -y ca-certificates curl pkg-config && \
    rm -rf /var/lib/apt/lists /var/cache/apt/archives
COPY rust-toolchain.toml ./
RUN rustup toolchain install && \
    cargo install --locked cargo-chef --version 0.1.78

# cargo-chef's recipe: the manifests and Cargo.lock with every source file
# left out, so the dependency layers below rebuild only when it changes.
FROM toolchain AS planner
COPY Cargo.toml Cargo.lock ./
COPY crates crates
RUN cargo chef prepare --recipe-path recipe.json

# Third-party crates for both builds, cooked one after the other to fit in RAM.
# Each cook takes the profile, target and package of the build it serves, or
# that build compiles them again.
FROM toolchain AS deps
RUN apt-get update -qq && \
    apt-get install --no-install-recommends -y brotli fonts-noto-color-emoji && \
    rm -rf /var/lib/apt/lists /var/cache/apt/archives
COPY script/web-tools.sh /tmp/
RUN /tmp/web-tools.sh /web-tools
ENV CARGO_INCREMENTAL=0
COPY --from=planner /src/recipe.json recipe.json
# One job: the web profile's fat LTO peaks at about 6.4 GB in one rustc,
# which leaves no room for a second job on a 7 GB GitHub runner.
RUN CARGO_BUILD_JOBS=1 cargo chef cook --locked --recipe-path recipe.json \
      --profile web --target wasm32-unknown-unknown -p aquamarine-web
RUN CARGO_BUILD_JOBS=2 cargo chef cook --locked --recipe-path recipe.json \
      --release -p aquamarine-server --bin aquamarine-server

# The Slint web app in clients/web/dist, served at /:account/app.
FROM deps AS web
COPY Cargo.toml Cargo.lock ./
COPY crates crates
COPY clients/web clients/web
COPY script/web-build.sh script/
ENV WEB_TOOLS=/web-tools \
    CARGO_BUILD_JOBS=1
# target/ goes in the same step, so the cache export leaves out the copy this
# layer makes of it.
RUN script/web-build.sh --locked && rm -rf target

FROM deps AS server
# Taken from the web stage first, so BuildKit runs the two builds one after
# the other instead of side by side in the same RAM. The dependencies are
# already in deps, so a new web build does not recompile them.
COPY --from=web /src/clients/web/dist clients/web/dist
ENV CARGO_BUILD_JOBS=2
COPY Cargo.toml Cargo.lock ./
COPY crates crates
# Pages the server embeds with include_str!.
COPY docs/extensions docs/extensions
COPY community community
RUN cargo build --release --locked -p aquamarine-server --bin aquamarine-server && \
    install -D target/release/aquamarine-server /out/aquamarine-server && \
    rm -rf target

# The same two outputs at the same paths, built by the Image workflow.
FROM scratch AS prebuilt
COPY ci-out/aquamarine-server /out/aquamarine-server
COPY ci-out/web-dist /src/clients/web/dist

FROM ${BIN_SOURCE} AS built

FROM docker.io/library/debian:trixie-slim

# curl is for the health check, Coolify's included.
RUN apt-get update -qq && \
    apt-get install --no-install-recommends -y ca-certificates curl && \
    rm -rf /var/lib/apt/lists /var/cache/apt/archives

RUN groupadd --system --gid 1000 aquamarine && \
    useradd aquamarine --uid 1000 --gid 1000 --no-create-home --shell /usr/sbin/nologin

WORKDIR /app
COPY --from=built /out/aquamarine-server /usr/local/bin/aquamarine-server
COPY --from=built /src/clients/web/dist clients/web/dist
COPY community community

# Docker lets unprivileged users bind ports below 1024 inside the container
# (net.ipv4.ip_unprivileged_port_start=0), as the Rails image relies on too.
ENV AQUAMARINE_ENV=production \
    AQUAMARINE_BIND=0.0.0.0:80 \
    AQUAMARINE_WEB_CLIENT=slint \
    AQUAMARINE_WEB_DIST=/app/clients/web/dist \
    AQUAMARINE_COMMUNITY_DIR=/app/community

USER 1000:1000
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
    CMD curl -fsS -o /dev/null http://127.0.0.1/up || exit 1
CMD ["aquamarine-server"]
