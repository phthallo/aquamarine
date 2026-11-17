# Coolify's app builds this file: it only pulls the image the Image workflow
# pushed, so the production server never compiles. Bump the tag to deploy.
FROM ghcr.io/phthallo/aquamarine:f91539a9038ac39bfc32f9885bcf27a972c1a3e2
