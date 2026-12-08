#!/system/bin/sh
# Run on the tablet under a detached adb shell. The watchdog restores Wi-Fi even if the test is interrupted.
set -eu
package=org.stronghold.hex.android
output=/data/local/tmp/stronghold-offline-health.txt
restore() {
  if [ "$original_airplane" = disabled ]; then cmd connectivity airplane-mode disable; fi
  if [ "$original_wifi" = 1 ] || [ "$original_wifi" = 2 ]; then svc wifi enable; fi
}
if [ "${1:-}" = --watchdog ]; then
  original_airplane="$2"
  original_wifi="$3"
  sleep 100
  restore
  exit
fi
original_airplane=$(cmd connectivity airplane-mode)
original_wifi=$(settings get global wifi_on)
case "$original_airplane" in enabled|disabled) ;; *) exit 1;; esac
case "$original_wifi" in 0|1|2) ;; *) exit 1;; esac
toybox nohup sh "$0" --watchdog "$original_airplane" "$original_wifi" </dev/null >/dev/null 2>&1 &
watchdog=$!
trap 'restore; kill "$watchdog" 2>/dev/null || true' EXIT
trap 'exit 1' HUP INT TERM
cmd connectivity airplane-mode enable
svc wifi disable
sleep 3
printf 'airplane=%s\n' "$(cmd connectivity airplane-mode)"
printf 'wifi=%s\n' "$(settings get global wifi_on)"
[ "$(cmd connectivity airplane-mode)" = enabled ]
[ "$(settings get global wifi_on)" = 0 ]
if ip route get 1.1.1.1 >/dev/null 2>&1; then echo default-route; exit 1; fi
printf 'default-route=none\n'
am force-stop "$package"
am start -W -n "$package/.MainActivity"
layout=/data/local/tmp/stronghold-offline-layout.xml
uiautomator dump "$layout" >/dev/null
button=$(tr '<' '\n' < "$layout" | grep 'class="android.widget.Button"' | grep 'text="进入离线游戏"')
coords=$(printf '%s\n' "$button" | sed -n 's/.*bounds="\[\([0-9]*\),\([0-9]*\)\]\[\([0-9]*\),\([0-9]*\)\]".*/\1 \2 \3 \4/p')
set -- $coords
[ "$#" -eq 4 ]
input tap "$((($1 + $3) / 2))" "$((($2 + $4) / 2))"
start=$(date +%s)
last=0
while [ "$(($(date +%s) - start))" -lt 80 ]; do
  if printf 'GET /healthz HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n' | nc -w 1 127.0.0.1 33947 > "$output" 2>/dev/null && grep -q '200 OK' "$output"; then
    grep -q 'V3_1_1' "$output"
    elapsed=$(($(date +%s) - start))
    printf 'offline-boot=passed after %ss\n' "$elapsed"
    exit
  fi
  elapsed=$(($(date +%s) - start))
  percent=$((elapsed * 100 / 80))
  remaining=$((80 - elapsed))
  eta=$(printf '%02d:%02d' "$((remaining / 60))" "$((remaining % 60))")
  printf '[%3s%%] 1 check/s ETA %s | 离线启动\n' "$percent" "$eta"
  for milestone in 10 25 50 75 90; do
    if [ "$last" -lt "$milestone" ] && [ "$percent" -ge "$milestone" ]; then
      printf '@@PROGRESS %s%% 1check/s eta=%s label=离线启动\n' "$milestone" "$eta"
    fi
  done
  last=$percent
  sleep 1
done
echo 'offline-boot=failed'
exit 1
