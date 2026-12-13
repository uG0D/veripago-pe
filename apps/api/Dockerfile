# Multi-stage Dockerfile para apps/api (Render / Railway / Fly.io)
FROM node:22-alpine AS base
WORKDIR /app

# Dependencias nativas requeridas por sharp en Alpine Linux
RUN apk add --no-cache vips-dev

COPY package.json package-lock.json* ./
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/

RUN npm ci --omit=optional || npm install

COPY tsconfig.base.json ./
COPY packages/core packages/core
COPY packages/db packages/db
COPY apps/api apps/api

ENV NODE_ENV=production
ENV API_HOST=0.0.0.0
ENV PORT=4000

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT}/api/v1/health || exit 1

CMD ["npm", "run", "start", "--workspace=@conciliador/api"]
