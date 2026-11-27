FROM --platform=$BUILDPLATFORM node:22.23.3-alpine AS build

WORKDIR /app
COPY web/package.json web/pnpm-lock.yaml ./
RUN npm install --global pnpm@12.16.1 && pnpm install --frozen-lockfile

COPY web/index.html web/vite.config.js ./
COPY web/content/ ./content/
COPY web/public/ ./public/
COPY web/src/ ./src/
RUN pnpm build

FROM nginx/nginx-unprivileged:1.30.6-alpine

COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist/ /srv/closure-desk/
EXPOSE 8080
