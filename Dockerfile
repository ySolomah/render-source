FROM node:22-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates ffmpeg python3 python3-venv \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/yt-dlp \
    && /opt/yt-dlp/bin/pip install --no-cache-dir 'yt-dlp[default]==2026.12.12'

WORKDIR /srv/converter
COPY --chown=node:node render-source/converter/ ./converter/
COPY --chown=node:node render-source/public/ ./public/
USER node

ENV PORT=10000 \
    LESSON_HOST=0.0.0.0 \
    LESSON_YT_DLP=/opt/yt-dlp/bin/yt-dlp \
    LESSON_JOB_DIR=/tmp/lesson-converter \
    LESSON_CONCURRENT_JOBS=1 \
    LESSON_MIN_FREE_GIB=3 \
    LESSON_INPUT_LIMIT=2G \
    LESSON_RETENTION_HOURS=2

EXPOSE 10000
CMD ["node", "converter/server.mjs"]
