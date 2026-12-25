#!/bin/bash
# restarts the local FrontierNav dev server on port 8788 (used by the outage drill)
cd "$(dirname "$0")/../../relay" && (setsid npx wrangler dev --port 8788 --ip 127.0.0.1 --local > "${TMPDIR:-/tmp}/fn-dev8788.log" 2>&1 &)
for i in $(seq 1 60); do curl -s -o /dev/null http://127.0.0.1:8788/ && exit 0; sleep 1; done
