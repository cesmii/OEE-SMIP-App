"""Command line: python -m oee_simulator <command> --help"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from . import scenario
from .historian import Historian, HistorianError, PulseToken


def _tls() -> None:
    # Trust certificates installed in the operating system (such as Timebase Pulse's CA).
    try:
        import truststore

        truststore.inject_into_ssl()
    except ImportError:
        print("Note: install 'truststore' to trust certificates from the Windows store.", file=sys.stderr)


def _historian(args) -> Historian:
    token = None
    if args.client_id:
        secret = os.environ.get("OEE_SIM_CLIENT_SECRET")
        if not secret:
            sys.exit("Set the OEE_SIM_CLIENT_SECRET environment variable to the Pulse client secret.")
        token = PulseToken(args.pulse, args.client_id, secret)
    return Historian(args.historian, token)


def _tag_definitions() -> list[dict]:
    definitions = []
    for machine in scenario.MACHINES:
        names = scenario.tags(machine)
        fields = {"Equipment": machine.display_name, "Line": machine.key}
        definitions += [
            {
                "n": names["state"],
                "d": f"{machine.display_name} machine state",
                "u": {str(code): label for code, label in scenario.STATES.items()},
                "fl": {**fields, "Measure": "State"},
                "t": "System.Integer",
            },
            {
                "n": names["total"],
                "d": f"{machine.display_name} total parts (cumulative counter)",
                "u": {"1": "parts"},
                "fl": {**fields, "Measure": "TotalCount"},
                "t": "System.Integer",
            },
            {
                "n": names["rejects"],
                "d": f"{machine.display_name} rejected parts (cumulative counter)",
                "u": {"1": "parts"},
                "fl": {**fields, "Measure": "RejectCount"},
                "t": "System.Integer",
            },
        ]
    return definitions


def _all_points(start: datetime, end: datetime, tz: str, baseline: bool) -> list[scenario.Point]:
    points = []
    for machine in scenario.MACHINES:
        points += scenario.points(machine, start, end, tz, baseline=baseline)
    points.sort(key=lambda point: point.at)
    return points


def cmd_backfill(args) -> None:
    historian = _historian(args)
    tz = ZoneInfo(args.tz)
    if historian.dataset_exists(args.dataset):
        if not args.reset:
            sys.exit(
                f"Dataset '{args.dataset}' already exists. Writing older history into it would be stored as late "
                "data (reported as Bad through i3X). Use --reset to delete and recreate it, or run 'live'."
            )
        historian.delete_dataset(args.dataset)
        print(f"Deleted dataset '{args.dataset}'.")
    historian.create_dataset(args.dataset)
    historian.define_tags(args.dataset, _tag_definitions())
    today = datetime.now(tz).date()
    start = datetime.combine(today - timedelta(days=args.days), datetime.min.time(), tz)
    end = datetime.now(timezone.utc)
    points = _all_points(start, end, args.tz, baseline=True)
    written = historian.write(args.dataset, points)
    print(f"Wrote {written} points from {start.isoformat()} to {end.isoformat()} into '{args.dataset}'.")
    print("Next: run 'live' to keep it going, and 'mapping' for the OEE app configuration.")


def cmd_live(args) -> None:
    historian = _historian(args)
    names = [tag for machine in scenario.MACHINES for tag in scenario.tags(machine).values()]
    newest = historian.newest(args.dataset, names)
    if newest is None:
        sys.exit(f"Dataset '{args.dataset}' has no data yet. Run 'backfill' first.")
    since = newest + timedelta(microseconds=1)
    print(f"Continuing from {newest.isoformat()}. Writing every {args.interval} s; Ctrl+C to stop.")
    try:
        stop = datetime.fromisoformat(args.until) if getattr(args, "until", None) else None
        while True:
            end = stop or datetime.now(timezone.utc)
            points = _all_points(since, end, args.tz, baseline=False)
            if points:
                historian.write(args.dataset, points)
                print(f"{end.astimezone(ZoneInfo(args.tz)):%H:%M:%S} wrote {len(points)} points")
            since = end
            if stop:
                return
            time.sleep(args.interval)
    except KeyboardInterrupt:
        print("Stopped.")


def cmd_mapping(args) -> None:
    config = scenario.mapping(args.tz, args.dataset)
    text = json.dumps(config, indent=2)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as file:
            file.write(text + "\n")
        print(f"Wrote {args.out}. Paste it into the OEE app's machine mappings.")
    else:
        print(text)


def cmd_expected(args) -> None:
    tz = ZoneInfo(args.tz)
    now = datetime.now(tz)
    today = now.date()
    print(f"{'machine':8} {'day':10} {'A %':>7} {'P %':>7} {'Q %':>7} {'OEE %':>7}  note")
    fmt = lambda value: "   -   " if value is None else f"{value:7.2f}"  # noqa: E731
    for offset in range(args.days, -1, -1):
        day = today - timedelta(days=offset)
        for machine in scenario.MACHINES:
            result = scenario.expected(machine, day, args.tz, until=now)
            note = (
                f"state unknown {result['stateUnknownSeconds'] / 60:.0f} min: app should show incomplete"
                if result["stateUnknownSeconds"]
                else ""
            )
            print(
                f"{machine.key:8} {result['day']:10} {fmt(result['availability'])} {fmt(result['performance'])} "
                f"{fmt(result['quality'])} {fmt(result['oee'])}  {note}"
            )


def main(argv=None) -> None:
    defaults = {
        "historian": "https://localhost:4512",
        "pulse": "https://localhost:4542",
        "client_id": "OEE Simulator",
        "dataset": "OEEReference",
        "tz": "America/Phoenix",
    }
    # Shared options work before or after the command name.
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--historian", default=argparse.SUPPRESS, help="Historian base address")
    common.add_argument("--pulse", default=argparse.SUPPRESS, help="Pulse address for tokens")
    common.add_argument(
        "--client-id", default=argparse.SUPPRESS, help="Pulse client id; empty for no authentication"
    )
    common.add_argument("--dataset", default=argparse.SUPPRESS)
    common.add_argument("--tz", default=argparse.SUPPRESS, help="Machine time zone (IANA)")
    parser = argparse.ArgumentParser(prog="oee_simulator", description=__doc__, parents=[common])
    commands = parser.add_subparsers(dest="command", required=True)
    add = lambda name, help: commands.add_parser(name, help=help, parents=[common])  # noqa: E731
    backfill = add("backfill", "Create the dataset and write past days of history")
    backfill.add_argument("--days", type=int, default=7)
    backfill.add_argument("--reset", action="store_true", help="Delete and recreate the dataset first")
    backfill.set_defaults(run=cmd_backfill)
    live = add("live", "Keep writing production as it happens")
    live.add_argument("--interval", type=float, default=5)
    live.add_argument("--until", help=argparse.SUPPRESS)  # testing: stop at this ISO time
    live.set_defaults(run=cmd_live)
    mapping = add("mapping", "Print the OEE app configuration for these machines")
    mapping.add_argument("--out")
    mapping.set_defaults(run=cmd_mapping)
    expected = add("expected", "Print the OEE the app should show, per machine and day")
    expected.add_argument("--days", type=int, default=7)
    expected.set_defaults(run=cmd_expected)
    args = parser.parse_args(argv)
    for key, value in defaults.items():
        if not hasattr(args, key):
            setattr(args, key, value)
    _tls()
    try:
        args.run(args)
    except HistorianError as error:
        sys.exit(f"Error: {error}")
    except requests_exceptions() as error:
        sys.exit(f"Could not reach Timebase: {error}")


def requests_exceptions():
    import requests

    return (requests.ConnectionError, requests.Timeout)


if __name__ == "__main__":
    main()
