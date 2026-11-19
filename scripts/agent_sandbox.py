"""Run the agent scenarios against a newly seeded local PostgreSQL database."""

from __future__ import annotations

import argparse
import os
import socket
import subprocess
from getpass import getpass
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--trace", type=Path)
    parser.add_argument("--live-zhida", action="store_true")
    args = parser.parse_args()
    env = os.environ.copy()
    env.pop("FEISHU_LIVE_ZHIDA", None)
    env.pop("FEISHU_TEST_TRACE", None)
    if args.live_zhida:
        env["FEISHU_LIVE_ZHIDA"] = "1"
        env["ZHIHU_ACCESS_SECRET"] = env.get("ZHIHU_ACCESS_SECRET") or getpass("Zhihu Access Secret: ")
    if args.trace:
        trace = args.trace.resolve()
        trace.write_text("", encoding="utf-8")
        env["FEISHU_TEST_TRACE"] = str(trace)

    with TemporaryDirectory(prefix="deal-sandbox-") as directory:
        data = Path(directory) / "postgres"
        with socket.socket() as port_probe:
            port_probe.bind(("127.0.0.1", 0))
            port = port_probe.getsockname()[1]
        subprocess.run(
            [
                "initdb",
                "-D",
                data,
                "-U",
                "sandbox",
                "-A",
                "trust",
                "--no-locale",
                "-E",
                "UTF8",
            ],
            check=True,
            stdout=subprocess.DEVNULL,
        )
        control = ["pg_ctl", "-D", data, "-w"]
        subprocess.run(
            [
                *control,
                "start",
                "-l",
                Path(directory) / "server.log",
                "-o",
                f"-h 127.0.0.1 -p {port} -k {directory}",
            ],
            check=True,
            stdout=subprocess.DEVNULL,
        )
        try:
            origin = f"sandbox@127.0.0.1:{port}"
            subprocess.run(
                [
                    "psql",
                    f"postgresql://{origin}/postgres",
                    "-X",
                    "-v",
                    "ON_ERROR_STOP=1",
                    "-q",
                    "-c",
                    "CREATE DATABASE agent_test",
                ],
                check=True,
            )
            url = f"postgresql+psycopg://{origin}/agent_test"
            env.update(FEISHU_TEST_DATABASE_URL=url, TEST_DATABASE_URL=url)
            tests = ["tests/test_feishu.py"] if args.live_zhida else ["tests"]
            options = (
                ["-k", "document_workflow or analysis_mode or natural_language"]
                if args.live_zhida
                else []
            )
            run = subprocess.run(
                [
                    ROOT / "backend/.venv/bin/python",
                    "-m",
                    "pytest",
                    "-q",
                    *tests,
                    *options,
                ],
                cwd=ROOT / "backend",
                env=env,
                check=False,
            )
            return run.returncode
        finally:
            subprocess.run(
                [*control, "stop", "-m", "fast"], check=True, stdout=subprocess.DEVNULL
            )


if __name__ == "__main__":
    raise SystemExit(main())
