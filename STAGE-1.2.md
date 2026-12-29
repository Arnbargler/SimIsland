# Stage 1.2 — Crossing traffic and route repairs

[Start on Colossus](README.md#start-on-colossus) · [Test on Thinker](README.md#thinker-checklist) · [Previous steering results](STAGE-1.1.md)

## The three-click regression

In the [Stage 1.1](https://github.com/Arnbargler/SimIsland/commit/028e1cc461494d06a9eb60591095620b38088583) passage run, shape #1 turned across the oncoming stream. A safe sidestep could put a corner between it and the next waypoint. Steering rejected those steps. Eventually the whole crowd queued up while the server kept running at 60 Hz.

The [steering test](test/steering.ts) starts a new 1,000-shape passage run with seed 42, redirects #1 at the same three ticks and stops at tick 6,145. It uses only the original inputs. The private export stays outside Git.

| Tick | X (m) | Z (m) |
|---:|---:|---:|
| 178 | 11.44 | −1.40 |
| 372 | 52.03 | 12.46 |
| 555 | 2.73 | −42.00 |

| Outcome at 102.42 seconds | Stage 1.1 | Stage 1.2 |
|---|---:|---:|
| First arrival of #1 at the final click | Never reached | Tick 2,327 (38.78 s) |
| Trips completed | 639 | 2,143 |
| Shapes completing a trip | 624 | 1,000 |
| Trips in the last three 10-second intervals | 0 / 0 / 0 | 246 / 265 / 228 |
| Blocked at export | 1,000 | 106 |

A successful run must deliver #1 to the exact coordinates and sustain traffic through the last 30 seconds. The test checks each step against walls and speed limits, sweeps #1 against every neighbour and replays all 107 new checkpoints. Thresholds appear only in the tests. Run `npm run test:steering` for all three scenarios, or just the incident after installing dependencies with `npm ci`.

```bash
npm run build
node --test --test-name-pattern='three redirects' dist/test/steering.js
```

## How yielding works

1. At the start of each tick, advance eligible waypoints and calculate a unit heading for every shape. This gives each neighbour the same view of intended travel even when traffic has stopped.
2. With at least four visible neighbours and a majority crossing its path, a shape favours a step to its right. The absolute cross product must exceed 0.8 for two headings to count as crossing. The rightward preference is twice the forward preference before smoothing and speed limiting. Smaller groups keep ordinary pairwise avoidance.
3. Check the actual step against walls, boundaries and moving discs. If the accepted step hides the next waypoint, find the shortest connection through a visible corner of a wall expanded by the shape radius. Check both legs. When no single corner works, the previous position provides a known way back.
4. Insert that local waypoint ahead of the existing route. Keep the destination. Steering and collision checks apply on every subsequent step. Only reaching the final point completes a trip.

The simulation worker repairs short local legs synchronously. The navigation worker still handles initial routes and redirects. The shared simulation code rebuilds headings on every tick and includes repaired paths in replay digests. The v2 file format and performance fields are unchanged. Verify older captures with the original build and runtime.

No rule depends on the selected ID, a mouse command, the layout or a wait timer. A sealed queue can still remain blocked indefinitely. The [quick tests](test/crowd.test.ts) cover that case, yielding from a standing start and a detour around an offset wall.

## Checks on the development machine

The following headless runs used Node v22.22.1, seed 42 and 1,000 shapes. The two automatic scenarios use the same durations as the [Stage 1.1 comparisons](STAGE-1.1.md).

| Scenario | Ticks | Trips in 1.1 | Trips in 1.2 | Longest wait in 1.2 | Sharp reversals in 1.2 |
|---|---:|---:|---:|---:|---:|
| Open space | 18,544 | 44,724 | 44,403 | 5.00 s | 3,068 |
| Crowded passage | 14,854 | 5,921 | 5,742 | 29.47 s | 635 |

Every shape arrived in both tests. The cost of the extra yielding is visible in these runs. Passage throughput fell 3.0% and the longest distance travelled without progress increased from 19.94 m to 43.67 m. Watch for unnecessarily wide detours on Thinker.

An extended passage run of 136,770 ticks completed 55,736 trips, down 3.5% from 57,757 in Stage 1.1. Every shape completed 45–68 trips. Both waits longer than 30 seconds cleared. One shape (#573) briefly reversed sharply on ten consecutive steps. The longest wait was 33.97 seconds. Separate passage runs with seeds 6, 10, 13, 43 and 123 each had 1,000 distinct arrivals by tick 14,854.

All 23 quick tests and all three steering tests passed after a clean install. The three new captures reproduced 667 checkpoints. All eight subsets of the three commands kept traffic moving. In all four combinations that included the last click, #1 reached it before export. A live WebSocket run with 10 ms of added navigation delay accepted the three commands at their original ticks and reproduced the headless digest. An independent check of the incident, the extended passage run and 11,752 open-space ticks found no speed, boundary, wall or swept disc violations.

The 18-second loopback benchmarks with two and four observers delivered about 60 simulation ticks and 30 updates per second, with no missing snapshots. The server reported 3–55 late ticks per run while other checks were running. All four exports verified and detected an altered command. Two 24-second repeats of the four-observer passage case had 58 and 12 late ticks. All four observers received all 721 snapshots in each repeat.

Software-rendered Chromium exercised the controls, export and reconnect. Both browser downloads verified. Check frame rate and timing on the actual Colossus and Thinker LAN before moving on.
