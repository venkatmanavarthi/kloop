set -e
cd "$LAB_DIR"
sed -i 's#^home = .*#home = /opt/python/3.11/bin#; s#^version.*#version = 3.11.9#; s#^executable = .*#executable = /opt/python/3.11/bin/python3.11#' .venv/pyvenv.cfg
ln -sfn /opt/python/3.11/bin/python3.11 .venv/bin/python
