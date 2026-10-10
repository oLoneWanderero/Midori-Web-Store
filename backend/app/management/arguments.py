"""Command arguments must not disclose accidental secret input in errors."""

import argparse
from typing import NoReturn


class SafeArgumentParser(argparse.ArgumentParser):
    def error(self, message: str) -> NoReturn:
        super().error("Invalid command arguments; use --help.")
