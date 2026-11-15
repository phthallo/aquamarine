# syntax=docker/dockerfile:1
# check=error=true

# This Dockerfile is designed for production, not development. Use with Kamal or build'n'run by hand:
# docker build -t aquamarine .
# docker run -d -p 80:80 -e RAILS_MASTER_KEY=<value from config/master.key> --name aquamarine aquamarine

# For a containerized dev environment, see Dev Containers: https://guides.rubyonrails.org/getting_started_with_devcontainer.html

# Make sure RUBY_VERSION matches the Ruby version in .ruby-version
ARG RUBY_VERSION=3.4.8
FROM docker.io/library/ruby:$RUBY_VERSION-slim AS base

# Rails app lives here
WORKDIR /rails

# Install base packages
RUN apt-get update -qq && \
    apt-get install --no-install-recommends -y curl wget libjemalloc2 postgresql-client && \
    ln -s /usr/lib/$(uname -m)-linux-gnu/libjemalloc.so.2 /usr/local/lib/libjemalloc.so && \
    rm -rf /var/lib/apt/lists /var/cache/apt/archives

# Set production environment variables and enable jemalloc for reduced memory usage and latency.
ENV RAILS_ENV="production" \
    BUNDLE_DEPLOYMENT="1" \
    BUNDLE_PATH="/usr/local/bundle" \
    BUNDLE_WITHOUT="development" \
    LD_PRELOAD="/usr/local/lib/libjemalloc.so"

# The client build: one Vite bundle serves the Tauri app and the web app at
# /:account/app, which reads it from clients/app/dist through public/client.
FROM docker.io/library/node:22-slim AS client
WORKDIR /client
RUN npm install -g pnpm@10
COPY clients/app/package.json clients/app/pnpm-lock.yaml clients/app/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
# The client imports the shared stylesheet from the Rails app.
COPY app/assets/stylesheets /app/assets/stylesheets
COPY clients/app .
RUN pnpm build

# The Rust toolchain from rust-toolchain.toml, with the wasm32 target, for
# the web build and the Rust server. The wasm tools below are x86_64 builds,
# so the web stage builds on x86_64 hosts only.
FROM docker.io/library/rust:1.95.0-slim-trixie AS toolchain
WORKDIR /src
RUN apt-get update -qq && \
    apt-get install --no-install-recommends -y ca-certificates curl pkg-config && \
    rm -rf /var/lib/apt/lists /var/cache/apt/archives
COPY rust-toolchain.toml ./
RUN rustup toolchain install

# The Slint web app (script/web-build.sh) in clients/web/dist, served at
# /:account/app when AQUAMARINE_WEB_CLIENT=slint. The profile's fat LTO
# peaks at 6.4 GB in one rustc, so the builder needs about 8 GB of RAM.
FROM toolchain AS web
RUN apt-get update -qq && \
    apt-get install --no-install-recommends -y brotli fonts-noto-color-emoji && \
    rm -rf /var/lib/apt/lists /var/cache/apt/archives
# wasm-bindgen must equal the crate in Cargo.lock. The sums are the published
# SHA-256 of each release archive, as in the CI web job.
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
COPY Cargo.toml Cargo.lock ./
COPY crates crates
COPY clients/web clients/web
COPY script/web-build.sh script/
ENV WEB_TOOLS=/web-tools \
    CARGO_BUILD_JOBS=1 \
    CARGO_INCREMENTAL=0
RUN script/web-build.sh --locked

# The Rust server binary. The final image still runs Rails: the single
# cutover (docs/rust-slint-rewrite.md, Phase 5) swaps Rails for this binary
# in one step, so nothing copies it yet. Build it alone with
# `docker build --target server .`.
FROM toolchain AS server
COPY Cargo.toml Cargo.lock ./
COPY crates crates
# Pages the server embeds with include_str!.
COPY docs docs
COPY community community
RUN cargo build --release --locked -p aquamarine-server --bin aquamarine-server

# Throw-away build stage to reduce size of final image
FROM base AS build

# Install packages needed to build gems
RUN apt-get update -qq && \
    apt-get install --no-install-recommends -y build-essential git libpq-dev libyaml-dev pkg-config && \
    rm -rf /var/lib/apt/lists /var/cache/apt/archives

# Install application gems
COPY vendor/* ./vendor/
COPY Gemfile Gemfile.lock ./

RUN bundle install && \
    rm -rf ~/.bundle/ "${BUNDLE_PATH}"/ruby/*/cache "${BUNDLE_PATH}"/ruby/*/bundler/gems/*/.git && \
    # -j 1 disable parallel compilation to avoid a QEMU bug: https://github.com/rails/bootsnap/issues/495
    bundle exec bootsnap precompile -j 1 --gemfile

# Copy application code and the client builds
COPY . .
COPY --from=client /client/dist ./clients/app/dist
COPY --from=web /src/clients/web/dist ./clients/web/dist

# Precompile bootsnap code for faster boot times.
# -j 1 disable parallel compilation to avoid a QEMU bug: https://github.com/rails/bootsnap/issues/495
RUN bundle exec bootsnap precompile -j 1 app/ lib/

# Propshaft still serves the sign-in pages' stylesheet and script.
RUN SECRET_KEY_BASE_DUMMY=1 ./bin/rails assets:precompile

# Final stage for app image
FROM base

# Run and own only the runtime files as a non-root user for security
RUN groupadd --system --gid 1000 rails && \
    useradd rails --uid 1000 --gid 1000 --create-home --shell /bin/bash
USER 1000:1000

# Copy built artifacts: gems, application
COPY --chown=rails:rails --from=build "${BUNDLE_PATH}" "${BUNDLE_PATH}"
COPY --chown=rails:rails --from=build /rails /rails

# Entrypoint prepares the database.
ENTRYPOINT ["/rails/bin/docker-entrypoint"]

# Start server via Thruster by default, this can be overwritten at runtime
EXPOSE 80
CMD ["./bin/thrust", "./bin/rails", "server"]
