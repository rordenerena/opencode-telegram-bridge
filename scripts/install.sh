#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG_DIR="${HOME}/.config/telegram-bridge"
CONFIG_PATH="${CONFIG_DIR}/config.json"
PLUGIN_DIR="${HOME}/.config/opencode/plugins"
PLUGIN_LINK="${PLUGIN_DIR}/telegram-bridge.js"
BIN_DIR="${HOME}/.local/bin"
BIN_LINK="${BIN_DIR}/telegram-bridge"
SYSTEMD_DIR="${HOME}/.config/systemd/user"
SERVICE_PATH="${SYSTEMD_DIR}/telegram-bridge.service"

reload_systemd_user() {
  if ! command -v systemctl >/dev/null 2>&1; then
    return
  fi

  if systemctl --user daemon-reload >/dev/null 2>&1; then
    printf 'Reloaded systemd user units\n'
    return
  fi

  printf 'systemd --user is not available in this shell; if you use it, run: systemctl --user daemon-reload\n'
}

mkdir -p "${CONFIG_DIR}" "${PLUGIN_DIR}" "${BIN_DIR}" "${SYSTEMD_DIR}"

if [ ! -f "${CONFIG_PATH}" ]; then
  cp "${ROOT_DIR}/config/config.example.json" "${CONFIG_PATH}"
  printf 'Created %s\n' "${CONFIG_PATH}"
else
  printf 'Keeping existing %s\n' "${CONFIG_PATH}"
fi

ln -sfn "${ROOT_DIR}/plugin/telegram-bridge.js" "${PLUGIN_LINK}"
ln -sfn "${ROOT_DIR}/src/cli.mjs" "${BIN_LINK}"

chmod +x \
  "${ROOT_DIR}/src/cli.mjs" \
  "${ROOT_DIR}/scripts/install.sh" \
  "${ROOT_DIR}/scripts/uninstall.sh" \
  "${ROOT_DIR}/scripts/run-daemon.sh"

rm -f "${SERVICE_PATH}"
sed "s|__ROOT_DIR__|${ROOT_DIR}|g" \
  "${ROOT_DIR}/systemd/telegram-bridge.service.template" > "${SERVICE_PATH}"

reload_systemd_user

cat <<EOF
Installed telegram-bridge assets:
- Config: ${CONFIG_PATH}
- OpenCode plugin: ${PLUGIN_LINK}
- CLI: ${BIN_LINK}
- systemd user service: ${SERVICE_PATH}

Next steps:
1. Edit ${CONFIG_PATH}
2. Run: telegram-bridge doctor
3. Start daemon manually: telegram-bridge daemon
   or with systemd:
   systemctl --user daemon-reload
   systemctl --user enable --now telegram-bridge
EOF
