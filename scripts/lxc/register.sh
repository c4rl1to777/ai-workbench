#!/usr/bin/env bash
set -euo pipefail
in=$(cat); image=$(jq -r '.config.imageId' <<<"$in"); name=$(jq -r '.config.name' <<<"$in")

# Normalize image id: accept "debian/12" or "debian-12" and map to the
# LXC remote:image form ("images:debian/12"). LXC's `lxc launch` needs a
# remote prefix for remote images; a bare "debian-12" fails with
# "Failed to find image ... on remote local".
case "$image" in
  *:*) ;;                                   # already has remote prefix
  */*) image="images:$image" ;;             # "debian/12" -> "images:debian/12"
  *-*) image="images:$(sed 's/-/\//' <<<"$image")" ;;  # "debian-12" -> "images:debian/12"
  *)   image="images:$image" ;;
esac

# If a container with this name already exists, remove it first so a retry
# after a failed attempt doesn't fail with "Instance already exists".
if lxc info "$name" >/dev/null 2>&1; then
  lxc delete --force "$name" >&2 || true
fi

lxc launch "$image" "$name" >&2

# Wait for RUNNING; fail loudly if it never comes up.
running=0
for _ in $(seq 1 60); do
  if lxc info "$name" 2>/dev/null | grep -q 'Status: RUNNING'; then
    running=1; break
  fi
  sleep 1
done
if [ "$running" -ne 1 ]; then
  echo "container $name did not reach RUNNING within 60s" >&2
  exit 1
fi

# ── Install aiwb-host inside the container and capture its JSON ──
# Fallback: AIWB_HOST_INSTALL=0 or installer missing → use config.wssEndpoint
# (mock-wss) as before. Tests hit this path.
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
INSTALLER="$SCRIPT_DIR/../install-aiwb-host.sh"
INSTALL_JSON=""
if [ "${AIWB_HOST_INSTALL:-1}" != "0" ] && [ -f "$INSTALLER" ]; then
  echo "pushing installer to $name:/root/install-aiwb-host.sh" >&2
  if lxc file push "$INSTALLER" "$name/root/install-aiwb-host.sh" >&2; then
    INSTALL_JSON=$(lxc exec "$name" -- bash -c \
      'AIWB_HOST_PORT=7777 bash /root/install-aiwb-host.sh' 2>&1 | tail -1 || true)
  else
    echo "installer push failed — falling back to mock-wss" >&2
  fi
fi

if [ -n "$INSTALL_JSON" ] && jq -e '.baseUrl' >/dev/null 2>&1 <<<"$INSTALL_JSON"; then
  hostId=$(jq -r '.hostId' <<<"$INSTALL_JSON")
  ip=$(jq -r '.ip' <<<"$INSTALL_JSON")
  port=$(jq -r '.port' <<<"$INSTALL_JSON")
  token=$(jq -r '.token' <<<"$INSTALL_JSON")
  baseUrl=$(jq -r '.baseUrl' <<<"$INSTALL_JSON")
  jq -n --arg n "$name" --arg t "$token" --arg h "$hostId" \
        --arg ip "$ip" --argjson port "$port" --arg wss "$baseUrl" \
    '{ endpoint:{wss:$wss},
       hostInfo:{hostId:$h,ip:$ip,displayName:$n,capabilities:["exec","fs"]},
       token:$t, status:"ready" }'
else
  echo "installer produced no usable JSON — falling back to mock-wss" >&2
  jq -n --arg n "$name" --arg t "tok-$(openssl rand -hex 12)" \
    '{ endpoint:{wss:"ws://127.0.0.1:17778/ws"},
       hostInfo:{hostId:("lxc-"+$n),displayName:$n,capabilities:["exec","fs"]},
       token:$t, status:"ready" }'
fi
