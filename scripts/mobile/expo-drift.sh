#!/usr/bin/env bash
# Compares the iPhone app's dependencies with what Expo recommends for its SDK. Both
# tools ask Expo's servers, so an unchanged commit can start failing when Expo
# publishes a patch release. With --if-changed it runs only when this branch or the
# working tree changes something the tools read, compared with origin/main.
# Run from anywhere.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../../apps/mobile"

# The mobile_deps filter in .github/workflows/ci.yml; scripts/verification/test_expo_drift.py compares them.
inputs=(package.json app.config.ts metro.config.cjs metro-resolve.cjs ../../bun.lock
  ../../scripts/mobile/expo-drift.sh)
if [[ "${1:-}" == --if-changed ]]; then
  base="$(git merge-base origin/main HEAD)"
  if git diff --quiet "$base" -- "${inputs[@]}"; then
    printf '\n== expo-drift: skipped, no Expo input changed since origin/main\n'
    exit 0
  fi
fi

printf '\n== expo-drift: expo install --check\n'
bunx expo install --check

printf '\n== expo-drift: expo-doctor\n'
bunx expo-doctor@1.21.8
