# robo-blog-builder editor — runs the local editor UI + API + static preview
# in a single container. Intended for `docker compose up`, with the host repo
# mounted at /app so edits persist on disk.

FROM node:22-slim

# Debian slim misses a few tools we need:
#   - git     → required by the git-commit publish plugin
#   - ca-certs → for git over https
#   - libvips  → sharp (feature-image sizing) prefers a system libvips
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates libvips \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install root deps first (layer-cached separately from source).
COPY package.json package-lock.json* ./
RUN npm install --omit=dev || npm install

# Install editor deps the same way. We need devDependencies here because
# the editor's Vite dev server is devDependency-only.
COPY editor/package.json editor/package-lock.json* ./editor/
RUN npm --prefix editor install

# Copy the rest of the builder source. When running via docker-compose the
# host repo gets mounted over this, but shipping it means the image also
# works standalone (e.g. `docker run robo-blog-builder build`).
COPY . .

EXPOSE 5173 5174 4000

ENV HOST=0.0.0.0 \
    VITE_HOST=0.0.0.0

CMD ["node", "cli/index.mjs", "dev"]
