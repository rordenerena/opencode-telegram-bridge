#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

NODE_BIN=""

if command -v node >/dev/null 2>&1; then
  NODE_BIN="$(command -v node)"
elif [ -s "${HOME}/.nvm/nvm.sh" ]; then
  # shellcheck disable=SC1090
  . "${HOME}/.nvm/nvm.sh"
  if command -v node >/dev/null 2>&1; then
    NODE_BIN="$(command -v node)"
  fi
fi

if [ -z "${NODE_BIN}" ]; then
  printf 'telegram-bridge: could not find node in PATH or via ~/.nvm/nvm.sh\n' >&2
  exit 127
fi

exec "${NODE_BIN}" "${ROOT_DIR}/src/cli.mjs" daemon "$@"
