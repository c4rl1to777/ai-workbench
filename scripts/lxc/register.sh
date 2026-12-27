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
# Wait for any in-flight create operation to settle before deleting —
# `lxc delete --force` against a container that is mid-create fails with
# "Instance is busy running a create operation" and leaves the container
# behind, which is how a retry ended up with two containers of the same name.
if lxc info "$name" >/dev/null 2>&1; then
  for _ in $(seq 1 15); do
    if lxc delete --force "$name" >&2 2>/dev/null; then
      break
    fi
    sleep 1
  done
  if lxc info "$name" >/dev/null 2>&1; then
    echo "could not remove pre-existing container $name" >&2
    exit 1
  fi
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
  # The installer reports the container's own IP (hostname -I inside the
  # container). That IP is only reachable from the LXC host's bridge
  # network — the workbench (browser) usually cannot route to it. Prefer
  # the LXC host's address for the container so the workbench can reach
  # the aiwb-host HTTP/WS endpoint. LXC's default NAT bridge (lxcbr0) does
  # not forward inbound ports, so we also publish the container's 7777 to
  # a host port and use that.
  # The container's own IP (reported by the installer via `hostname -I`) is
  # directly reachable on the LXC bridge network — the workbench and the
  # provisioner both route to it. No host-side proxy device is needed; the
  # old proxy-device publishing path was removed because it rewrote the
  # endpoint to a host port that the workbench could not reach.
  if [ -z "$ip" ]; then
    echo "installer reported no IP — cannot build endpoint" >&2
    exit 1
  fi
  baseUrl="ws://$ip:$port/ws"
  # Normalized capability names — the workbench's callService gate checks
  # for exec.run / files.* / serve.* / peers.*, not the short scope names.
  # The installer's default AIWB_HOST_SCOPES includes serve + workspace-create,
  # so advertise serve.* and peers.* alongside exec.run and files.*.
  # Ensure a default workspace exists so workspace-scoped operations
  # (exec.run, files.*, serve.*) don't 404 with "Workspace not found".
  # The installer creates the host but not any workspace; without this the
  # first exec.run/files.list against workspace "default" fails with 404.
  lxc exec "$name" -- bash -c \
    'AIWB_HOST_DIR=/var/lib/aiwb-host aiwb-host workspace create default' >&2 2>/dev/null || true
  # Advertise the FULL capability set the host actually implements, so the
  # workbench's callService gate accepts workspaces.create / workspaces.list /
  # files.delete / files.mkdir / serve.stop / serve.stopAll / peers.* — the
  # old list only had exec.run, files.read/write/list, serve.start, peers.list,
  # which is why workspaces.create was rejected by the capability gate even
  # though the host supports it.
  jq -n --arg n "$name" --arg t "$token" --arg h "$hostId" \
        --arg ip "$ip" --argjson port "$port" --arg wss "$baseUrl" \
        --arg http "http://$ip:$port" \
    '{ endpoint:{wss:$wss, baseUrl:$http},
       hostInfo:{hostId:$h,ip:$ip,displayName:$n,
                 capabilities:["exec.run","files.read","files.write","files.delete","files.mkdir","files.list","serve.start","serve.list","serve.stop","serve.stopAll","peers.list","peers.invite","peers.accept","peers.reject","peers.revoke","workspaces.list","workspaces.get","workspaces.create","workspaces.delete"]},
       token:$t, status:"ready" }'
else
  # Installer unavailable — do NOT silently register a dead mock endpoint as
  # "ready". Mark the record degraded with an explicit failureReason so the
  # workbench can surface it instead of treating 127.0.0.1:17778 as live.
  # Also do NOT advertise the mock as the endpoint: leave endpoint unset so
  # the workbench cannot accidentally route to 127.0.0.1:17778.
  echo "installer produced no usable JSON — registering DEGRADED (no endpoint)" >&2
  jq -n --arg n "$name" --arg t "tok-$(openssl rand -hex 12)" \
    '{ hostInfo:{hostId:("lxc-"+$n),displayName:$n,
                 capabilities:["exec.run","files.read","files.write","files.list","serve.start","peers.list"]},
       token:$t, status:"degraded",
       failureReason:"installer unavailable — no endpoint" }'
fi
