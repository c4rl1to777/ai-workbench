#!/usr/bin/env bash
# install-aiwb-host.sh — one-shot non-interactive installer for aiwb-host
#
# Target: fresh Ubuntu 24.04 LXC (or compatible Debian/Ubuntu/Alpine/RHEL).
# All configuration via env vars — no prompts, no flags.
# Idempotent: safe to re-run; preserves state; does not rotate tokens.
#
# stdout: a single JSON line on success (the only stdout output).
# stderr: human-readable logs — safe to ignore or redirect.
#
# Usage:
#   AIWB_HOST_PORT=7777 bash install-aiwb-host.sh | tail -1 | jq .
#
# Env vars (all optional):
#   AIWB_HOST_DIR       state dir      (default /var/lib/aiwb-host)
#   AIWB_HOST_PORT      listen port    (default 7777)
#   AIWB_HOST_BIND      bind address   (default 0.0.0.0)
#   AIWB_HOST_NAME      host name      (default: current hostname)
#   AIWB_HOST_TOKEN     admin token    (optional; pre-seeded if given,
#                                       else host auto-bootstraps on first start)
#   AIWB_HOST_SCOPES    workbench token scopes
#                       (default: exec,fs:read,fs:write,fs:list,serve,workspace-create)
#   AIWB_HOST_REPO      git clone URL  (default https://github.com/c4rl1to777/aiwb-host.git)
#   AIWB_HOST_REPO_DIR  install path   (default /opt/aiwb-host)

set -euo pipefail

# ──────────────────────────────────────────────────────────────
# Configuration
# ──────────────────────────────────────────────────────────────
AIWB_HOST_DIR="${AIWB_HOST_DIR:-/var/lib/aiwb-host}"
AIWB_HOST_PORT="${AIWB_HOST_PORT:-7777}"
AIWB_HOST_BIND="${AIWB_HOST_BIND:-0.0.0.0}"
AIWB_HOST_NAME="${AIWB_HOST_NAME:-$(hostname)}"
AIWB_HOST_TOKEN="${AIWB_HOST_TOKEN:-}"
AIWB_HOST_SCOPES="${AIWB_HOST_SCOPES:-exec,fs:read,fs:write,fs:list,serve,workspace-create}"
AIWB_HOST_REPO="${AIWB_HOST_REPO:-https://github.com/c4rl1to777/aiwb-host.git}"
AIWB_HOST_REPO_DIR="${AIWB_HOST_REPO_DIR:-/opt/aiwb-host}"

# ──────────────────────────────────────────────────────────────
# Helpers
# ──────────────────────────────────────────────────────────────
log()  { printf '[aiwb-host-install] %s\n' "$*" >&2; }
die()  { log "ERROR: $*"; exit 1; }

# 0.0.0.0 isn't routable for health checks — use loopback instead
LOCAL_HOST="$AIWB_HOST_BIND"
if [ "$LOCAL_HOST" = "0.0.0.0" ]; then
  LOCAL_HOST="127.0.0.1"
fi
LOCAL_URL="http://$LOCAL_HOST:$AIWB_HOST_PORT"

health_check() {
  URL="$LOCAL_URL/v1/health" node -e '
    const http = require("http");
    const req = http.get(process.env.URL, (res) => {
      process.exit(res.statusCode === 200 ? 0 : 1);
    });
    req.on("error", () => process.exit(1));
    req.setTimeout(2000, () => { req.destroy(); process.exit(1); });
  ' 2>/dev/null
}

case "${1:-}" in
  -h|--help)
    sed -n '2,30p' "$0" | sed 's/^# \{0,1\}//' >&2
    exit 0
    ;;
esac

