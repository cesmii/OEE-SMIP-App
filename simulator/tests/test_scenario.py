from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from oee_simulator import scenario
from oee_simulator.scenario import BAD, MACHINES, day_plan, expected, points, tags

TZ = "America/Phoenix"
LINE1, LINE2, LINE3 = MACHINES
DAY = date(2026, 12, 17)


def local(day: date, hhmm: str) -> datetime:
    return datetime.combine(day, datetime.strptime(hhmm, "%H:%M").time(), ZoneInfo(TZ))


def test_line1_is_the_reference_scenario_every_day():
    for day in (DAY, DAY + timedelta(days=1), date(2026, 3, 8)):
        result = expected(LINE1, day, TZ)
        assert result["plannedSeconds"] == 480 * 60
        assert result["runSeconds"] == 420 * 60
        assert result["totalCount"] == 400
        assert result["goodCount"] == 380
        assert result["availability"] == pytest.approx(87.5)
        assert result["performance"] == pytest.approx(95.238095, abs=1e-5)
        assert result["quality"] == pytest.approx(95.0)
        assert result["oee"] == pytest.approx(79.166667, abs=1e-5)


def test_line1_last_part_lands_exactly_at_shift_end():
    plan = day_plan(LINE1, DAY, TZ)
    assert plan.parts[-1][0] == local(DAY, "14:00")


def test_plans_are_deterministic():
    assert day_plan(LINE2, DAY, TZ).parts == scenario._random_day(LINE2, DAY, ZoneInfo(TZ)).parts


def counter_values(pts, tag):
    return [p.value for p in pts if p.tag == tag]


def test_line2_counter_never_drops_so_it_never_looks_like_a_reset():
    start = local(DAY - timedelta(days=3), "00:00")
    pts = points(LINE2, start, local(DAY, "23:59"), TZ)
    values = counter_values(pts, tags(LINE2)["total"])
    assert len(values) > 1000
    assert all(b >= a for a, b in zip(values, values[1:]))


def test_line1_total_counter_resets_once_a_day_after_10():
    pts = points(LINE1, local(DAY, "00:00"), local(DAY + timedelta(days=1), "00:00"), TZ)
    total = [p for p in pts if p.tag == tags(LINE1)["total"]]
    drops = [b.at for a, b in zip(total, total[1:]) if b.value < a.value]
    assert drops == [local(DAY, "10:00") + timedelta(seconds=30)]


def test_points_are_written_in_time_order_for_every_tag():
    for machine in MACHINES:
        pts = points(machine, local(DAY - timedelta(days=2), "00:00"), local(DAY, "18:00"), TZ)
        for tag in tags(machine).values():
            stamps = [p.at for p in pts if p.tag == tag]
            assert stamps == sorted(stamps)
            assert len(stamps) == len(set(stamps)), f"duplicate timestamps on {tag}"


def test_live_chunks_add_up_to_exactly_the_backfill():
    start, end = local(DAY, "05:00"), local(DAY, "16:00")
    whole = points(LINE2, start, end, TZ)
    chunks = points(LINE2, start, local(DAY, "09:17"), TZ)
    cursor = local(DAY, "09:17")
    while cursor < end:
        nxt = min(cursor + timedelta(minutes=37), end)
        chunks += points(LINE2, cursor, nxt, TZ, baseline=False)
        cursor = nxt
    key = lambda p: (p.at, p.tag)  # noqa: E731
    assert sorted(chunks, key=key) == sorted(whole, key=key)


def test_backfill_starts_with_a_baseline_for_every_tag():
    start = local(DAY, "07:00")
    pts = points(LINE1, start, local(DAY, "08:00"), TZ)
    first = {p.tag: p for p in reversed(pts) if p.at == start}
    assert set(first) == set(tags(LINE1).values())
    assert first[tags(LINE1)["state"]].value == scenario.RUNNING


def test_comm_loss_hides_the_state_and_then_restores_it():
    day = next(
        DAY - timedelta(days=i) for i in range(60) if day_plan(LINE3, DAY - timedelta(days=i), TZ).comm_loss
    )
    lost_from, lost_to = day_plan(LINE3, day, TZ).comm_loss[0]
    pts = points(LINE3, local(day, "00:00"), local(day + timedelta(days=1), "00:00"), TZ)
    state = [p for p in pts if p.tag == tags(LINE3)["state"]]
    bad = [p for p in state if p.quality == BAD]
    assert [p.at for p in bad] == [lost_from]
    assert not any(lost_from < p.at < lost_to for p in state)
    assert any(p.at == lost_to and p.quality == 192 for p in state)
    assert expected(LINE3, day, TZ)["oee"] is None


def test_mapping_matches_the_app_contract():
    config = scenario.mapping(TZ, "OEEReference")
    line1 = config["machines"][0]
    assert line1["mode"] == "signals"
    assert line1["signals"]["state"]["elementId"] == "urn:historian:i3x:tag:OEEReference:Line1.State"
    assert line1["signals"]["state"]["runningValues"] == [20]
    assert line1["signals"]["rejectCount"]["kind"] == "counter"
