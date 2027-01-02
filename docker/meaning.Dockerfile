# syntax=docker/dockerfile:1
# check=error=true

# The service that turns texts into vectors for search by meaning
# (crates/aquamarine-meaning). Built from the repo root:
#   docker build -f docker/meaning.Dockerfile -t aquamarine-meaning .
# The context is filtered by docker/meaning.Dockerfile.dockerignore.
#
# The model is in the image: nothing is downloaded when it runs, so it needs
# no internet access and works with a read-only file system.
#
# CI builds the binary first and passes --build-arg BIN_SOURCE=prebuilt,
# which copies ci-out/aquamarine-meaning instead of compiling.

ARG BIN_SOURCE=build

FROM docker.io/library/debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS debian
RUN apt-get update -qq && \
    apt-get install --no-install-recommends -y ca-certificates curl && \
    rm -rf /var/lib/apt/lists /var/cache/apt/archives

FROM debian AS model
ARG MODEL_REVISION=614241f622f53c4eeff9890bdc4f31cfecc418b3
ARG TOKENIZER_SHA256=0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39
ARG MODEL_SHA256=dd476dd0c2514e9b9be83aeb3853fac0763e0bdf4a71645407587d77c48a2d88
ARG MODEL_PAGE=https://huggingface.co/intfloat/multilingual-e5-small
WORKDIR /model
# The service checks SHA256SUMS again when it starts. The licence text in
# docker/ is right only while the model's page says MIT.
RUN from="$MODEL_PAGE/resolve/$MODEL_REVISION" && \
    curl -fsSL --retry 3 -o model.onnx "$from/onnx/model_qint8_avx512_vnni.onnx" && \
    curl -fsSL --retry 3 -o tokenizer.json "$from/tokenizer.json" && \
    curl -fsSL --retry 3 -o README.md "$from/README.md" && \
    printf '%s  %s\n' "$MODEL_SHA256" model.onnx "$TOKENIZER_SHA256" tokenizer.json >SHA256SUMS && \
    sha256sum -c SHA256SUMS && \
    { grep -qx 'license: mit' README.md || { echo "the model's page no longer says MIT" >&2; exit 1; }; }
COPY docker/meaning-model-licence.txt LICENSE

FROM docker.io/library/rust:1.101.0-slim-trixie@sha256:80ef3a39857119e38e07dec5b547e64e0834a0454a94786fd3b4addf82d18f97 AS build
WORKDIR /src
COPY rust-toolchain.toml ./
RUN rustup toolchain install
COPY Cargo.toml Cargo.lock ./
COPY crates crates
RUN CARGO_BUILD_JOBS=2 cargo build --release --locked -p aquamarine-meaning && \
    install -D target/release/aquamarine-meaning /out/aquamarine-meaning && \
    rm -rf target

FROM scratch AS prebuilt
COPY ci-out/aquamarine-meaning /out/aquamarine-meaning

FROM ${BIN_SOURCE} AS built

# With curl for the health check.
FROM debian
RUN groupadd --system --gid 1000 meaning && \
    useradd meaning --uid 1000 --gid 1000 --no-create-home --shell /usr/sbin/nologin

COPY --from=model /model /model
COPY --from=built /out/aquamarine-meaning /usr/local/bin/aquamarine-meaning

ENV AQUAMARINE_MEANING_BIND=0.0.0.0:80 \
    AQUAMARINE_MEANING_MODEL=/model

USER 1000:1000
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
    CMD curl -fsS -o /dev/null http://127.0.0.1/up || exit 1
CMD ["aquamarine-meaning"]
