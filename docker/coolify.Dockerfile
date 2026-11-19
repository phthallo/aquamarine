# Coolify's app builds this file: it only pulls the image the Image workflow
# pushed from main, so the production server never compiles. Deploy once the
# workflow has pushed `latest`.
FROM ghcr.io/phthallo/aquamarine:latest
