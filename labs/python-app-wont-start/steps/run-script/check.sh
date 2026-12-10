cd "$LAB_DIR"
if [ ! -x run.sh ]; then
  echo "✗ ./run.sh is refused with 'Permission denied': its permissions are $(stat -c '%A' run.sh)."
  exit 1
fi
if grep -q $'\r' run.sh; then
  echo "✗ run.sh still contains carriage returns (\\r), $(grep -c $'\r' run.sh) line(s) of them. Try 'cat -A run.sh'."
  exit 1
fi
out=$(./run.sh Ada 2>&1) || { echo "✗ ./run.sh Ada still fails:"; echo "$out"; exit 1; }
if [ "$out" != '{"message": "Hello, Ada!"}' ]; then
  echo "✗ ./run.sh Ada printed something unexpected:"; echo "$out"; exit 1
fi
echo "✓ run.sh is executable, has Unix line endings, and starts the app."
