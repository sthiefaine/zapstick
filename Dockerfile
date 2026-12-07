# syntax=docker/dockerfile:1
ARG NODE_IMAGE=node:22-bookworm-slim
FROM ${NODE_IMAGE} AS dependencies
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM dependencies AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY . .
# These values are public and embedded into the browser bundle by Next.js.
ARG NEXT_PUBLIC_SITE_URL=http://localhost:3000
ARG NEXT_PUBLIC_SITE_INDEXABLE=false
ARG NEXT_PUBLIC_SITE_OPERATOR_NAME=Clairdev
ARG NEXT_PUBLIC_SITE_OPERATOR_COUNTRY=France
ARG NEXT_PUBLIC_PRIVACY_EMAIL=simonnou.thiefaine@gmail.com
ARG NEXT_PUBLIC_SITE_HOSTING=
ARG NEXT_PUBLIC_SITE_OPERATOR_ADDRESS=
ARG NEXT_PUBLIC_SITE_OPERATOR_LEGAL_STATUS=
ARG NEXT_PUBLIC_SITE_OPERATOR_REGISTRATION=
ARG NEXT_PUBLIC_SITE_PUBLICATION_DIRECTOR=
ENV NEXT_PUBLIC_SITE_URL=${NEXT_PUBLIC_SITE_URL} \
    NEXT_PUBLIC_SITE_INDEXABLE=${NEXT_PUBLIC_SITE_INDEXABLE} \
    NEXT_PUBLIC_SITE_OPERATOR_NAME=${NEXT_PUBLIC_SITE_OPERATOR_NAME} \
    NEXT_PUBLIC_SITE_OPERATOR_COUNTRY=${NEXT_PUBLIC_SITE_OPERATOR_COUNTRY} \
    NEXT_PUBLIC_PRIVACY_EMAIL=${NEXT_PUBLIC_PRIVACY_EMAIL} \
    NEXT_PUBLIC_SITE_HOSTING=${NEXT_PUBLIC_SITE_HOSTING} \
    NEXT_PUBLIC_SITE_OPERATOR_ADDRESS=${NEXT_PUBLIC_SITE_OPERATOR_ADDRESS} \
    NEXT_PUBLIC_SITE_OPERATOR_LEGAL_STATUS=${NEXT_PUBLIC_SITE_OPERATOR_LEGAL_STATUS} \
    NEXT_PUBLIC_SITE_OPERATOR_REGISTRATION=${NEXT_PUBLIC_SITE_OPERATOR_REGISTRATION} \
    NEXT_PUBLIC_SITE_PUBLICATION_DIRECTOR=${NEXT_PUBLIC_SITE_PUBLICATION_DIRECTOR}
RUN npm run build:coolify

FROM ${NODE_IMAGE} AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
RUN apt-get update \
    && apt-get install --yes --no-install-recommends python3-venv ca-certificates \
    && python3 -m venv /opt/zapstick-instagram \
    && /opt/zapstick-instagram/bin/pip install --no-cache-dir --only-binary=:all: 'yt-dlp[default,curl-cffi]==2026.11.23' 'curl-cffi==0.17.0' \
    && rm -rf /var/lib/apt/lists/*
RUN groupadd --system --gid 1001 zapstick && useradd --system --uid 1001 --gid zapstick --home-dir /app zapstick
RUN mkdir -p /app/data/sync && chown -R zapstick:zapstick /app/data && chmod 700 /app/data/sync
COPY --from=builder --chown=zapstick:zapstick /app/.next-coolify/standalone ./
USER zapstick
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "runtime-guard.mjs"]
