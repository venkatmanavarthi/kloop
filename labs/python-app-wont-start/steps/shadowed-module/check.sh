cd "$LAB_DIR"
where=$(.venv/bin/python -c 'import json; print(json.__file__)' 2>&1)
case "$where" in
  /usr/local/lib/python3*) ;;
  *) echo "✗ From the project folder, 'import json' still loads $where instead of the standard library."; exit 1 ;;
esac
if ! grep -rqs --include='*.py' 'def load_config' . --exclude-dir=.venv; then
  echo "✗ The load_config helper is gone. Keep its code, under a name that doesn't clash with the standard library."
  exit 1
fi
out=$(./run.sh Ada 2>&1) || { echo "✗ ./run.sh Ada still fails:"; echo "$out"; exit 1; }
if [ "$out" != '{"message": "Hello, Ada!"}' ]; then
  echo "✗ ./run.sh Ada printed something unexpected:"; echo "$out"; exit 1
fi
echo "✓ 'import json' finds the standard library again, and the helper is kept."