# ──────────────────────────────────────────────────────────────
# Entire install runs inside a brace group redirected to stderr.
# Only the final JSON line escapes to stdout.
# ──────────────────────────────────────────────────────────────
{

log "Starting aiwb-host install"
log "  dir=$AIWB_HOST_DIR  bind=$AIWB_HOST_BIND  port=$AIWB_HOST_PORT"

if [ "$(id -u)" -ne 0 ]; then
  log "WARNING: not running as root — apt/systemd/permissions may fail"
fi

# ── 1. Node.js >= 18 ──────────────────────────────────────────
need_node() {
  command -v node >/dev/null 2>&1 || return 1
  local major
  major=$(node -v | sed 's/^v//' | cut -d. -f1)
  [ "$major" -ge 18 ]
}

if ! need_node; then
  log "Node.js < 18 or missing — installing"
  . /etc/os-release 2>/dev/null || die "cannot detect OS (no /etc/os-release)"
  case "$ID" in
    ubuntu|debian)
      apt-get update -y >&2 || log "apt-get update failed, continuing"
      DEBIAN_FRONTEND=noninteractive apt-get install -y nodejs npm >&2
      ;;
    alpine)
      apk add --no-cache nodejs npm >&2
      ;;
    rhel|fedora|centos|rocky|almalinux)
      if command -v dnf >/dev/null 2>&1; then
        dnf install -y nodejs npm >&2
      else
        yum install -y nodejs npm >&2
      fi
      ;;
    *)
      die "unsupported OS: $ID"
      ;;
  esac
fi

need_node || die "Node.js >= 18 not available after install attempt"
log "Node $(node -v), npm $(npm -v)"

# ── 2. git ────────────────────────────────────────────────────
if ! command -v git >/dev/null 2>&1; then
  log "git missing — installing"
  . /etc/os-release 2>/dev/null || die "cannot detect OS for git install"
  case "$ID" in
    ubuntu|debian) DEBIAN_FRONTEND=noninteractive apt-get install -y git >&2 ;;
    alpine)        apk add --no-cache git >&2 ;;
    rhel|fedora|centos|rocky|almalinux)
      dnf install -y git >&2 || yum install -y git >&2 ;;
  esac
fi
command -v git >/dev/null 2>&1 || die "git unavailable"

# ── 3. Clone or update repo ───────────────────────────────────
if [ -d "$AIWB_HOST_REPO_DIR/.git" ]; then
  log "Updating existing repo at $AIWB_HOST_REPO_DIR"
  git -C "$AIWB_HOST_REPO_DIR" pull --ff-only >&2 \
    || log "git pull failed; using existing checkout"
else
  log "Cloning $AIWB_HOST_REPO -> $AIWB_HOST_REPO_DIR"
  mkdir -p "$(dirname "$AIWB_HOST_REPO_DIR")"
  git clone --depth=1 "$AIWB_HOST_REPO" "$AIWB_HOST_REPO_DIR" >&2
fi

# ── 4. Install production deps ────────────────────────────────
log "npm install --omit=dev"
cd "$AIWB_HOST_REPO_DIR"
npm install --omit=dev --no-audit --no-fund >&2

# npm link — best effort; CLI can also be invoked via node directly
if npm link >/dev/null 2>&1; then
  log "aiwb-host CLI linked to PATH"
else
  log "npm link failed (non-fatal) — use 'node $AIWB_HOST_REPO_DIR/bin/aiwb-host.js'"
fi

# ── 5. State dir + config ─────────────────────────────────────
log "Preparing state dir $AIWB_HOST_DIR"
mkdir -p "$AIWB_HOST_DIR"
chmod 700 "$AIWB_HOST_DIR"

if [ ! -f "$AIWB_HOST_DIR/config.json" ]; then
  log "Writing config.json (bind=$AIWB_HOST_BIND port=$AIWB_HOST_PORT)"
  cat > "$AIWB_HOST_DIR/config.json" <<EOF
{
  "bind": "$AIWB_HOST_BIND",
  "port": $AIWB_HOST_PORT
}
EOF
  chmod 600 "$AIWB_HOST_DIR/config.json"
else
  log "config.json exists — preserving"
fi

# AIWB_HOST_NAME only takes effect via host.json (auto-created on first start
# with hostname()). Warn if the user asked for a different name.
if [ -n "$AIWB_HOST_NAME" ] && [ "$AIWB_HOST_NAME" != "$(hostname)" ]; then
  log "NOTE: AIWB_HOST_NAME='$AIWB_HOST_NAME' differs from hostname; host uses hostname() by default."
  log "      To set a custom name, edit $AIWB_HOST_DIR/host.json after first start."
fi

# ── 6. tokens.json — pre-seed only when AIWB_HOST_TOKEN given ─
if [ -f "$AIWB_HOST_DIR/tokens.json" ]; then
  log "tokens.json exists — preserving (idempotent)"
  if [ -n "$AIWB_HOST_TOKEN" ]; then
    log "NOTE: AIWB_HOST_TOKEN supplied but tokens.json already exists; existing admin token preserved."
    log "      To force re-seed (breaks existing peer/workbench tokens): delete tokens.json and re-run."
  fi
