# syntax=docker/dockerfile:1
# check=error=true

# The self-hosted runner. Built from the repo root:
#   docker build -f docker/runner.Dockerfile -t aquamarine-runner .
# The context is filtered by docker/runner.Dockerfile.dockerignore.
#
# The runner keeps its key file in /var/lib/aquamarine-runner, which needs a
# volume:
#   docker run -i --rm -v aquamarine-runner:/var/lib/aquamarine-runner \
#     aquamarine-runner init --server https://example.com
#   docker run -d -v aquamarine-runner:/var/lib/aquamarine-runner aquamarine-runner
#
# CI builds the binary first and passes --build-arg BIN_SOURCE=prebuilt,
# which copies ci-out/aquamarine-runner instead of compiling.

ARG BIN_SOURCE=build

FROM docker.io/library/rust:1.100.1-slim-trixie@sha256:391b75c3f92c9be38199a8c5b93a4e05394f1b33e288aac99f327706f918a578 AS build
WORKDIR /src
COPY rust-toolchain.toml ./
RUN rustup toolchain install
COPY Cargo.toml Cargo.lock ./
COPY crates crates
RUN CARGO_BUILD_JOBS=2 cargo build --release --locked -p aquamarine-runner && \
    install -D target/release/aquamarine-runner /out/aquamarine-runner && \
    rm -rf target

FROM scratch AS prebuilt
COPY ci-out/aquamarine-runner /out/aquamarine-runner

FROM ${BIN_SOURCE} AS built

FROM docker.io/library/debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0

# The TLS verifier reads the system's CA certificates.
RUN apt-get update -qq && \
    apt-get install --no-install-recommends -y ca-certificates && \
    rm -rf /var/lib/apt/lists /var/cache/apt/archives

RUN groupadd --system --gid 1000 runner && \
    useradd runner --uid 1000 --gid 1000 --no-create-home --shell /usr/sbin/nologin && \
    install -d -m 0700 -o 1000 -g 1000 /var/lib/aquamarine-runner

COPY --from=built /out/aquamarine-runner /usr/local/bin/aquamarine-runner

ENV STATE_DIRECTORY=/var/lib/aquamarine-runner
VOLUME /var/lib/aquamarine-runner
USER 1000:1000
ENTRYPOINT ["aquamarine-runner"]
CMD ["run"]
