# Stage 1.1 steering review

[Start on Colossus](README.md#start-on-colossus) · [Thinker checklist](README.md#thinker-checklist) · [Export fields](STAGE-1.md#reading-the-export)

## What the first LAN runs showed

On [Stage 1](https://github.com/Arnbargler/SimIsland/commit/57a900d14313028093578dc3ec88ded1b0256931), Colossus held 60 Hz with zero late ticks in both runs. Thinker averaged 59.98 and 59.99 FPS in one 1504 × 914 browser. All 560 original checkpoints matched on Node v22.22.1. The passage was still losing individual shapes. In the last 8,000 ticks, #639 travelled 664 m along the divider and ended 3.65 m farther from its target.

## What changed

[Stage 1.1 code and tests](https://github.com/Arnbargler/SimIsland/commit/768cb30887c58bf0e884da62f25afb8c1fabe07f) use the same arenas, destinations, planner, 60 Hz clock and swept collision tests.

- Steering combines direction to the next waypoint with nearby traffic and the last accepted step. Shapes respond less to traffic going their way or pressing from behind. They retain a forward preference when a direct step fits and back up slowly when yielding.
- A clear preferred step wins. When blocked, the simulation scores alternative headings relative to the route. It considers a projected speed, half that speed and standing still. A sidestep must preserve a clear segment to the next waypoint.
- Two neighbours making conflicting final approaches can keep stepping away from each other. The one closer to its own goal now gives less ground. Stable ID breaks equal-distance ties. Both still have to fit, and neither reserves the destination.
- A redirect clears the old heading. State digests include the accepted displacement because it affects the next tick. The v2 recording format and performance fields are unchanged. Use the original build for old recordings.

Wait counters only measure behaviour. No timeout moves a shape or completes a journey. A queue can remain blocked indefinitely.

## Same scenarios, new runs

Both comparisons use 1,000 shapes, seed 42, no redirects and the exact durations of the two Thinker exports. The Stage 1.1 columns are headless results on the development machine. Each build verifies its own checkpoints.

| Measure | Open 1 | Open 1.1 | Passage 1 | Passage 1.1 |
|---|---:|---:|---:|---:|
| Stop tick | 18,544 | 18,544 | 14,854 | 14,854 |
| Completed trips | 40,222 | 44,724 | 5,722 | 5,921 |
| Shapes completing a trip | 1,000 | 1,000 | 998 | 1,000 |
| Longest recorded wait | 19.60 s | 5.95 s | 139.75 s | 27.93 s |
| Sharp reversals | 48,331 | 2,806 | 191,275 | 644 |
| Longest streak of sharp reversals | 605 | 2 | 998 | 1 |
| Most distance travelled without progress | 65.57 m | 14.40 m | 664.47 m | 19.94 m |

A sharp reversal means two consecutive steps of at least 2 cm with a change of direction of 150° or more on the same leg. Progress requires getting at least 2 cm closer than the previous best distance to that waypoint. Waiting can include small movements. These definitions let us distinguish jitter from a stationary queue.

In the passage, #639 finished its first trip at tick 2,195 and #328 at tick 2,963. They finished six and five trips respectively. Every shape completed at least four. The longest wait belonged to #559. A separate check of every step in both layouts found no speed, boundary, wall or swept disc violations.

## Development machine checks

All 21 quick tests and both long tests passed after a clean install. The new runs reproduced all 560 checkpoints. Additional 14,854-tick passage runs with seeds 6, 10, 13, 43 and 123 each recorded 1,000 distinct arrivals. Their longest waits ranged from 14.9 to 25.8 seconds.

With `BENCH_SECONDS=8 npm run benchmark`, two and four loopback clients observed 59.71–60.00 simulation Hz and 29.85–30.00 updates/s across the two layouts. There were 2–7 late ticks per run and zero missing snapshots. All four recordings matched and detected a changed destination at the command tick. These short runs measure delivery and include a redirect. Use the longer runs above for journey counts.

Chromium with software rendering exercised both layouts, selection, overlays, pause, redirect, step, export and reconnect. Both downloads verified, as did the original Stage 0 sample. Real display performance and server timing on Thinker and Colossus need a fresh LAN run.

## Reproduce the checks

Run `npm ci` on Node v22.22.1, then use the following commands from the repository root.

| Command | Checks |
|---|---|
| `npm test` | Quick suite including a clear step along a wall, competing goals, a redirect, a fully blocked pair, clearance, network controls and replay |
| `npm run test:steering` | Recreate the two full seed-42 runs, measure progress and reversals, then replay the new captures through all 311 and 249 checkpoints |
| `npm run benchmark` | Two and four local clients on each layout, with an explicit redirect and a deliberately altered replay |

The long tests use thresholds for these two scenarios only. Other seeds and user commands can produce real jams. Before starting Stage 2, repeat the [Thinker checklist](README.md#thinker-checklist) and inspect any sustained oscillation. Multi-browser LAN performance is still open for review.
