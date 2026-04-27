#!/usr/bin/env bash
set -euo pipefail

PLUGIN_LINK="${HOME}/.config/opencode/plugins/telegram-bridge.js"
BIN_LINK="${HOME}/.local/bin/telegram-bridge"
SERVICE_LINK="${HOME}/.config/systemd/user/telegram-bridge.service"

rm -f "${PLUGIN_LINK}" "${BIN_LINK}" "${SERVICE_LINK}"

cat <<EOF
Removed telegram-bridge symlinks:
- ${PLUGIN_LINK}
- ${BIN_LINK}
- ${SERVICE_LINK}

Your config and state were kept intact.
EOF
