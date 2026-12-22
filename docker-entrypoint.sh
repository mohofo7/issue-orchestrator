#!/bin/sh
# Hosts such as Fly.io and Railway mount volumes owned by root, so fix that first
# and then drop to the unprivileged "node" user for good.
set -e
if [ "$(id -u)" = "0" ]; then
  chown node:node /data
  export HOME=/home/node
  exec setpriv --reuid=node --regid=node --init-groups --no-new-privs "$@"
fi
exec "$@"
