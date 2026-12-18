# OEE reference machine simulator

Writes realistic machine signals into a Timebase Historian, so the OEE app can be tested end to end through i3X with known answers. It is independent of the app: it only produces raw signals (machine state, cumulative part and reject counters). The app calculates OEE from them on its own, and `expected` prints what it should show.

| Machine | Shifts | Ideal cycle | What happens |
| --- | --- | --- | --- |
| Line 1 (reference) | 06:00–14:00 | 60 s | The reference scenario every day: planned 480 min, run 420, 400 parts, 20 rejects, so A 87.50 %, P 95.24 %, Q 95.00 %, OEE 79.17 %. A mechanical failure at 08:00 and a material shortage at 11:00 (30 min each). Total counter resets daily at 10:00:30. |
| Line 2 | 06:00–14:00, 14:00–22:00 | 45 s | Seeded random days: changeovers, planned breaks, material shortages, mechanical failures, slower-than-ideal running, 1–5 % rejects. |
| Line 3 | 06:00–14:00, 14:00–22:00 | 30 s | Like Line 2, plus a counter reset at 14:00:30 and, on about a third of days, a 5–15 minute communication drop on the state tag (the app should show those days as incomplete). |

Every machine and day is generated from a fixed seed, so backfilled history and live data always agree, and the same date always produces the same day.

Tags, in dataset `OEEReference`: `Line1.State`, `Line1.TotalCount`, `Line1.RejectCount`, and the same for Line2 and Line3. State values: 0 Idle, 20 Running, 21 Material shortage, 22 Mechanical failure, 23 Changeover, 30 Planned break (a planned stop).

## Setup

Python 3.10 or later:

```powershell
cd simulator
pip install -r requirements.txt
```

In Pulse, add a client for the simulator: **Clients → Add client**, Client Id `OEE Simulator`, grant type `client_credentials`, scope `openid`, audience `Historian`. Copy its secret, then in the PowerShell window you will run the simulator from:

```powershell
$env:OEE_SIM_CLIENT_SECRET = "<the secret>"
```

The simulator trusts certificates installed in Windows (through `truststore`), so the Pulse certificate authority you already installed is enough.

## Run

```powershell
python -m oee_simulator backfill --days 7     # create the dataset and write 7 days of history
python -m oee_simulator live                  # keep writing production as it happens (Ctrl+C to stop)
python -m oee_simulator mapping --out mapping.json
python -m oee_simulator expected --days 7     # the OEE the app should show, per machine and day
python -m oee_simulator verify                # read today back through i3X and compare with what was written
```

Paste `mapping.json` into the app's machine mappings, connect to the Historian's i3X API, and compare the dashboard with `expected`.

`live` continues from the newest stored point, so after a pause it first catches up the missing time in order, then keeps going.

## Why the dataset must be fresh

Timebase stores a point older than a tag's newest stored point as late data, with quality 193, and its i3X API reports any quality other than 192 as Bad. The app treats Bad readings as unknown. So the simulator writes every tag strictly in time order into its own dataset, and `backfill` refuses to write into an existing dataset. `backfill --reset` deletes the `OEEReference` dataset and everything in it, then starts again.

Tag types are `System.Int32` (state) and `System.Int64` (counters). Do not use `System.Integer`: Timebase's REST docs show it in an example, but it is not a real type name, and tags declared with it store values inconsistently and lose readings.

## Options

`--historian` (default `https://localhost:4512`), `--pulse` (default `https://localhost:4542`), `--client-id` (default `OEE Simulator`; pass an empty value to send no token), `--dataset` (default `OEEReference`), `--tz` (default `America/Phoenix`; must match the app mapping, which `mapping` writes with the same value).

## Tests

```powershell
pip install pytest
python -m pytest
```

The generator was also cross-checked against the app's own calculation: 30 days of output for all three machines, read through an i3X-shaped history, give the same planned time, run time, counts and OEE in the app as `expected` prints.
