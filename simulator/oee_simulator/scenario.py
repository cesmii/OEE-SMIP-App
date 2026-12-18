"""Deterministic production plans for simulated machines.

Everything here is pure: the same machine and date always give the same day,
so backfilled history and live data agree, and tests can predict results.
Nothing here knows about the OEE application or i3X.
"""

from __future__ import annotations

import random
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from functools import lru_cache
from zoneinfo import ZoneInfo

# Machine-state enumeration written to the Historian with each state tag.
STATES = {
    0: "Idle",
    20: "Running",
    21: "Material shortage",
    22: "Mechanical failure",
    23: "Changeover",
    30: "Planned break",
}
IDLE, RUNNING, SHORTAGE, FAILURE, CHANGEOVER, BREAK = 0, 20, 21, 22, 23, 30
RUNNING_VALUES = [RUNNING]
PLANNED_STOP_VALUES = [BREAK]

GOOD, BAD = 192, 0  # Historian (OPC) quality codes; i3X maps them to Good / Bad.
EPOCH = date(2026, 1, 1)  # Lifetime counters count from here.


@dataclass(frozen=True)
class Machine:
    key: str  # tag prefix, e.g. "Line1"
    display_name: str
    shifts: tuple[tuple[str, str], ...]
    ideal_cycle_seconds: float
    style: str  # "reference" or "random"
    seed: int = 0
    counter_reset_at: str | None = None  # local time the total counter resets daily
    comm_loss: bool = False  # occasional communication drops on the state tag


MACHINES = (
    Machine(
        "Line1", "Line 1 (reference)", (("06:00", "14:00"),), 60, "reference",
        counter_reset_at="10:00:30",
    ),
    Machine("Line2", "Line 2", (("06:00", "14:00"), ("14:00", "22:00")), 45, "random", seed=2),
    Machine(
        "Line3", "Line 3", (("06:00", "14:00"), ("14:00", "22:00")), 30, "random", seed=3,
        counter_reset_at="14:00:30", comm_loss=True,
    ),
)


@dataclass
class DayPlan:
    """One machine's local production day (00:00 to 24:00 local)."""

    states: list[tuple[datetime, int]] = field(default_factory=list)
    parts: list[tuple[datetime, bool]] = field(default_factory=list)  # (done at, rejected)
    comm_loss: list[tuple[datetime, datetime]] = field(default_factory=list)


def _at(day: date, hhmm: str, tz: ZoneInfo) -> datetime:
    return datetime.combine(day, time.fromisoformat(hhmm), tz)


def _shift_windows(machine: Machine, day: date, tz: ZoneInfo):
    for start, end in machine.shifts:
        s, e = _at(day, start, tz), _at(day, end, tz)
        if e <= s:
            e += timedelta(days=1)
        yield s, e


def _produce(plan: DayPlan, segments, cycle_for, reject):
    """Complete a part every cycle of running time, carrying partial work across stops.

    Works in whole milliseconds so planned results are exact (no float drift).
    """
    progress = 0.0  # fraction of the current part already done
    for start, end, state, speed in segments:
        plan.states.append((start, state))
        if state != RUNNING:
            continue
        cycle = round(cycle_for(speed) * 1000)
        duration = round((end - start).total_seconds() * 1000)
        done_at = cycle - round(progress * cycle)
        while done_at <= duration:
            plan.parts.append((start + timedelta(milliseconds=done_at), reject()))
            done_at += cycle
        progress = (duration - (done_at - cycle)) / cycle


def _reference_day(machine: Machine, day: date, tz: ZoneInfo) -> DayPlan:
    """Planned 480 min, run 420 min, ideal 60 s, 400 parts, 20 rejects."""
    plan = DayPlan()
    plan.states.append((_at(day, "00:00", tz), IDLE))
    seg = [
        ("06:00", "08:00", RUNNING),
        ("08:00", "08:30", FAILURE),
        ("08:30", "11:00", RUNNING),
        ("11:00", "11:30", SHORTAGE),
        ("11:30", "14:00", RUNNING),
    ]
    count = 0

    def reject():
        nonlocal count
        count += 1
        return count % 20 == 0

    # 400 parts in 25 200 s of running time: one every 63 s (95.24 % of ideal speed).
    _produce(
        plan,
        [(_at(day, a, tz), _at(day, b, tz), s, 1.0) for a, b, s in seg],
        lambda _speed: 63.0,
        reject,
    )
    plan.states.append((_at(day, "14:00", tz), IDLE))
    return plan


