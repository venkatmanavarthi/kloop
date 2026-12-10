# The virtualenv points nowhere

This project runs inside a **virtualenv** in `.venv/`. A virtualenv isn't a copy of Python. It's a folder of links back to the interpreter that created it, plus a `pyvenv.cfg` that records where that interpreter lives.

Someone built this one on a machine with Python 3.11 and copied the folder here. This machine only has Python 3.12.

## Your task

1. Run `./run.sh Ada` in the terminal and read the error.
2. Find out why a file that `ls` can see is reported as missing.
3. Fix the environment so `./run.sh Ada` prints `{"message": "Hello, Ada!"}`, using the virtualenv rather than the system Python.

Click **Check** when you think it works.
