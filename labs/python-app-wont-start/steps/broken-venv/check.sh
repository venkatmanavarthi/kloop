cd "$LAB_DIR"
if [ ! -x .venv/bin/python ]; then
  echo "✗ .venv/bin/python can't run: it points to $(readlink .venv/bin/python 2>/dev/null || echo 'nothing'), which doesn't exist."
  exit 1
fi
prefix=$(.venv/bin/python -c 'import sys; print(sys.prefix)' 2>&1) || { echo "✗ .venv/bin/python exists but fails to start:"; echo "$prefix"; exit 1; }
if [ "$prefix" != "$LAB_DIR/.venv" ]; then
  echo "✗ .venv/bin/python isn't running inside the virtualenv (sys.prefix is $prefix)."
  exit 1
fi
out=$(./run.sh Ada 2>&1) || { echo "✗ The interpreter works, but ./run.sh Ada still fails:"; echo "$out"; exit 1; }
if [ "$out" != '{"message": "Hello, Ada!"}' ]; then
  echo "✗ ./run.sh Ada printed something unexpected:"; echo "$out"; exit 1
fi
echo "✓ The virtualenv works, and ./run.sh Ada prints the greeting."