def _random_day(machine: Machine, day: date, tz: ZoneInfo) -> DayPlan:
    rng = random.Random(f"{machine.seed}-{day.isoformat()}")
    plan = DayPlan()
    plan.states.append((_at(day, "00:00", tz), IDLE))
    segments = []
    for start, end in _shift_windows(machine, day, tz):
        cursor = start
        # One changeover near the start of each shift, one planned break mid-shift.
        changeover = timedelta(minutes=rng.randint(10, 25))
        segments.append((cursor, cursor + changeover, CHANGEOVER, 1.0))
        cursor += changeover
        break_at = start + (end - start) / 2
        took_break = False
        while cursor < end:
            if not took_break and cursor >= break_at:
                stop = min(cursor + timedelta(minutes=30), end)
                segments.append((cursor, stop, BREAK, 1.0))
                cursor, took_break = stop, True
                continue
            # Whole milliseconds: readers such as JavaScript keep no finer precision.
            run = timedelta(milliseconds=round(rng.expovariate(1 / 55) * 60000))
            run = max(run, timedelta(minutes=5))
            stop_at = min(cursor + run, end)
            if not took_break and stop_at > break_at:
                stop_at = max(break_at, cursor + timedelta(minutes=1))
            # Some runs are slower than ideal (minor stops, reduced speed).
            speed = rng.choice([1.0, 0.97, 0.93, 0.85, 0.75])
            segments.append((cursor, stop_at, RUNNING, speed))
            cursor = stop_at
            if cursor >= end:
                break
            state = rng.choices([SHORTAGE, FAILURE], weights=[3, 2])[0]
            minutes = rng.randint(4, 20) if state == SHORTAGE else rng.randint(8, 45)
            stop = min(cursor + timedelta(minutes=minutes), end)
            segments.append((cursor, stop, state, 1.0))
            cursor = stop
        segments.append((end, end, IDLE, 1.0))
    reject_rate = rng.uniform(0.01, 0.05)
    _produce(
        plan,
        segments,
        lambda speed: machine.ideal_cycle_seconds / speed,
        lambda: rng.random() < reject_rate,
    )
    # Back-to-back shifts: keep only the last state written at any instant.
    by_time: dict[datetime, int] = {}
    for at, state in plan.states:
        by_time[at] = state
    plan.states = sorted(by_time.items())
    if machine.comm_loss and rng.random() < 0.35:
        first = next(_shift_windows(machine, day, tz))[0]
        at = first + timedelta(minutes=rng.randint(60, 400))
        plan.comm_loss.append((at, at + timedelta(minutes=rng.randint(5, 15))))
    return plan


@lru_cache(maxsize=4096)
def day_plan(machine: Machine, day: date, tz_name: str) -> DayPlan:
    tz = ZoneInfo(tz_name)
    if machine.style == "reference":
        return _reference_day(machine, day, tz)
    return _random_day(machine, day, tz)


@lru_cache(maxsize=4096)
def _counts_before(machine: Machine, day: date, tz_name: str) -> tuple[int, int]:
    """Lifetime (total, reject) counter values at local midnight starting `day`."""
    total = rejects = 0
    d = EPOCH
    while d < day:
        plan = day_plan(machine, d, tz_name)
        total += len(plan.parts)
        rejects += sum(1 for _, rejected in plan.parts if rejected)
        d += timedelta(days=1)
    return total, rejects


@dataclass(frozen=True)
class Point:
    tag: str
    at: datetime
    value: float | int | None
    quality: int = GOOD


def tags(machine: Machine) -> dict[str, str]:
    return {
        "state": f"{machine.key}.State",
        "total": f"{machine.key}.TotalCount",
        "rejects": f"{machine.key}.RejectCount",
    }


def points(
    machine: Machine, start: datetime, end: datetime, tz_name: str, baseline: bool = True
) -> list[Point]:
    """Every reading the machine reports in [start, end).

    With baseline=True (history backfill), the readings start with the values
    in force at `start`, so a reader always has a starting state and counter
    value; events exactly at `start` are covered by that baseline. Live writing
    uses baseline=False, so consecutive [start, end) chunks never repeat a point.
    """
    tz = ZoneInfo(tz_name)
    names = tags(machine)
    out: list[Point] = []
    day = start.astimezone(tz).date()
    last_day = end.astimezone(tz).date()
    first = True
    while day <= last_day:
        plan = day_plan(machine, day, tz_name)
        total, rejects = _counts_before(machine, day, tz_name)
        if machine.counter_reset_at:
            # The total counter restarts daily; before today's reset it holds
            # the parts made after yesterday's reset.
            total = _since_reset(machine, day - timedelta(days=1), tz_name)
        reset_at = _at(day, machine.counter_reset_at, tz) if machine.counter_reset_at else None
        events: list[tuple[datetime, int, str, float | int | None, int]] = []
        lost = plan.comm_loss
        for at, state in plan.states:
            # While the link is down, state changes are not seen until it returns.
            if not any(a <= at < b for a, b in lost):
                events.append((at, 0, names["state"], state, GOOD))
        for lost_from, lost_to in plan.comm_loss:
            events.append((lost_from, 1, names["state"], None, BAD))
            events.append((lost_to, 1, names["state"], _state_at(plan, lost_to), GOOD))
        if reset_at:
            events.append((reset_at, 2, names["total"], "reset", GOOD))
        for at, rejected in plan.parts:
            events.append((at, 3, "part", rejected, GOOD))
        events.sort(key=lambda event: (event[0], event[1]))

        if first and baseline:
            # Values in force at the start, so a reader always has a baseline.
            t, r = total, rejects
            for at, _, tag, value, _ in events:
                if at >= start:
                    break
                if tag == "part":
                    t, r = t + 1, r + (1 if value else 0)
                elif value == "reset":
                    t = 0
            out += [
                Point(names["state"], start, _state_at(plan, start)),
                Point(names["total"], start, t),
                Point(names["rejects"], start, r),
            ]
            first = False

        for at, _, tag, value, quality in events:
            if tag == "part":
                total += 1
                if value:
                    rejects += 1
            elif value == "reset":
                total = 0
            if not ((start < at if baseline else start <= at) and at < end):
                continue
            if tag == "part":
                out.append(Point(names["total"], at, total))
                if value:
                    out.append(Point(names["rejects"], at, rejects))
            elif value == "reset":
                out.append(Point(names["total"], at, 0))
            else:
                out.append(Point(tag, at, value, quality))
        day += timedelta(days=1)
    out.sort(key=lambda point: point.at)
    return out


