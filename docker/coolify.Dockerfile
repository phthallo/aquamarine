# Coolify's app builds this file: it only pulls the image the Image workflow
# pushed, so the production server never compiles. Bump the tag to deploy.
FROM ghcr.io/phthallo/aquamarine:05840c63a2c4f3a5ff0b80e9be50daff4b449363
