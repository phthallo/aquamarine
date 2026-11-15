# syntax=docker/dockerfile:1
# check=error=true

# The Rust server image that replaces the Rails one at the cutover
# (docs/rewrite/cutover.md). Built from the repo root:
#   docker build -f docker/server.Dockerfile .
# The context is filtered by docker/server.Dockerfile.dockerignore.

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
# wasm-bindgen must equal the crate in Cargo.lock. The sums are the published
# SHA-256 of each release archive.
WORKDIR /web-tools
RUN curl -fsSLO https://github.com/wasm-bindgen/wasm-bindgen/releases/download/0.2.130/wasm-bindgen-0.2.130-x86_64-unknown-linux-musl.tar.gz && \
    curl -fsSLO https://github.com/WebAssembly/binaryen/releases/download/version_133/binaryen-version_133-x86_64-linux.tar.gz && \
    printf '%s  %s\n' \
      9687f3bb551b9f66f37ed32a40d7913a00f7962db653054e56857bc306c3227f wasm-bindgen-0.2.130-x86_64-unknown-linux-musl.tar.gz \
      2dc9c7813f5375db93d96ead4b78222fcc3e2677bbb832297af4797782a37489 binaryen-version_133-x86_64-linux.tar.gz \
      | sha256sum -c - && \
    mkdir -p wasm-bindgen-0.2.130 binaryen-133 && \
    tar -xzf wasm-bindgen-0.2.130-x86_64-unknown-linux-musl.tar.gz -C wasm-bindgen-0.2.130 && \
    tar -xzf binaryen-version_133-x86_64-linux.tar.gz -C binaryen-133 && \
    rm ./*.tar.gz
WORKDIR /src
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

FROM docker.io/library/debian:trixie-slim

# curl is for the health check, Coolify's included.
RUN apt-get update -qq && \
    apt-get install --no-install-recommends -y ca-certificates curl && \
    rm -rf /var/lib/apt/lists /var/cache/apt/archives

RUN groupadd --system --gid 1000 aquamarine && \
    useradd aquamarine --uid 1000 --gid 1000 --no-create-home --shell /usr/sbin/nologin

WORKDIR /app
COPY --from=server /out/aquamarine-server /usr/local/bin/aquamarine-server
COPY --from=server /src/clients/web/dist clients/web/dist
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
