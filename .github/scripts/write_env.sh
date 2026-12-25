#!/usr/bin/env bash
# Writes settings from this script's environment (the deploy passes one secret or variable each)
# to a file the service manager reads as an environment file and a shell can source:
#
#   write_env.sh <file> <required name>... [-- <optional name>...]
#
# A required setting that is unset fails the deploy; an optional one is left out. Values are
# single-quoted: systemd's EnvironmentFile= strips the quotes and a shell reads them literally, so
# both see the same value. Neither copes with a quote, a newline or a backslash inside one, so
# those are refused.
#
# The file is written beside its target with mode 600 and moved into place, so a reader never
# sees half of it.
set -euo pipefail

if [ "$#" -lt 2 ] || [ -z "$1" ]; then
  echo "usage: $0 <file> <required name>... [-- <optional name>...]" >&2
  exit 2
fi
env_file="$1"
shift

umask 077
mkdir -p "$(dirname "$env_file")"
tmp_file="$env_file.new"
trap 'rm -f "$tmp_file"' EXIT
: > "$tmp_file"

required=1
failed=0
for name in "$@"; do
  if [ "$name" = "--" ]; then
    required=0
    continue
  fi
  value="${!name:-}"
  if [ -z "$value" ]; then
    if [ "$required" = 1 ]; then
      echo "::error::The $name secret is not set"
      failed=1
    fi
    continue
  fi
  case "$value" in
    *"'"*|*$'\n'*|*\\*)
      echo "::error::The $name setting contains a single quote, a newline or a backslash"
      failed=1
      continue
      ;;
  esac
  printf "%s='%s'\n" "$name" "$value" >> "$tmp_file"
done
[ "$failed" = 0 ] || exit 1

chmod 600 "$tmp_file"
mv -f "$tmp_file" "$env_file"
echo "wrote $(grep -c '=' "$env_file") settings to $(basename "$env_file")"
