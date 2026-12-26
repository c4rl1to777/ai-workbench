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

jq -n --arg n "$name" --arg t "tok-$(openssl rand -hex 12)" \
  '{ endpoint:{wss:"ws://127.0.0.1:17778/ws"},
     hostInfo:{hostId:("lxc-"+$n),displayName:$n,capabilities:["exec","fs"]},
     token:$t, status:"ready" }'
