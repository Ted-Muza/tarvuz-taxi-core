#!/usr/bin/env bash
# Записывает на сервер публичный ключ обслуживания так, что им можно выполнить только scripts/ops.sh.
#   scripts/add-ops-key.sh 'ssh-ed25519 AAAA... tarvuz-ops'
set -euo pipefail
key="${1:-}"
case "$key" in
  ssh-ed25519\ AAAA*) ;;
  *) echo "нужен открытый ключ целиком в одинарных кавычках: ssh-ed25519 AAAA... имя" >&2; exit 2 ;;
esac
case "$key" in *$'\n'*|*\"*|*\'*) echo "в ключе не должно быть переводов строк и кавычек" >&2; exit 2 ;; esac
app="$(cd "$(dirname "$0")/.." && pwd)"
file="${AUTH_FILE:-/root/.ssh/authorized_keys}"
mkdir -p "$(dirname "$file")"; chmod 700 "$(dirname "$file")" 2>/dev/null || true
line="restrict,command=\"$app/scripts/ops.sh\" $key"
if grep -qF "$key" "$file" 2>/dev/null; then echo "этот ключ уже записан"; exit 0; fi
printf '%s\n' "$line" >> "$file"
chmod 600 "$file"
echo "ключ записан: им разрешены только действия из scripts/ops.sh"
