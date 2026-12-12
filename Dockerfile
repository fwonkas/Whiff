# The Whiff service: the dashboard, the API and the sync endpoints, in one container.
# Build:  docker build -t whiff-service .
# Run:    see compose.yaml (a data volume at /data, port 49300).

# --- build the web app -------------------------------------------------------------
FROM node:22-slim AS build
WORKDIR /app
# The desktop app (Electron) isn't part of the service, so its workspace and its download stay out.
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm_config_update_notifier=false
COPY package.json package-lock.json tsconfig.json ./
COPY packages ./packages
COPY apps/collector ./apps/collector
COPY apps/server ./apps/server
COPY apps/web ./apps/web
# The web build reads the app's version from here; nothing else of the desktop app is needed.
COPY apps/desktop/package.json ./apps/desktop/package.json
COPY tools ./tools
# The lockfile lists the desktop workspace too; installing only what the service needs keeps the image small.
RUN npm ci --workspace @rl/server --workspace @rl/web --include-workspace-root
RUN npm run build

# --- run ---------------------------------------------------------------------------
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=49300 \
    WHIFF_DATA_DIR=/data \
    WHIFF_WEB_ROOT=/app/apps/web/dist \
    WHIFF_TRUST_PROXY=0
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json /app/tsconfig.json ./
COPY --from=build /app/packages ./packages
COPY --from=build /app/apps/collector ./apps/collector
COPY --from=build /app/apps/server ./apps/server
COPY --from=build /app/apps/web/dist ./apps/web/dist
# Nothing in the image is written to except the data folder.
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 49300
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||49300)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["npm", "run", "server"]
