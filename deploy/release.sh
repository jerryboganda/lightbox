#!/bin/sh
# Runs on the server in /opt/lightbox: switches the site to image tag $1, then checks it (health, then the smoke test).
# The live tag is kept as TAG= in .env, so any later `docker compose up` starts the same image. If a check fails the
# previous tag comes back, and the admins get an in-app notice.
set -u
cd /opt/lightbox || exit 1
NEW=$1
PREV=$(sed -n 's/^TAG=//p' .env | tail -n 1)
[ -n "$PREV" ] || PREV=$(cat .tag 2>/dev/null || echo latest)

set_tag() {
  sed -i '/^TAG=/d' .env && printf 'TAG=%s\n' "$1" >> .env && printf '%s\n' "$1" > .tag
}
healthy() {
  docker exec lightbox-web node -e "fetch('http://127.0.0.1:4321/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
}
back() {
  echo "$1, rolling back to $PREV"
  set_tag "$PREV"
  docker compose up -d --remove-orphans
  for _ in $(seq 1 40); do healthy && break; sleep 3; done
  docker exec lightbox-web node deploy/notice.mjs "Deploy of ${NEW} failed ($1) and was rolled back to ${PREV}." || true
  exit 1
}

set_tag "$NEW"
docker compose pull -q || back "pull failed"
docker compose up -d --remove-orphans || back "start failed"
ok=0
for _ in $(seq 1 40); do
  if healthy; then ok=1; break; fi
  sleep 3
done
[ "$ok" = 1 ] || back "health check failed"
docker exec lightbox-web node deploy/smoke.mjs || back "smoke test failed"
echo "deployed $NEW"
