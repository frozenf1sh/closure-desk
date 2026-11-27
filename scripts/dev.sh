#!/usr/bin/env bash
# Closure Desk 本地全栈一键启动脚本（PostgreSQL + Go 后端 + Vite 前端）
# 用法：./scripts/dev.sh
# 可选环境变量：
#   DATABASE_URL       指定已有 PostgreSQL（默认自动拉起本地 Docker 容器 closure-desk-pg）
#   DEV_BACKEND_PORT   Go 后端端口（默认 8081）
#   DEV_FRONTEND_PORT  Vite 前端端口（默认 4401）
#   SKIP_DOCKER_PG=1   跳过 Docker Postgres 检查，直接使用外部 DATABASE_URL
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

# 1. 加载仓库根目录 .env（不覆盖外部已显式传入的环境变量）
if [[ -f "$ROOT_DIR/.env" ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ -z "$line" || "$line" =~ ^[[:space:]]*# ]] && continue
    if [[ "$line" =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]]; then
      key="${BASH_REMATCH[1]}"
      val="${BASH_REMATCH[2]}"
      val="${val%\"}"
      val="${val#\"}"
      val="${val%\'}"
      val="${val#\'}"
      if [[ -z "${!key+x}" ]]; then
        export "$key=$val"
      fi
    fi
  done < "$ROOT_DIR/.env"
fi

if [[ -n "${DEV_BACKEND_PORT:-}" ]]; then
  BACKEND_PORT="$DEV_BACKEND_PORT"
  export LISTEN_ADDR="127.0.0.1:${BACKEND_PORT}"
elif [[ -n "${LISTEN_ADDR:-}" && "${LISTEN_ADDR}" =~ :([0-9]+)$ ]]; then
  BACKEND_PORT="${BASH_REMATCH[1]}"
  export LISTEN_ADDR
else
  BACKEND_PORT="8081"
  export LISTEN_ADDR="127.0.0.1:${BACKEND_PORT}"
fi
FRONTEND_PORT="${DEV_FRONTEND_PORT:-4401}"
PG_CONTAINER="${DEV_PG_CONTAINER:-closure-desk-pg}"
PG_PORT="${DEV_PG_PORT:-5432}"
PG_PASSWORD="${POSTGRES_PASSWORD:-desk-dev-password}"

# 2. 若未指定外部 DATABASE_URL，则自动启动/复用本地 Docker PostgreSQL 容器
if [[ -z "${DATABASE_URL:-}" ]]; then
  export DATABASE_URL="postgres://desk:${PG_PASSWORD}@127.0.0.1:${PG_PORT}/closure_desk?sslmode=disable"
  if [[ "${SKIP_DOCKER_PG:-0}" != "1" ]]; then
    if ! command -v docker >/dev/null 2>&1; then
      echo "❌ 未检测到 DATABASE_URL，且本机未安装 docker。请先设置 DATABASE_URL 或启动 PostgreSQL。" >&2
      exit 1
    fi
    if ! docker info >/dev/null 2>&1; then
      echo "❌ Docker 守护进程未启动，请先打开 Docker Desktop / OrbStack，或显式传入 DATABASE_URL。" >&2
      exit 1
    fi
    if docker ps -a --format '{{.Names}}' | grep -qx "$PG_CONTAINER"; then
      if ! docker ps --format '{{.Names}}' | grep -qx "$PG_CONTAINER"; then
        echo "▶ 启动已有本地 PostgreSQL 容器：$PG_CONTAINER"
        docker start "$PG_CONTAINER" >/dev/null
      fi
    else
      echo "▶ 创建本地 PostgreSQL 开发容器：$PG_CONTAINER (127.0.0.1:${PG_PORT})"
      docker run -d \
        --name "$PG_CONTAINER" \
        -e POSTGRES_DB=closure_desk \
        -e POSTGRES_USER=desk \
        -e "POSTGRES_PASSWORD=${PG_PASSWORD}" \
        -p "127.0.0.1:${PG_PORT}:5432" \
        -v closure_desk_dev_pgdata:/var/lib/postgresql \
        postgres:18-alpine >/dev/null
    fi
    echo "⏳ 等待 PostgreSQL 就绪..."
    for _ in $(seq 1 30); do
      if docker exec "$PG_CONTAINER" pg_isready -U desk -d closure_desk >/dev/null 2>&1; then
        break
      fi
      sleep 0.5
    done
    if ! docker exec "$PG_CONTAINER" pg_isready -U desk -d closure_desk >/dev/null 2>&1; then
      echo "❌ PostgreSQL 启动超时，请检查容器日志：docker logs $PG_CONTAINER" >&2
      exit 1
    fi
  fi
fi

# 3. 本地开发默认配置（密钥持久化在 .dev/secret.key，重启不丢管理员会话）
mkdir -p "$ROOT_DIR/.dev"
if [[ -z "${DESK_SECRET_KEY:-}" ]]; then
  if [[ ! -f "$ROOT_DIR/.dev/secret.key" ]]; then
    openssl rand -hex 32 > "$ROOT_DIR/.dev/secret.key"
    chmod 600 "$ROOT_DIR/.dev/secret.key"
  fi
  export DESK_SECRET_KEY="$(cat "$ROOT_DIR/.dev/secret.key")"
fi

export SITE_URL="${SITE_URL:-http://127.0.0.1:${FRONTEND_PORT}/}"
export DESK_API_TARGET="http://127.0.0.1:${BACKEND_PORT}"

# 未配置 OIDC 时默认启用仅限本机回环的 DEV_ADMIN_AUTH，方便直接体验 /admin/
if [[ -z "${OIDC_ISSUER:-}" && -z "${DEV_ADMIN_AUTH:-}" ]]; then
  export DEV_ADMIN_AUTH=1
fi

run_go() {
  if command -v mise >/dev/null 2>&1; then
    mise exec -- go "$@"
  else
    go "$@"
  fi
}

run_pnpm() {
  if command -v mise >/dev/null 2>&1; then
    mise exec -- pnpm "$@"
  else
    pnpm "$@"
  fi
}

# 4. 构建并执行数据库迁移
DESK_BIN="$ROOT_DIR/.dev/desk"
echo "▶ 构建 Go 后端..."
run_go -C server build -o "$DESK_BIN" ./cmd/desk

echo "▶ 执行 PostgreSQL 迁移..."
"$DESK_BIN" migrate

# 5. 并发启动 Go 后端与 Vite 前端，Ctrl+C 统一优雅清理
BACKEND_PID=""
FRONTEND_PID=""

kill_tree() {
  local pid="$1"
  [[ -z "$pid" ]] && return 0
  local child
  for child in $(pgrep -P "$pid" 2>/dev/null || true); do
    kill_tree "$child"
  done
  kill -TERM "$pid" 2>/dev/null || true
}

cleanup() {
  echo ""
  echo "■ 正在停止本地开发服务..."
  kill_tree "$FRONTEND_PID"
  kill_tree "$BACKEND_PID"
  [[ -n "$FRONTEND_PID" ]] && wait "$FRONTEND_PID" 2>/dev/null || true
  [[ -n "$BACKEND_PID" ]] && wait "$BACKEND_PID" 2>/dev/null || true
}
trap cleanup INT TERM EXIT

echo "▶ 启动 Go 后端 (http://127.0.0.1:${BACKEND_PORT})..."
"$DESK_BIN" serve &
BACKEND_PID=$!

for _ in $(seq 1 60); do
  if ! kill -0 "$BACKEND_PID" 2>/dev/null; then
    echo "❌ Go 后端启动失败，请查看上方日志。" >&2
    exit 1
  fi
  if curl -fsS "http://127.0.0.1:${BACKEND_PORT}/readyz" >/dev/null 2>&1; then
    break
  fi
  sleep 0.4
done

if ! curl -fsS "http://127.0.0.1:${BACKEND_PORT}/readyz" >/dev/null 2>&1; then
  echo "❌ Go 后端 /readyz 检查超时。" >&2
  exit 1
fi

echo "▶ 启动 Vite 前端 (http://127.0.0.1:${FRONTEND_PORT})..."
run_pnpm -C web dev --host 127.0.0.1 --port "$FRONTEND_PORT" --strictPort &
FRONTEND_PID=$!

cat <<EOF

==========================================================
  Closure Desk 本地全栈开发环境已就绪
----------------------------------------------------------
  游客书桌：http://127.0.0.1:${FRONTEND_PORT}/
  罗德岛友链：http://127.0.0.1:${FRONTEND_PORT}/friends/
  管理后台：http://127.0.0.1:${FRONTEND_PORT}/admin/  (DEV_ADMIN_AUTH=${DEV_ADMIN_AUTH:-0})
  后端接口：http://127.0.0.1:${BACKEND_PORT}/
----------------------------------------------------------
  按 Ctrl+C 同时停止前后端（PostgreSQL 容器保持运行）
==========================================================

EOF

wait "$FRONTEND_PID" "$BACKEND_PID"
