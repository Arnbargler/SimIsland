# Stage 1 handoff

This is the original movement baseline. See [Stage 1.1](STAGE-1.1.md) for the initial LAN findings and [Stage 1.2](STAGE-1.2.md) for crossing traffic and route repairs.

[Start on Colossus](README.md#start-on-colossus) · [Test in Thinker's browser](README.md#thinker-checklist) · [Verify a replay](README.md#verify-a-replay-on-colossus)

## What changed

The simulation starts with 1,000 moving shapes at seed 42. Each has a stable ID, its own speed and deterministic destinations. Both layouts use the same 60 Hz movement engine. Open space tests freedom of movement. Crowded passage sends traffic both ways through a 14 m opening in a 4 cm divider. A shape earns a trip only on arrival. A new goal starts another trip immediately.

Generation builds the layout and initial placements. Navigation plans initial routes in a batch and handles explicit redirects. A redirect takes effect on a fixed tick, which waits for the matching worker result if necessary. Autonomous trips use the same pure planner inside the simulation. A spatial grid limits neighbour searches. Swept tests check the whole step against expanded walls and moving neighbours. The simulation rotates priority by tick, stores movement in typed arrays and owns all writes. Genuine queues may persist.

Networking publishes a 12-byte header and 10 bytes per shape every other tick. A 1,000-shape snapshot occupies 10,012 bytes. The browser interpolates positions and draws instanced geometry. It receives separate route details for its own selection. Pause and step affect all clients. A paused redirect is pending until a step or resume commits it. An export contains only committed commands. Starting a new run discards pending commands and the current recording.

## Reading the export

| JSON field | Meaning |
|---|---|
| `scenario`, `revision`, `hz`, `stopTick` | Layout, population, seed, world identity, physical rate and end of the run |
| `commands`, `checks` | Accepted redirects and state digests at tick zero, every accepted command, every second of simulation and the stop tick |
| `inspection.selected` | Selected ID, position, remaining route, trips, wait in ticks and current blocker |
| `inspection.longestWaits` | Up to ten longest active waits at export, including the shape or wall currently impeding progress |
| `performance.server` | Step rate, publication rate, mean/p95/p99 and maximum step time, late ticks, peak lag, worker waits, queue depth, process memory, clients, trip counts, unique arrivals and blockages |
| `performance.client` | Exporting browser's viewport, pixel ratio, displayed FPS, frame times, received updates, bytes, delivery gaps, visibility and pause flags |

Each side retains up to 300 recent samples at roughly one-second intervals. `latest` uses the last completed timing window when available. The server refreshes counters at export. `partial` includes the unfinished window, which can be very short. Use the sample ticks to align the two clocks. The browser samples only its own connection, starting when it joined. Intentional pauses and hidden tabs can lower rates. The loopback benchmark has no renderer and omits the browser report.

Recording starts at world creation. The verifier reconstructs logical steps without real-time pacing, any live worker delay or browser input. Changing performance data, overlays or selection cannot change a digest. The selected shape and route can help diagnose an incident without first replaying the entire world. Keep private exports out of Git.

## Checks on the development machine

All 17 tests passed from a clean install on Linux with Node v22.22.1. Coverage includes independent all-pairs clearance checks at one-second intervals, head-on motion, thin-wall and grazing tests, deterministic replay, altered commands, paused steps, stale run IDs and two clients sharing the same world.

The table records one 18-second loopback run per configuration with one redirect. The mean and p99 are step costs in the final completed server window. The longest gap is across all clients in the run. Each client received about 30 updates/s and 299–303 KiB/s. No snapshot was missing or out of order. Each recording matched and detected an intentionally changed destination at the command tick.

| Layout | Clients | Observed simulation Hz | Mean / p99 ms | Late ticks | Longest gap ms | Trips |
|---|---:|---:|---:|---:|---:|---:|
| Open | 2 | 60.01 | 1.18 / 16.51 | 11 | 76.14 | 2,010 |
| Open | 4 | 60.01 | 0.73 / 2.34 | 5 | 78.58 | 2,004 |
| Passage | 2 | 60.00 | 1.37 / 2.44 | 11 | 84.12 | 87 |
| Passage | 4 | 60.00 | 1.83 / 13.73 | 6 | 91.81 | 92 |

Separate five-minute headless runs used 1,000 shapes, seed 42 and no redirects. Both reproduced all 301 checkpoints through tick 18,000. Open space completed 39,032 trips with all 1,000 shapes arriving at least once. The passage completed 6,990 trips with 998 distinct arrivals. IDs 328 and 639 had yet to finish their first trip. Shape 578 had completed three trips and was impeded near the divider for 11,531 ticks, about 192 seconds, at export.

**Known limit.** A crowd can keep flowing while individual shapes remain trapped near the divider. Inspect the longest wait with Collision enabled. Blocked counts include shapes making small avoidance movements without meaningful progress toward their next waypoint. The reported blocker is the current constraint or a nearby shape involved in avoidance. A long wait never triggers forced relocation.

The Chromium smoke test exercised both layouts, selection, overlays, redirecting ID 1,000 while paused, stepping, exporting and reconnecting. Both browser downloads verified offline. The Stage 0 sample also matched all 57 checkpoints. The test used software rendering and loopback. Actual Thinker FPS and Colossus LAN performance remain to be measured before the next stage.