def _state_at(plan: DayPlan, at: datetime) -> int:
    current = IDLE
    for when, state in plan.states:
        if when > at:
            break
        current = state
    return current


def _since_reset(machine: Machine, day: date, tz_name: str) -> int:
    tz = ZoneInfo(tz_name)
    reset_at = _at(day, machine.counter_reset_at, tz)
    return sum(1 for at, _ in day_plan(machine, day, tz_name).parts if at >= reset_at)


def expected(machine: Machine, day: date, tz_name: str, until: datetime | None = None) -> dict:
    """Ground-truth OEE for one production day (from the first shift start), from the plan itself."""
    tz = ZoneInfo(tz_name)
    plan = day_plan(machine, day, tz_name)
    window_start = _at(day, machine.shifts[0][0], tz)
    window_end = window_start + timedelta(days=1)
    if until is not None:
        window_end = min(window_end, until)
    shifts = [
        (max(s, window_start), min(e, window_end))
        for s, e in _shift_windows(machine, day, tz)
        if min(e, window_end) > max(s, window_start)
    ]

    def inside(at: datetime) -> bool:
        return any(s <= at <= e for s, e in shifts)

    planned = run = 0.0
    timeline = plan.states + [(window_end, IDLE)]
    for (at, state), (next_at, _) in zip(timeline, timeline[1:]):
        for s, e in shifts:
            overlap = (min(next_at, e) - max(at, s)).total_seconds()
            if overlap <= 0 or state == BREAK:
                continue
            planned += overlap
            if state == RUNNING:
                run += overlap
    made = [(at, rejected) for at, rejected in plan.parts if inside(at)]
    total = len(made)
    good = sum(1 for _, rejected in made if not rejected)
    unknown = sum(
        max(0.0, (min(b, window_end) - max(a, window_start)).total_seconds()) for a, b in plan.comm_loss
    )
    a = run / planned if planned else None
    p = machine.ideal_cycle_seconds * total / run if run else None
    q = good / total if total else None
    return {
        "machine": machine.key,
        "day": day.isoformat(),
        "plannedSeconds": planned,
        "runSeconds": run,
        "totalCount": total,
        "goodCount": good,
        "stateUnknownSeconds": unknown,
        "availability": None if a is None else a * 100,
        "performance": None if p is None else p * 100,
        "quality": None if q is None else q * 100,
        "oee": None if None in (a, p, q) or unknown else a * p * q * 100,
    }


def mapping(tz_name: str, dataset: str) -> dict:
    """Signals-mode configuration for the OEE application, one entry per machine."""
    machines = []
    for machine in MACHINES:
        names = tags(machine)
        element = lambda tag: f"urn:historian:i3x:tag:{dataset}:{tag}"  # noqa: E731
        machines.append({
            "id": machine.key,
            "displayName": machine.display_name,
            "timeZone": tz_name,
            "dayStart": machine.shifts[0][0],
            "mode": "signals",
            "signals": {
                "state": {
                    "elementId": element(names["state"]),
                    "runningValues": RUNNING_VALUES,
                    "plannedStopValues": PLANNED_STOP_VALUES,
                },
                "totalCount": {"elementId": element(names["total"]), "kind": "counter"},
                "rejectCount": {"elementId": element(names["rejects"]), "kind": "counter"},
                "idealCycleSeconds": machine.ideal_cycle_seconds,
                "shifts": [{"start": s, "end": e} for s, e in machine.shifts],
            },
        })
    return {"version": 1, "machines": machines}
