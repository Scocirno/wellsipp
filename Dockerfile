# syntax=docker/dockerfile:1

ARG BASE_IMAGE=debian:bookworm-slim

FROM node:22-bookworm AS webbuild
WORKDIR /app/client
COPY client/package.json ./
RUN npm install
COPY client/ ./
RUN npm run build

FROM node:22-bookworm AS serverdeps
WORKDIR /app/server
COPY server/package.json ./
RUN npm install --omit=dev
COPY server/src ./src

FROM ${BASE_IMAGE}
USER root
WORKDIR /app

RUN mkdir -p /data/scenarios /app/server /app/public

WORKDIR /app/server
COPY --from=node:22-bookworm /usr/local /usr/local
COPY --from=serverdeps /app/server/node_modules ./node_modules
COPY --from=serverdeps /app/server/src ./src

COPY --from=webbuild /app/client/dist /app/public

ENV NODE_ENV=production
ENV PORT=17080
ENV DATA_DIR=/data/scenarios
ENV PUBLIC_DIR=/app/public
ENV SIPP_BIN=sipp

EXPOSE 17080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:17080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/index.js"]