FROM node:24-bookworm-slim AS node_base

FROM python:3.12-slim-bookworm
COPY --from=node_base /usr/local/bin/node /usr/local/bin/node
COPY --from=node_base /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s /usr/local/lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx

WORKDIR /app
COPY package.json package-lock.json ./
# The web container never launches the Electron desktop executable.
RUN --mount=type=cache,target=/root/.npm ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci

COPY pipeline/requirements.txt ./pipeline/requirements.txt
RUN pip install --no-cache-dir -r pipeline/requirements.txt

COPY . .
RUN npm run build && npm prune --omit=dev \
    && groupadd --gid 10001 finagent \
    && useradd --uid 10001 --gid finagent --create-home --shell /usr/sbin/nologin finagent \
    && mkdir -p /tmp/decisionforge-data \
    && chown -R finagent:finagent /app /tmp/decisionforge-data

ENV PORT=3001 \
    NODE_ENV=production \
    AUTH_MODE=open \
    DECISIONFORGE_SERVE_WEB=true \
    DECISIONFORGE_BIND_HOST=0.0.0.0 \
    DECISIONFORGE_DATA_DIR=/tmp/decisionforge-data \
    DECISIONFORGE_PYTHON=python3

USER finagent
EXPOSE 3001
CMD ["node", "server.js"]
