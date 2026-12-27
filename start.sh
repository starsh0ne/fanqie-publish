#!/usr/bin/env bash
# Local fanqie publish panel launcher for Git Bash. ASCII only.
# The server opens the default browser by itself (port auto-increments if 31415 is busy).
cd "$(dirname "$0")"
node server.mjs
