#!/bin/sh
set -eu
if ! command -v node >/dev/null 2>&1; then
  echo 'Установите Node.js 18 или новее и повторите установку.' >&2
  exit 1
fi
exec node "$(dirname "$0")/relay-setup.cjs" "$@"