elif [ -n "$AIWB_HOST_TOKEN" ]; then
  log "Pre-seeding tokens.json with AIWB_HOST_TOKEN as admin"
  AIWB_HOST_DIR="$AIWB_HOST_DIR" \
  AIWB_HOST_TOKEN="$AIWB_HOST_TOKEN" \
  AIWB_HOST_REPO_DIR="$AIWB_HOST_REPO_DIR" \
  node -e '
    import(process.env.AIWB_HOST_REPO_DIR + "/src/store.js").then(({Store, sha256hex}) => {
      const fs = require("fs");
      const path = require("path");
      const dir = process.env.AIWB_HOST_DIR;
      const token = process.env.AIWB_HOST_TOKEN;
      const tokensPath = path.join(dir, "tokens.json");
      const store = new Store(dir);
      store.createToken({ name: "admin", scopes: ["admin"] });
      const raw = JSON.parse(fs.readFileSync(tokensPath, "utf8"));
      const list = raw.tokens || raw;
      const rec = list.find(t => t.name === "admin");
      if (!rec) throw new Error("admin record not found after createToken()");
      rec.hash = sha256hex(token);
      fs.writeFileSync(tokensPath, JSON.stringify(raw, null, 2), { mode: 0o600 });
      console.error("seeded tokens.json");
    }).catch(e => { console.error("seed failed:", e.message); process.exit(1); });
  ' >&2
  [ -f "$AIWB_HOST_DIR/tokens.json" ] || die "tokens.json seeding failed"
else
  log "No AIWB_HOST_TOKEN — host will bootstrap its own admin token on first start"
fi

# ── 7. systemd unit if available ──────────────────────────────
SYSTEMD_OK=no
if [ -d /run/systemd/system ] && command -v systemctl >/dev/null 2>&1; then
  SYSTEMD_OK=yes
fi

if [ "$SYSTEMD_OK" = "yes" ] && [ "$(id -u)" -eq 0 ]; then
  NODE_BIN=$(command -v node)
  log "Writing systemd unit /etc/systemd/system/aiwb-host.service"
  cat > /etc/systemd/system/aiwb-host.service <<EOF
[Unit]
Description=AI Workbench Host
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
Environment="AIWB_HOST_DIR=$AIWB_HOST_DIR"
ExecStart=$NODE_BIN $AIWB_HOST_REPO_DIR/src/index.js
Restart=on-failure
RestartSec=5
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload >&2
  systemctl enable aiwb-host >&2
else
  log "systemd not available — will run as background process with pidfile"
fi

# ── 8. Start daemon (only if not already healthy) ─────────────
if health_check; then
  log "Daemon already healthy — not restarting"
else
  log "Starting daemon"
  if [ "$SYSTEMD_OK" = "yes" ] && [ "$(id -u)" -eq 0 ] \
     && [ -f /etc/systemd/system/aiwb-host.service ]; then
    systemctl start aiwb-host >&2
  else
    AIWB_HOST_DIR="$AIWB_HOST_DIR" \
      nohup node "$AIWB_HOST_REPO_DIR/src/index.js" \
        >> "$AIWB_HOST_DIR/daemon.log" 2>&1 &
    echo $! > "$AIWB_HOST_DIR/aiwb-host.pid"
    log "Started PID $(cat "$AIWB_HOST_DIR/aiwb-host.pid") — log: $AIWB_HOST_DIR/daemon.log"
  fi
fi

# ── 9. Wait for health (up to 30s) ────────────────────────────
log "Waiting for $LOCAL_URL/v1/health ..."
DEADLINE=$(( $(date +%s) + 30 ))
OK=no
while [ "$(date +%s)" -lt "$DEADLINE" ]; do
  if health_check; then OK=yes; break; fi
  sleep 1
done

if [ "$OK" != "yes" ]; then
  log "Health check timed out after 30s"
  [ -f "$AIWB_HOST_DIR/daemon.log" ] && tail -30 "$AIWB_HOST_DIR/daemon.log" >&2
  die "daemon did not become healthy"
fi
log "Health OK"

