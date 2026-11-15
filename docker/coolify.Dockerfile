# Coolify's app builds this file: it only pulls the image the Image workflow
# pushed, so the production server never compiles. Bump the tag to deploy.
FROM ghcr.io/phthallo/aquamarine:b76378f8e2cc4728c5b801dcb458e6df91368433
