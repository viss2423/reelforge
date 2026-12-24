#!/usr/bin/env bash
# Runs an install step of CI with a time limit, and again when it hangs or fails:
#   ci-install.sh <seconds per try> <command> [args…]
# Package mirrors and browser downloads now and then stall without ever failing.
set -u
limit=$1
shift
tries=3
for ((try = 1; try <= tries; try++)); do
  timeout --kill-after=10 "$limit" "$@" && exit 0
  code=$?
  [ "$code" = 124 ] || [ "$code" = 137 ] && why="no end after ${limit} s" || why="exit code $code"
  echo "::warning::Install try $try of $tries: $why ($*)"
  # apt started through sudo outlives the time limit, and its lock would fail the next try.
  if command -v dpkg >/dev/null && command -v sudo >/dev/null; then
    sudo pkill -9 -x 'apt-get|dpkg' || true
    sleep 2
    sudo dpkg --configure -a || true
  fi
done
exit 1
