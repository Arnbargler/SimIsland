# Stage 2.0.1 · Keep the second crossing moving

The original two-street district completed **27,814 trips** by tick 89,891. With the same map, seed and population, the new build completed **95,342**. Every walker finished a trip in the final five minutes.

Tested code [b2d8d1e9c81c](https://github.com/Arnbargler/SimIsland/commit/b2d8d1e9c81c9a0ca8f3503cac54dc6c9b007248), release 0.3.1, Node v22.22.1. The documentation commit follows the tested code. [Start on Colossus](README.md#start-on-colossus) and follow the [Thinker checklist](README.md#thinker-checklist).

## Repeat the original test

Choose **E → Crossing test → Apply & restart** with seed 42 and 1,000 shapes. Applying the draft resets the shared run. The preset contains the two streets and 23 lots from the Stage 2.0 recording. The recording itself stays outside Git. The default starter map still has 12 lots.

Watch the crossing on the longer street. In [Stage 2.0](https://github.com/Arnbargler/SimIsland/commit/191150b9a0ed61a57c40cba59f6af71cfa6f6fb0), all 1,000 walkers had arrived somewhere by tick 3,862. The last walker to clear this crossing reached the far side at tick 7,723, just over two minutes in. The cumulative first-arrival counter stayed at 1,000 as the queue grew.

| Seed 42, no redirects, 89,891 ticks at 60 Hz | Stage 2.0 | Stage 2.0.1 |
|---|---:|---:|
| Completed trips | 27,814 | 95,342 |
| Trips per walker, minimum to maximum | 1–121 | 64–128 |
| Completed trips in the final five minutes | 470 | 19,228 |
| Different walkers arriving in the final five minutes | 33 | 1,000 |
| Walkers moving at the final tick | 20 | 997 |
| Longest observed wait | ~1,441 s | 11.42 s |

The new run counted 2,344 complete northbound and 2,347 complete southbound crossings on the longer street. In the last minute alone, 101 went north and 91 went south. The longest interval any walker went without completing a trip was 100.78 s, including travel. The wait counter measures consecutive failure to make progress on the current leg. Click **Longest current wait** to inspect a live example.

## What changed

- [Steering](src/crowd.ts) can follow a kerb, pad or map edge when a desired step runs into it. The walker scores movement parallel to the obstacle alongside the usual headings. Each candidate still has to clear the wall and other walkers throughout the step. If nothing safe helps, the walker can wait.
- [Crossing routes](src/crossings.ts) give each walker a repeatable preference for a position on the right half of the crossing, based on seed and ID. The same calculation works on either street orientation and on open ground around street ends. It uses the geometry of each road. No route depends on a particular lot, road ID or seed.
- Two intermediate targets guide the approach and exit. Walkers can round each turn within 2.5 m when the next segment is clear. The usual 5 m shortcut let them cut diagonally across opposing traffic. If the proposed detour lacks clearance, the original route remains available. An unobstructed manual destination still gets a direct route.
- The simulation, navigation worker and replay use the same preference. Checkpoints include the turning distance. Verify historical island recordings with the build that wrote them.

These are steering preferences. Walkers never reserve a place, change their destination to escape a queue or teleport after a timeout. The test thresholds below have no role in live movement.

## Repeatable checks

Run these commands in a clean checkout on Node 22.

```bash
npm ci
npm test
npm run test:steering
npm run test:district
BENCH_LAYOUT=crossing npm run benchmark
```

All 38 quick tests, four steering scenarios and the [long district test](test/district.ts) passed. The starter district completed 10,928 trips in two minutes. The long test checks the map revision and every step for speed, wall clearance and separation between moving walkers. It also checks each arrival against the exact destination. All 1,500 replay checkpoints matched.

The test counts only complete trips across the lower crosswalk. It requires at least 10 in each direction and 2,000 district trips in each approximately one-minute window, including the slightly shorter first window. Each walker must arrive at least once in the final five minutes and must never go five minutes without an arrival.

Additional headless runs used the same population and duration. These checks measured trips and waits separately from the automated regression.

| Variation | Completed trips | Peak wait |
|---|---:|---:|
| Seed 17 | 95,319 | 10.90 s |
| Seed 43 | 95,273 | 12.40 s |
| Seed 42, both streets north–south | 97,097 | 22.98 s |
| Seed 42, second crossing moved 90 m east | 93,169 | 19.22 s |

## Delivery and browser checks

In local Chromium, loading the preset, undoing, redoing and downloading it reproduced all original placements. Applying the map, pausing, redirecting #1000, stepping, exporting and refreshing worked. The export contained measurements from both ends and verified through tick 446. Chromium used software rendering. Check display performance on Thinker.

The loopback benchmark ran 18 seconds per case with one redirect. Rates below cover the whole observer run. The p99 step cost comes from the last server sample and late ticks accumulate from startup. Both exports matched all 21 checkpoints and the verifier caught the changed destination in each copy.

| Observers | Simulation | Received per observer | Largest gap | Missing updates | Step p99 | Late ticks |
|---|---:|---:|---:|---:|---:|---:|
| 2 | 59.88 Hz | 29.94 Hz | 89.11 ms | 0 | 24.19 ms | 14 |
| 4 | 60.00 Hz | 30.00 Hz | 86.86 ms | 0 | 3.60 ms | 10 |

Local timing varied under load. The two-observer run exceeded the 16.67 ms step budget at p99. Check late ticks and delivery gaps in the Colossus and Thinker export.

## Next review

Let the preset run for about 25 minutes without redirects and export before restarting. Other layouts can still jam. If a queue persists, save that replay with the map and selected walker. Once the LAN test passes, the next proposed step is a plain building with a real entrance and sidewalk-to-interior trips in both orientations.
