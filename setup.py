"""Keep obsolete dashboard bundles out of incremental wheel builds."""

from pathlib import Path

from setuptools import setup
from setuptools.command.build_py import build_py


class BuildPy(build_py):
    def build_package_data(self):
        # Direct pip installs reuse build/lib even when a bundle has been retired.
        dist = Path("trainviewer/web/dist")
        for cached in (Path(self.build_lib) / dist).glob("*"):
            if not self.dry_run and cached.is_file() and not (dist / cached.name).exists():
                cached.unlink()
        super().build_package_data()


setup(cmdclass={"build_py": BuildPy})
