"""Isolated workspace entry point. python -I -S ignores project site packages."""
import sys

if sys.version_info < (3, 9):
    sys.exit(3)

from pathlib import Path

# The VSIX bundles trainviewer here. In a checkout it lives beside vscode/.
root = Path(__file__).resolve().parent
sys.path.insert(0, str(root if (root / "trainviewer").is_dir() else root.parent))
from trainviewer.server import main

main(extension=True)
