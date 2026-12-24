FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8
ENV NEXT_TELEMETRY_DISABLED=1 HOME=/tmp NODE_ENV=production
WORKDIR /kit
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-fund --no-audit --registry=https://registry.npmjs.org --cache=/kit/cache && chmod -R a+rX /kit/cache
RUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-liberation ffmpeg && rm -rf /var/lib/apt/lists/*
COPY job.mjs browser.mjs assets.mjs research.mjs audit.mjs ./
USER node
WORKDIR /job
ENTRYPOINT ["node", "/kit/job.mjs"]
