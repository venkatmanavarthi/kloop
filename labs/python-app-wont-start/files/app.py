"""A tiny service entry point: prints a JSON greeting."""

import json
import sys

from greet import greeting


def main() -> None:
    name = sys.argv[1] if len(sys.argv) > 1 else "world"
    print(json.dumps({"message": greeting(name)}))


if __name__ == "__main__":
    main()
