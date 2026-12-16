#!/bin/bash
# Fetch fresh deals on this Mac and push them to GitHub.
# Safe to run as often as you like: it does nothing if the data is under
# 4 hours old (MAX_AGE_HOURS below).
#   ./refresh.sh          normal run
#   ./refresh.sh --force  fetch even if already fresh today
# The braces make bash read the whole file before running it, so editing
# this script while a refresh is running cannot break that run.
{
cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
exec >> refresh.log 2>&1
echo "== $(date '+%F %T') =="
[ "$(wc -l < refresh.log)" -gt 2000 ] && tail -n 500 refresh.log > refresh.log.tmp && mv refresh.log.tmp refresh.log

# One run at a time.
LOCK=/tmp/deal-tracker-refresh.lock
if ! mkdir "$LOCK" 2>/dev/null; then
  [ -n "$(find "$LOCK" -maxdepth 0 -mmin +90)" ] && rmdir "$LOCK" && mkdir "$LOCK" || { echo "already running"; exit 0; }
fi
trap 'rmdir "$LOCK"' EXIT

# Just after waking, Wi-Fi can take a minute to come back. Wait up to 3 min.
for i in $(seq 1 18); do
  curl -sf -o /dev/null --max-time 5 https://github.com && break
  [ "$i" = 18 ] && { echo "no network"; exit 1; }
  sleep 10
done

git pull --rebase --autostash -q || { echo "git pull failed"; exit 1; }

if [ "$1" != "--force" ] && python3 - <<'PY'
import json, sys
from datetime import datetime, timedelta, timezone
ist = timezone(timedelta(hours=5, minutes=30))
MAX_AGE_HOURS = 3.75  # the hourly job then refreshes every ~4 hours
try:
    m = json.load(open("data/deals.json"))["meta"]
    age = datetime.now(ist) - datetime.fromisoformat(m["fetched_at_iso"])
    sys.exit(0 if age < timedelta(hours=MAX_AGE_HOURS) else 1)
except Exception:
    sys.exit(1)
PY
then echo "data is under 4 hours old"; exit 0; fi

python3 scripts/fetch_deals.py --out data/deals.json || { echo "fetch failed"; exit 1; }

git add data/deals.json
git diff --cached --quiet && { echo "no change"; exit 0; }
git commit -qm "Deals refresh $(date '+%d %b %Y %H:%M')"
git push -q || { git pull --rebase -q && git push -q; } || { echo "push failed"; exit 1; }
echo "done"
exit
}
