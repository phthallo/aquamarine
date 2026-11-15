# Coolify's app builds this file: it only pulls the image the Image workflow
# pushed, so the production server never compiles. Bump the tag to deploy.
FROM ghcr.io/phthallo/aquamarine:493807c42a8c3bf857c183a69d07d826f29a8846
