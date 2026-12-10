# json has no attribute dumps

A teammate added a small helper module for reading config files. Since then the app crashes on start, even though nobody touched `app.py`.

When you run `python app.py`, Python puts the **folder that holds `app.py`** at the front of `sys.path`. Every `import` looks there first, before the standard library.

## Your task

1. Run `./run.sh Ada` and read the traceback.
2. Find out which file Python actually loaded for `json`.
3. Fix the project so the app imports the real `json` and prints the greeting again. Keep the helper's code; it's still needed, just not under that name.
