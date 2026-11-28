#!/usr/bin/env bash
# Sobe o laboratório no seu computador e expõe com HTTPS gratuito (Cloudflare Quick Tunnel).
# Requisitos: Docker (Docker Desktop no macOS) e cloudflared  (https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)
set -euo pipefail
cd "$(dirname "$0")/.."

if [ ! -f .env ]; then
  rnd() { openssl rand -base64 "$1" | tr -d '\n'; }
  ADMIN_PASS="$(openssl rand -hex 8)"
  cat > .env <<ENV
POSTGRES_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$(rnd 48)
FILES_MASTER_KEY=$(rnd 32)
BOOTSTRAP_ADMIN_EMAIL=admin@lab.local
BOOTSTRAP_ADMIN_PASSWORD=${ADMIN_PASS}
TURN_SECRET=$(openssl rand -hex 24)
TURN_URLS=
TRUST_PROXY=1
ENV
  chmod 600 .env
  echo "Criado .env com segredos aleatórios (guarde-o; não envie a ninguém)."
fi

docker compose up -d --build
echo -n "Aguardando a API"; for i in $(seq 1 60); do curl -fs http://localhost:8080/health >/dev/null && break; echo -n .; sleep 2; done; echo
curl -fs http://localhost:8080/health >/dev/null || { echo "API não respondeu — veja: docker compose logs api"; exit 1; }

echo
echo "Login do superadmin:  $(grep ^BOOTSTRAP_ADMIN_EMAIL .env | cut -d= -f2)  /  $(grep ^BOOTSTRAP_ADMIN_PASSWORD .env | cut -d= -f2-)"
echo "Local: http://localhost:8080"
echo "Abrindo túnel HTTPS (a URL https://...trycloudflare.com aparece abaixo; Ctrl+C encerra o túnel)..."
command -v cloudflared >/dev/null || { echo "cloudflared não instalado. Instale e rode: cloudflared tunnel --url http://localhost:8080"; exit 0; }
exec cloudflared tunnel --url http://localhost:8080
