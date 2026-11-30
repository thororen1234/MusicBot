FROM node:lts-slim

WORKDIR /app

ENV NODE_ENV=production \
    PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    FFMPEG_PATH=/usr/lib/jellyfin-ffmpeg/ffmpeg

RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates curl gnupg && \
    mkdir -p /etc/apt/keyrings && \
    curl -fsSL https://repo.jellyfin.org/jellyfin_team.gpg.key | gpg --dearmor -o /etc/apt/keyrings/jellyfin.gpg && \
    . /etc/os-release && \
    printf "Types: deb\nURIs: https://repo.jellyfin.org/debian\nSuites: %s\nComponents: main\nArchitectures: %s\nSigned-By: /etc/apt/keyrings/jellyfin.gpg\n" \
        "$VERSION_CODENAME" "$(dpkg --print-architecture)" > /etc/apt/sources.list.d/jellyfin.sources && \
    apt-get update && \
    apt-get install -y --no-install-recommends jellyfin-ffmpeg8 && \
    ln -sf /usr/lib/jellyfin-ffmpeg/ffmpeg /usr/local/bin/ffmpeg && \
    ln -sf /usr/lib/jellyfin-ffmpeg/ffprobe /usr/local/bin/ffprobe && \
    rm -rf /var/lib/apt/lists/*

RUN npm install -g corepack && corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY scripts ./scripts
COPY src ./src

# postinstall downloads yt-dlp into bin/. The marker stops the bot from running pnpm install on start.
RUN pnpm install --prod --frozen-lockfile && \
    node -e "const b = require('./src/setup/bootstrap'); require('fs').writeFileSync(b.markerFile('/app'), b.dependencyFingerprint('/app'))"

COPY index.js shard.js ./
COPY languages ./languages

RUN mkdir -p data bin && chown -R node:node data bin
VOLUME ["/app/data"]

USER node

CMD ["node", "index.js"]
