set -e
cd "$LAB_DIR"
sed -i 's/$/\r/' run.sh
chmod -x run.sh
