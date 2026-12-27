FROM docker.io/oven/bun:1.4.2-alpine AS api
WORKDIR /app
COPY api ./
# A storage mounted here takes this owner.
RUN mkdir -p /data/files && chown bun:bun /data/files
USER bun
CMD ["bun", "main.ts"]

FROM docker.io/nginxinc/nginx-unprivileged:stable-alpine AS web
COPY web /usr/share/nginx/html
