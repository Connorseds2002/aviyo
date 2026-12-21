# vQFA Crew Centre: the website and the API in one image (SERVE=web or SERVE=api, see docker-compose.yml).
# The ACARS desktop app (acars/) is built on Windows, not here.
#   docker compose up -d          (see docker-compose.yml and the "Docker" section of README.md)
# The database is MySQL, in its own container (docker-compose.yml). npm installs the MySQL driver (mysql2).
FROM node:24-slim

# tini: passes Ctrl+C / `docker stop` to Node so the server stops straight away instead of being killed after 10 seconds.
# msmtp-mta: a small /usr/sbin/sendmail that hands login-code emails to your mail relay (set SMTP_HOST, see .env.example).
RUN apt-get update \
 && apt-get install -y --no-install-recommends tini msmtp-mta ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
# Dependencies first, so this layer is reused until package-lock.json changes.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY server.js ./
COPY core/ core/
COPY api/ api/
COPY web/ web/
# The website serves the ACARS app's square logo as /acars-logo.png; nothing else from acars/ is needed.
COPY acars/logo-tail.png acars/
# The one-time copy from an old SQLite file to MySQL (README, "Moving an existing SQLite site to MySQL").
COPY scripts/ scripts/
COPY docker/entrypoint.sh /usr/local/bin/vqfa-entrypoint.sh

# Everything that must survive a new image lives on the /data volume: the ACARS installer the GitHub build uploads, the
# database backups (SQL files), and the old SQLite file if you migrated. Owned by the image's unprivileged "node" user.
RUN mkdir -p /data/acars /data/backups && chown -R node:node /data && chmod +x /usr/local/bin/vqfa-entrypoint.sh
ENV NODE_ENV=production \
    PORT=3000 \
    ACARS_DIR=/data/acars \
    BACKUP_DIR=/data/backups
VOLUME /data
USER node
EXPOSE 3000

# A cheap public API call that touches no outside service.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/acars-version').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

ENTRYPOINT ["tini", "--", "vqfa-entrypoint.sh"]
CMD ["node", "server.js"]
