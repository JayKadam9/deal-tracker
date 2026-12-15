#!/bin/bash
# Installs a macOS background job that runs refresh.sh every hour and at login.
# refresh.sh skips the fetch if today's data is already in, so a Mac that was
# asleep at 9 AM still catches up as soon as it wakes.
set -e
REPO="$(cd "$(dirname "$0")/.." && pwd)"
PLIST="$HOME/Library/LaunchAgents/com.dealtracker.refresh.plist"
mkdir -p "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.dealtracker.refresh</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$REPO/refresh.sh</string></array>
  <key>StartInterval</key><integer>3600</integer>
  <key>RunAtLoad</key><true/>
</dict></plist>
PL
launchctl bootout "gui/$(id -u)/com.dealtracker.refresh" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Installed. Log: $REPO/refresh.log"
echo "If you also have an old cron entry for refresh.sh, remove it with: crontab -e"
