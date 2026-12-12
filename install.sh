#!/usr/bin/env bash
set -euo pipefail

PLUGIN_NAME="antigravity-project-sidebar"
REPO="xiguaooo/antigravity-project-sidebar"
TARGET_DIR="${HOME}/.gemini/config/plugins/${PLUGIN_NAME}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "Installing ${PLUGIN_NAME} -> ${TARGET_DIR}"

if [ -f "${SCRIPT_DIR}/plugin.json" ] && [ -d "${SCRIPT_DIR}/client" ] && [ -d "${SCRIPT_DIR}/sidecars" ]; then
  mkdir -p "${TARGET_DIR}"
  for item in plugin.json package.json README.md LICENSE assets client sidecars; do
    if [ -e "${SCRIPT_DIR}/${item}" ]; then
      rm -rf "${TARGET_DIR:?}/${item}"
      cp -R "${SCRIPT_DIR}/${item}" "${TARGET_DIR}/${item}"
    fi
  done
else
  TMP_DIR="$(mktemp -d)"
  trap 'rm -rf "${TMP_DIR}"' EXIT
  ZIP_PATH="${TMP_DIR}/plugin.zip"
  URL="https://github.com/${REPO}/releases/latest/download/${PLUGIN_NAME}-v1.0.0.zip"
  if command -v gh >/dev/null 2>&1; then
    gh release download -R "${REPO}" -p "*.zip" -D "${TMP_DIR}" >/dev/null 2>&1 || true
    FOUND_ZIP="$(find "${TMP_DIR}" -maxdepth 1 -name '*.zip' | head -n 1 || true)"
    if [ -n "${FOUND_ZIP}" ]; then
      ZIP_PATH="${FOUND_ZIP}"
    fi
  fi
  if [ ! -f "${ZIP_PATH}" ]; then
    curl -fsSL "${URL}" -o "${ZIP_PATH}"
  fi
  unzip -qo "${ZIP_PATH}" -d "${TMP_DIR}/unzipped"
  SRC_DIR="$(find "${TMP_DIR}/unzipped" -maxdepth 2 -name 'plugin.json' -exec dirname {} \; | head -n 1)"
  if [ -z "${SRC_DIR}" ]; then
    echo "Error: plugin.json not found in downloaded archive." >&2
    exit 1
  fi
  mkdir -p "${TARGET_DIR}"
  cp -R "${SRC_DIR}/." "${TARGET_DIR}/"
fi

echo ""
echo "✅ ${PLUGIN_NAME} installed successfully!"
echo "   Path: ${TARGET_DIR}"
echo "   Please enable 'Project Sidebar' in Antigravity Plugins and restart Antigravity."
