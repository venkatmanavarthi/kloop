# A start script from Windows

`run.sh` was edited on a Windows laptop and committed through a zip file. Now it won't start at all.

Shell scripts are picky about two things a text editor won't show you:

- **The executable bit.** `./script.sh` only works if the file's permissions allow it to be executed.
- **Line endings.** Linux ends lines with `\n`. Windows ends them with `\r\n`, and the `\r` becomes part of each command, including the interpreter named on the `#!` line.

## Your task

Make `./run.sh Ada` print `{"message": "Hello, Ada!"}` again. Run it after each fix, because one error hides the next.

The editor's status bar shows the file's line endings (`LF` or `CRLF`), and you can click it to switch.
