#!/usr/bin/env bash
# Drive the debug VMflow app over adb. Results are JSON lines on logcat tag VMFLOW_ADB.
#   tools/vmflow-adb.sh status
#   tools/vmflow-adb.sh scan [secs]
#   tools/vmflow-adb.sh session <sub> [approve|deny|ignore]
#   tools/vmflow-adb.sh cancel | disconnect | refresh
#   tools/vmflow-adb.sh write <hex>     # raw write on the open BLE link (protocol tests)
#   tools/vmflow-adb.sh send_credit <sub> <amount>
#   tools/vmflow-adb.sh sales [limit]
#   tools/vmflow-adb.sh logs            # follow results
#   tools/vmflow-adb.sh grant           # runtime BLE/location permissions
set -euo pipefail
PKG=xyz.vmflow.target
RCV=$PKG/xyz.vmflow.target.AdbBridge
ADB=${ADB:-adb}
b() { $ADB shell am broadcast -n "$RCV" -a $PKG.ADB "$@" >/dev/null; }
cmd=${1:-status}; shift || true
case "$cmd" in
  logs)    exec $ADB logcat -v raw -s VMFLOW_ADB:I ;;
  grant)   for p in BLUETOOTH_SCAN BLUETOOTH_CONNECT ACCESS_FINE_LOCATION ACCESS_COARSE_LOCATION; do
             $ADB shell pm grant $PKG android.permission.$p 2>/dev/null || true; done ;;
  scan)    b --es cmd scan --es secs "${1:-5}" ;;
  session) b --es cmd session --es sub "$1" --es mode "${2:-approve}" ;;
  write)   b --es cmd write --es hex "$1" ;;
  send_credit) b --es cmd send_credit --es sub "$1" --es amount "$2" ;;
  sales)   b --es cmd sales --es limit "${1:-5}" ;;
  *)       b --es cmd "$cmd" ;;
esac
