"""Start the VS Code service with the workspace interpreter in isolated mode."""

import sys
from pathlib import Path


def main():
    if sys.version_info < (3, 9):  # noqa: UP036 - VS Code probes interpreters before loading the package.
        sys.exit(3)

    # Both the checkout and VSIX keep this launcher inside trainviewer/.
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from trainviewer.server import serve

    try:
        serve([Path(arg).resolve() for arg in sys.argv[2:]], extension=True)
    except (OSError, ValueError) as error:
        sys.exit(str(error))


if __name__ == "__main__":
    main()