# ── 10. Workbench token (mint once, persist for idempotency) ──
WORKBENCH_TOKEN_FILE="$AIWB_HOST_DIR/.workbench-token"
if [ -f "$WORKBENCH_TOKEN_FILE" ]; then
  WORKBENCH_TOKEN=$(cat "$WORKBENCH_TOKEN_FILE")
  log "Reusing persisted workbench token (not rotated)"
else
  log "Minting workbench token (scopes: $AIWB_HOST_SCOPES)"
  OUTPUT=$(AIWB_HOST_DIR="$AIWB_HOST_DIR" \
    node "$AIWB_HOST_REPO_DIR/bin/aiwb-host.js" \
    token create --scopes "$AIWB_HOST_SCOPES" --name workbench --json 2>&1) || true
  WORKBENCH_TOKEN=$(printf '%s\n' "$OUTPUT" \
    | grep -oE 'aiwb_[A-Za-z0-9_-]+' | head -1 || true)
  if [ -z "$WORKBENCH_TOKEN" ]; then
    log "CLI output: $OUTPUT"
    die "failed to mint workbench token"
  fi
  printf '%s' "$WORKBENCH_TOKEN" > "$WORKBENCH_TOKEN_FILE"
  chmod 600 "$WORKBENCH_TOKEN_FILE"
  log "Workbench token saved to $WORKBENCH_TOKEN_FILE"
fi

# ── 11. Host identity ─────────────────────────────────────────
IDENTITY=$(URL="$LOCAL_URL/.well-known/workbench-host" node -e '
  const http = require("http");
  http.get(process.env.URL, r => {
    let d = "";
    r.on("data", c => d += c);
    r.on("end", () => {
      if (r.statusCode === 200) process.stdout.write(d);
      process.exit(r.statusCode === 200 ? 0 : 1);
    });
  }).on("error", () => process.exit(1));
' 2>/dev/null) || true

[ -n "$IDENTITY" ] || die "failed to fetch host identity"

HOST_ID=$(printf '%s' "$IDENTITY" | node -e '
  let d = "";
  process.stdin.on("data", c => d += c);
  process.stdin.on("end", () => {
    try { console.log(JSON.parse(d).id || ""); } catch { console.log(""); }
  });
')
[ -n "$HOST_ID" ] || die "could not extract hostId from identity"

# ── 11b. Default workspace ────────────────────────────────────
# Create a "default" workspace so workspace-scoped operations (exec.run,
# files.*, serve.*) don't 404 with "Workspace not found" on a fresh host.
# Idempotent: creating an existing workspace is a no-op.
log "Ensuring default workspace exists"
AIWB_HOST_DIR="$AIWB_HOST_DIR" \
  node "$AIWB_HOST_REPO_DIR/bin/aiwb-host.js" \
  workspace create default >&2 2>/dev/null || log "workspace create default failed (non-fatal)"

# ── 12. IP address ────────────────────────────────────────────
IP=""
if command -v hostname >/dev/null 2>&1; then
  IP=$(hostname -I 2>/dev/null \
    | tr ' ' '\n' \
    | grep -vE '^127\.|^fe80:|^::1$' \
    | head -1 || true)
fi
if [ -z "$IP" ] && command -v ip >/dev/null 2>&1; then
  IP=$(ip route get 1 2>/dev/null | awk '{print $NF; exit}' || true)
fi
if [ -z "$IP" ]; then
  IP="127.0.0.1"
  log "WARNING: no non-loopback IP detected; defaulting to 127.0.0.1"
fi

BASE_URL="ws://$IP:$AIWB_HOST_PORT/ws"

log ""
log "Install complete:"
log "  State dir       $AIWB_HOST_DIR"
log "  HTTP API        http://$AIWB_HOST_BIND:$AIWB_HOST_PORT"
log "  WebSocket       $BASE_URL"
log "  Console         http://$AIWB_HOST_BIND:$AIWB_HOST_PORT/admin"
log "  Workbench token $WORKBENCH_TOKEN_FILE"

} >&2

# ──────────────────────────────────────────────────────────────
# Final line: single JSON object on stdout
# ──────────────────────────────────────────────────────────────
printf '{"hostId":"%s","ip":"%s","port":%d,"token":"%s","baseUrl":"%s"}\n' \
  "$HOST_ID" "$IP" "$AIWB_HOST_PORT" "$WORKBENCH_TOKEN" "$BASE_URL"
