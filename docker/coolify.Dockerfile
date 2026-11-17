# Coolify's app builds this file: it only pulls the image the Image workflow
# pushed, so the production server never compiles. Bump the tag to deploy.
FROM ghcr.io/phthallo/aquamarine:b9128cb4b01429b2994c8bd868a5a236f7e9a39e
