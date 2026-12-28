# Spellwire, server edition. Build: docker build -t ghcr.io/the-xss-rat/spellwire:<version> .
# The game and the server are bundled by build.mjs; the final image holds only dist/ and runs as a non-root user.
FROM node:26-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY build.mjs tsconfig.json ./
COPY src ./src
COPY site ./site
RUN node build.mjs --min

FROM node:26-bookworm-slim
ENV NODE_ENV=production PORT=8080 SW_DATA_DIR=/data SW_STATIC_DIR=/app/dist/client
WORKDIR /app
COPY --from=build /app/dist ./dist
RUN groupadd -g 10001 sw && useradd -u 10001 -g 10001 -M -s /usr/sbin/nologin sw && mkdir -p /data && chown 10001:10001 /data
USER 10001:10001
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server.cjs"]
