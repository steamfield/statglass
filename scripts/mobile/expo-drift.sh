#!/usr/bin/env bash
# Compares the iPhone app's dependencies with what Expo recommends for its SDK. Both
# tools ask Expo's servers, so an unchanged commit can start failing when Expo
# publishes a patch release. Run from anywhere.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../../apps/mobile"

printf '\n== expo-drift: expo install --check\n'
bunx expo install --check

printf '\n== expo-drift: expo-doctor\n'
bunx expo-doctor@1.21.8
