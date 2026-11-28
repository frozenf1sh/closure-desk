# 后端服务与同次构建前端页面壳多阶段镜像
# 在仓库根目录构建：
#   docker build -f deploy/Dockerfile.server --target server -t closure-desk-server .
#   docker build -f deploy/Dockerfile.server --target proxy  -t closure-desk-proxy .

FROM --platform=$BUILDPLATFORM node:22.23.3-alpine AS web-build

WORKDIR /src/web
COPY web/package.json web/pnpm-lock.yaml ./
RUN npm install --global pnpm@12.16.1 && pnpm install --frozen-lockfile

COPY web/index.html web/vite.config.js web/tsconfig.json ./
COPY web/admin/ ./admin/
COPY web/content/ ./content/
COPY web/public/ ./public/
COPY web/src/ ./src/
RUN pnpm build

FROM --platform=$BUILDPLATFORM golang:1.26.9-alpine AS go-build

WORKDIR /src/server
COPY server/go.mod server/go.sum ./
RUN go mod download

COPY server/ ./
ARG TARGETOS=linux
ARG TARGETARCH=amd64
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -trimpath -ldflags="-s -w" -o /out/desk ./cmd/desk

# Go 后端运行镜像：内含单二进制与本次构建的前端 index.html 页面壳
FROM alpine:3.21 AS server

RUN apk add --no-cache ca-certificates tzdata && \
    adduser -D -u 10001 desk

WORKDIR /srv/desk
COPY --from=go-build /out/desk /usr/local/bin/desk
COPY --from=web-build /src/web/dist/shell.html /srv/desk/shell/shell.html

ENV LISTEN_ADDR=0.0.0.0:8081 \
    DESK_SHELL_HTML=/srv/desk/shell/shell.html \
    TZ=Asia/Shanghai

USER desk
EXPOSE 8081 9090
ENTRYPOINT ["/usr/local/bin/desk"]
CMD ["serve"]

# 反向代理镜像：承载与页面壳同次构建的哈希静态产物，不暴露管理指标端口
FROM nginx/nginx-unprivileged:1.30.6-alpine AS proxy

COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=web-build /src/web/dist/assets/ /srv/closure-desk/assets/
COPY --from=web-build /src/web/dist/admin/ /srv/closure-desk/admin/
EXPOSE 8080
