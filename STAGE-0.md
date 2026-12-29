# Stage 0 handoff

**Ready for LAN review.** [Start the server on Colossus](README.md#start-on-colossus) and [open the browser on Thinker](README.md#thinker-checklist). The server's Git revision and Node version appear in the footer and in each recording.

## What passed

- A clean install with `npm ci`, a strict TypeScript build and all eight automated tests on Linux with Node v24.24.0.
- Two WebSocket clients saw the same position at the same tick after a delayed navigation result. An invalid destination was rejected.
- The default trip covered 24.49 m in 294 fixed steps. The sphere cleared the obstacle and stopped at the destination.
- The Chromium test completed a crossing, started the return trip, redirected mid-trip, exported a replay and reloaded the page. Offline verification ran after server shutdown. The three-command recording matched all 16 checkpoints through tick 714. Changing only the first destination produced a mismatch at tick 72, the tick of that command.

## Local measurements

These are single runs on the development machine with one loopback WebSocket client. Both runs used seed 42, accepted the move at tick 7 and verified all seven checkpoints through tick 300. No snapshots were missing or out of order. The delayed run spent longer at the route boundary and caught up by executing the outstanding steps.

| Measure | Normal | Added 100 ms navigation delay |
|---|---:|---:|
| Simulation over trip | 59.994 Hz | 60.002 Hz |
| Published in final measurement window | 30.48 Hz | 29.52 Hz |
| Received over trip | 29.997 Hz | 30.001 Hz |
| Longest interval between deliveries | 92.63 ms | 119.35 ms |
| World generation | 0.055 ms | 0.058 ms |
| Navigation round trip | 0.59 ms | 100.94 ms |
| Late ticks | 3 | 10 |
| Step mean in final window | 0.404 ms | 0.089 ms |
| Step p95 in final window | 1.949 ms | 0.180 ms |
| Step p99 in final window | 10.195 ms | 0.496 ms |

The step samples cover the last completed window of about one second. The initial route wait is measured separately. The averages conceal occasional delivery gaps, so compare the longest gap and late ticks when repeating the test.

The headless Chromium test used **software rendering** at 1920 × 1080. It showed 10 FPS during the crossing and 16 FPS after arrival. The 60 FPS target still needs a hardware-accelerated Thinker measurement. Colossus and live LAN performance also remain unmeasured.

## Limitations and next review

The live simulation accepts at most one move per tick. It waits for the required navigation result at the boundary. The route planner handles one rectangle, with conservative clearance at corners. The server holds the run in memory and starts fresh after restart. The offline tool checks recorded commands and state digests without displaying a movie.

Before stage 1, check movement and display timing in Thinker's browser, then verify the exported replay on Colossus. If a trip looks wrong, export it before restarting the server. Retain the build and Node version alongside the JSON. The next proposed experiment is 1,000 selectable moving shapes, with open and crowded fixtures.
