# Stage 2.4.1 · Walking around stopped vehicles

## Try it on Thinker

1. [Restart Colossus](README.md#start-on-colossus), refresh Thinker with **Ctrl+Shift+R** and check for **Stage 2.4.1**.
2. Press **E → Load map** and select the earlier island replay. Choose **Apply & restart**. Open **Mixed traffic**, select **Current island**, set seed **42**, **1,000** walkers, both directions, a mixed fleet and **40 km/h**.
3. For the closest comparison to the original incident, set **12 vehicles** and uncheck **Use connecting roads**. Click **Start new run**. Then try **24** or **48** vehicles with connecting roads enabled.
4. Press **J** to watch the north junction. Crosswalk 4 is just east of the centre road. Watch both sides of a vehicle that has stopped partway across. A walker can move sideways, step back, or pass around the other end.
5. Use **B** for progress, select a car or walker to inspect its blocker, and export a replay if a queue persists. Recordings include the map, route mode, seed, current waits and performance. A long wait can still be genuine.

## What happened at Crosswalk 4

In the Stage 2.3.2 recording the first 16 minutes looked healthy. At 27:02, pickup #3 stopped for pedestrian #393 after allowing three people to cross and inching forward. The walker tried to pass a group and chose a point 32 cm inside the front bumper. By 27:30, #888 and #912 also had detours inside the pickup.

Every driver was stationary from tick 111,514. At tick 136,965, 579 walkers were stalled. Of those, 57 had an active temporary target inside a stopped vehicle. The simulation continued running and no bodies overlapped.

## What changed

- The walking planner checks the proposed legs around a group against actual vehicle footprints. It also checks existing detours as traffic moves. A blocked detour can be discarded without changing the intended destination or awarding a trip.
- A gap can also close when someone walks into it. Walkers use the same snapshot of their neighbours to choose a new bypass or drop an occupied temporary target. A guide around a door frame stays in place if a straight return to the original route would hit the wall.
- Walkers can steer around either end of a stationary vehicle, including on bends. The local steering calculation uses the vehicle's current orientation. A second row of stopped cars can require a second manoeuvre.
- Drivers still stop at occupied crossings, let three distinct people clear the road and inch forward at up to 1 m/s when safe. The driver brakes again if someone is in the way. An empty crossing releases the driver immediately.
- Physical sweeps, personal space, walls and walking speed still apply. No timer clears a queue. An emergency stop, an impact and an overlap are separate diagnostics.

## Repeat the tests

Use Node.js 22 or later. Keep the replay outside the checkout. The commands below run sequentially. Each long test covers 216,000 ticks at 60 Hz.

```bash
npm test
export SIMISLAND_REPLAY="$HOME/Downloads/simisland-mixed-42-tick-136965.json"
npm run replay -- "$SIMISLAND_REPLAY"
npm run test:mixed
for n in 12 24 48
do
  MIXED_VEHICLES="$n" npm run test:soak
done
```

**Replay** verifies the historical behaviour, including the jam. **Load map** and the tests use the supplied island with current steering. The command-line tests read the seed from the recording. The editor uses the scenario seed. Without `SIMISLAND_REPLAY`, the tests use Road lab and seed 42.

[Focused cases](test/bumper.test.ts) reproduce the three pedestrians at tick 99,000, a blocked crowd bypass, a flank, a bend and two facing pickups. They also cover a gap filling, a blocked final destination and two people passing a door jamb. [Mixed checks](test/mixed.ts) independently measure separation and occupied entries, verify playback and exercise 480 approaches to stopped vehicles across all five profiles.

[The long test](test/soak.ts) defaults to one hour. Up to 12 vehicles use the original loop and larger fleets use connecting roads. Override with `MIXED_NETWORK=0` or `1`, `MIXED_SECONDS` and optionally a new output path in `MIXED_OUTPUT`. The test checks active detour targets against stopped bodies every simulated second and at the input recording's endpoint. It reports progress each minute, per-driver waits and the longest continuous fleet standstill. Its five-minute standstill assertion is a test failure only. It never alters a running simulation.

## Validation

The earlier recording reproduced all 2,284 checkpoints through tick 136,965. Browser checks loaded the map, started both route modes, followed actors, switched junction cameras, paused, stepped and exported fresh recordings. Both exports verified.

On the supplied island, the three-minute 24-vehicle test checked 203 entries at marked crossings. All 61 entries with someone still on the crossing followed a stop and three departures. The minimum independently measured gap between a vehicle and a walker was 12.4 cm. No impacts, overlaps or safety stops occurred. All 181 checkpoints matched. The 480 isolated approaches to stationary vehicles completed in at most 716 ticks (about 11.93 seconds).

### Same island at tick 136,965

Both runs used the five-road, 22-lot island, seed 42, 1,000 walkers, 12 vehicles on the original single loop, both directions, mixed vehicle profiles and a 40 km/h limit. The second column comes from the historical export. The last column comes from running the scenario from tick zero with the new steering.

| At 38 minutes and 2.75 seconds | Stage 2.3.2 | Stage 2.4.1 |
|---|---:|---:|
| Vehicles moving | 0 | 12 |
| Vehicle checkpoints | 540 | 736 |
| Lot arrivals | 9,071 | 9,798 |
| Pedestrians currently stalled | 579 | 9 |
| Longest current pedestrian stall | 676.33 s | 21.35 s |
| Active detour targets inside stopped vehicles | 57 | 0 |

### One simulated hour per fleet

Each run started at tick zero with the same map, seed and pedestrian population and ended at tick 216,000. The single loop tests the original failure. Connected routes also exercise junction priority and blocked exits. Only the 24- and 48-vehicle columns isolate the effect of increasing the fleet while holding the route mode constant.

| Measurement | 12 · single loop | 24 · connected | 48 · connected |
|---|---:|---:|---:|
| Vehicle checkpoints | 1,135 | 1,625 | 2,107 |
| Fewest checkpoints by one driver | 92 | 58 | 37 |
| Junctions cleared, including corners | Untracked | 1,627 | 2,108 |
| Vehicles moving at the end | 12 | 16 | 28 |
| Longest driver wait | 54.32 s | 139.87 s | 203.72 s |
| Lot arrivals | 15,658 | 15,464 | 15,304 |
| Walkers stalled at the end | 12 | 4 | 27 |
| Longest pedestrian stall during the hour | 57.57 s | 57.80 s | 78.87 s |
| Minimum pedestrian clearance at a tick boundary | 19.0 cm | 5.6 cm | 4.1 cm |
| Highest sampled count of detour targets inside stopped vehicles | 0 | 0 | 0 |

An independent replay of the new 12-vehicle hour matched all 3,601 checkpoints. All three fleets had at least one vehicle moving on every tick. No run recorded an impact, overlap or safety stop. Individual queues remained possible. With 48 vehicles, fire engine #45 waited more than three minutes at one point and later continued. The 4.1 cm minimum gap is a close pass worth watching. These tests measure simulated movement. Rendering speed and network timing depend on the machines running the server and browser.
