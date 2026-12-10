#!/usr/bin/env bash
# Starts the app with the project's virtualenv: ./run.sh [name]
set -euo pipefail
cd "$(dirname "$0")"
exec .venv/bin/python app.py "$@"
