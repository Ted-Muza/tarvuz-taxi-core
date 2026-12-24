#!/usr/bin/env bash
# Записывает на сервер публичный ключ обслуживания так, что им можно выполнить только scripts/ops.sh.
#   scripts/add-ops-key.sh 'ssh-ed25519 AAAA... tarvuz-ops'
set -euo pipefail
key="${1:-}"
if [ "$key" = "-" ]; then key="$(head -n 1 | tr -d '\r\n')"; fi
# настоящий открытый ключ ed25519: 68 знаков после типа; пример с многоточием не проходит
if ! printf '%s' "$key" | grep -qE '^ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI[A-Za-z0-9+/]{43}( [^ ]+)?$'; then
  echo "нужен настоящий открытый ключ целиком, одной строкой в одинарных кавычках (его печатает команда type ...tarvuz_ops.pub)" >&2
  exit 2
fi
case "$key" in *$'\n'*|*\"*|*\'*) echo "в ключе не должно быть переводов строк и кавычек" >&2; exit 2 ;; esac
app="$(cd "$(dirname "$0")/.." && pwd)"
file="${AUTH_FILE:-/root/.ssh/authorized_keys}"
mkdir -p "$(dirname "$file")"; chmod 700 "$(dirname "$file")" 2>/dev/null || true
line="restrict,command=\"$app/scripts/ops.sh\" $key"
if grep -qF "$key" "$file" 2>/dev/null; then echo "этот ключ уже записан"; exit 0; fi
printf '%s\n' "$line" >> "$file"
chmod 600 "$file"
echo "ключ записан: им разрешены только действия из scripts/ops.sh"
