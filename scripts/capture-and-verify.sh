#!/usr/bin/env bash
# End-to-end staging/CI automation: record -> build -> live verify -> contract & Python SDK check.
# Auth credentials are read solely from <SLUG>_TOKEN / <SLUG>_COOKIE / <SLUG>_HEADERS env vars.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CLI="${ROOT_DIR}/bin/api-anything.js"

TARGET_URL=""
HAR_FILE=""
OUT_DIR=""
SLUG=""
HOSTS=""
EXCLUDE=""
BASE_URL=""
WAIT_MS="4000"
HEADLESS="--headless"
KEEP_HAR=0

usage() {
  cat <<'EOF'
Usage:
  ./scripts/capture-and-verify.sh <url> [options]
  ./scripts/capture-and-verify.sh --har <file.har> [options]

Options:
  --har <file.har>     Build & verify from an existing HAR file (skips browser record)
  -o, --out <dir>      Output bundle directory (default: ./<slug>-api)
  -n, --name <slug>    Override package slug & env-var prefix (e.g. shop -> SHOP_TOKEN)
  --host <hosts>       Comma-separated host allowlist
  --exclude <hosts>    Comma-separated host blocklist
  --base-url <url>     Override upstream origin during live verification
  --wait <ms>          Headless capture duration in ms (default: 4000)
  --headed             Open visible browser window instead of --headless
  --keep-har           Retain recorded HAR archive after build (default: auto-delete)
  -h, --help           Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --har) HAR_FILE="$2"; shift 2 ;;
    -o|--out) OUT_DIR="$2"; shift 2 ;;
    -n|--name) SLUG="$2"; shift 2 ;;
    --host) HOSTS="$2"; shift 2 ;;
    --exclude) EXCLUDE="$2"; shift 2 ;;
    --base-url) BASE_URL="$2"; shift 2 ;;
    --wait) WAIT_MS="$2"; shift 2 ;;
    --headed) HEADLESS=""; shift ;;
    --keep-har) KEEP_HAR=1; shift ;;
    -h|--help) usage; exit 0 ;;
    http://*|https://*) TARGET_URL="$1"; shift ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ -z "$TARGET_URL" && -z "$HAR_FILE" ]]; then
  echo "Error: provide either a <url> or --har <file.har>" >&2
  usage >&2
  exit 2
fi

TEMP_HAR=""
cleanup() {
  if [[ -n "$TEMP_HAR" && -f "$TEMP_HAR" && "$KEEP_HAR" -eq 0 ]]; then
    rm -f "$TEMP_HAR"
  fi
}
trap cleanup EXIT

if [[ -z "$HAR_FILE" ]]; then
  TEMP_HAR="$(mktemp "${TMPDIR:-/tmp}/api-anything-XXXXXX.har")"
  HAR_FILE="$TEMP_HAR"
  REC_ARGS=(record "$TARGET_URL" -o "$HAR_FILE" --no-profile)
  [[ -n "$HEADLESS" ]] && REC_ARGS+=("$HEADLESS" --wait "$WAIT_MS")
  echo "==> [1/4] Recording browser traffic from ${TARGET_URL}"
  node "$CLI" "${REC_ARGS[@]}"
fi

if [[ -z "$OUT_DIR" ]]; then
  if [[ -n "$SLUG" ]]; then
    OUT_DIR="./${SLUG}-api"
  elif [[ -n "$TARGET_URL" ]]; then
    HOST_SLUG="$(printf '%s' "$TARGET_URL" | sed -E 's#^https?://([^/:]+).*#\1#' | sed -E 's#^(www|api|app|m)\.##' | cut -d. -f1 | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/-/g')"
    OUT_DIR="./${HOST_SLUG:-site}-api"
  else
    STEM_SLUG="$(basename "$HAR_FILE" .har | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/-/g')"
    OUT_DIR="./${STEM_SLUG:-site}-api"
  fi
fi

BUILD_ARGS=(build "$HAR_FILE" -o "$OUT_DIR")
[[ -n "$SLUG" ]] && BUILD_ARGS+=(--name "$SLUG")
[[ -n "$HOSTS" ]] && BUILD_ARGS+=(--host "$HOSTS")
[[ -n "$EXCLUDE" ]] && BUILD_ARGS+=(--exclude "$EXCLUDE")

echo "==> [2/4] Compiling TypeScript SDK, Python client.py, MCP server & OpenAPI 3.1"
node "$CLI" "${BUILD_ARGS[@]}"

VERIFY_ARGS=(verify "$OUT_DIR")
[[ -n "$BASE_URL" ]] && VERIFY_ARGS+=(--base-url "$BASE_URL")

echo "==> [3/4] Replaying read-only endpoints live against inferred JSON Schemas"
node "$CLI" "${VERIFY_ARGS[@]}"

echo "==> [4/4] Running generated contract test suite & Python SDK validation"
node --test "${OUT_DIR}/verify-contract.mjs"
if command -v python3 >/dev/null 2>&1; then
  python3 "${ROOT_DIR}/python/har_inspect.py" validate "$OUT_DIR"
elif command -v python >/dev/null 2>&1; then
  python "${ROOT_DIR}/python/har_inspect.py" validate "$OUT_DIR"
fi
