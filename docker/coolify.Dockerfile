# Coolify's app builds this file: it only pulls the image the Image workflow
# pushed from main, so the production server never compiles. The Image
# workflow starts the deploy once it has pushed `latest`.
FROM ghcr.io/phthallo/aquamarine:latest
