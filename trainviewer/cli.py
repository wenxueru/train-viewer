"""Command-line entry point for tview, trainviewer and python -m trainviewer."""

from pathlib import Path

import click


@click.command(context_settings={"help_option_names": ["-h", "--help"]})
@click.argument(
    "paths", nargs=-1, type=click.Path(exists=True, resolve_path=True, path_type=Path)
)
@click.option(
    "-p",
    "--port",
    type=click.IntRange(0, 65535),
    help="Listen on this port. Use 0 for a free port. Defaults to 6006 if available.",
)
@click.option(
    "--browser/--no-browser", default=True, help="Open the dashboard in your browser."
)
@click.version_option(package_name="trainviewer")
def main(paths, port, browser):
    """Compare TensorBoard and W&B logs locally.

    Pass log files or directories. Omit PATHS to scan the current directory.
    """
    from .server import serve

    try:
        serve(paths or (Path.cwd(),), port=port, browser=browser)
    except (OSError, ValueError) as error:
        raise click.ClickException(str(error)) from error
