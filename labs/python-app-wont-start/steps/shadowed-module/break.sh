set -e
cd "$LAB_DIR"
cat > json.py <<'PY'
"""Helpers for reading our KEY=value config files."""


def load_config(path):
    with open(path) as f:
        return dict(line.strip().split("=", 1) for line in f if "=" in line)
PY
