# Stage 2.4 · Intersections and right of way

## Watch traffic on Thinker

1. [Restart Colossus](README.md#start-on-colossus) and hard-refresh Thinker. The server starts with pedestrians. For a saved island, choose **E → Load map**, select a map or an island replay, then choose **Apply & restart**.
2. Choose **Mixed traffic → Current island**. Start with **24 vehicles**, **1,000 walkers**, seed **42**, a mixed fleet, both directions, 40 km/h and **Use connecting roads** enabled. Choosing **Vehicles** runs the same road test without pedestrians.
3. Press **J** to hold the camera over a junction. Press it again to cycle through the four-way and T junctions. On Road lab the first two views cover the north and south ends of the middle road. Zoom out to see the approaching queues.
4. Click a driver to see the turn, decision and blocker. Click the blocker ID to follow a queue. **V** returns from a walker to the most recently selected driver. **Pause** and **Step** work on both populations. **B** toggles junction and performance stats.
5. For through traffic on both axes, save any custom map first. Choose **Vehicles → Course → Four-way test**, leave **Use connecting roads** on and press **J** after starting. Repeat in **Mixed traffic**. Preset courses replace the active layout for everyone.

The vehicle range is 1–48. The map still needs clear starting room. Long vehicles, a single direction, short links and many stripes reduce capacity. If the fleet does not fit, the server keeps the current simulation running. Vehicle IDs come first. With 24 vehicles the first walker is 25. With 48 it is 49.

## How drivers decide

The network setting distributes drivers over closed routes. It includes the perimeter, smaller blocks and routes through junctions. On the five-road island there are three loops in each direction. The north and south ends of the centre road are dead ends, so cars use the middle section. Four-way test has four blocks and all four approaches to its centre support through traffic and turns. Drivers keep their assigned circuits for the run. Disable **Use connecting roads** to compare against the original single loop.

| Inspector state | What the driver is doing |
|---|---|
| Approaching | Checking the path, pedestrians and space on the exit road. |
| Yielding | Giving way to a conflicting movement. The blocker ID identifies the other driver. |
| Exit blocked | Waiting before the junction because the outgoing lane lacks room for the vehicle and following gap. |
| Committed | Past the last point for a normal stop before the entry. Conflicting drivers wait for the tail to clear. |

The first ready driver to reach braking range goes first. Simultaneous conflicting arrivals favour straight traffic, then right turns, then left turns. Equal movements use the vehicle ID as a repeatable tie-breaker. Drivers can proceed together when their paths are compatible. A car waiting for someone to cross on approach can give another movement a chance to go.

[Crosswalk behaviour](STAGE-2.3.md#who-yields) still applies. Walkers facing a stopped bumper can sidestep around it even when that briefly takes them farther from their destination. They must still fit around nearby people, vehicles and walls. Drivers may stop mid-turn for pedestrians stepping onto the exit crossing. No timer moves an actor or breaks a queue. These are unsignalled junctions. Signals, signed priorities, parking and destination-based driving are future work.

## What to look for in a replay

**Junctions passed** counts completed movements including corners. **Committed**, **Giving way** and **Exit blocked** count current decisions. **Yielding** in the mixed section counts drivers braking for pedestrians. The selected vehicle and the longest waits include the junction decision where applicable. The camera is local. The recording stores the seed, map, fleet size and route mode so the verifier can reconstruct the decisions. A direct replay of a Stage 2.3.2 export keeps its original single loop.

The [junction tests](test/junctions.test.ts) cover simultaneous arrivals, turns already underway, independent opposing traffic, an occupied approach, a blocked exit and a full four-way run. The [route tests](test/roadRoutes.test.ts) check closure, custom joins and lane identity. The [mixed test](test/mixed.ts) checks physical separation and occupied crosswalk entries, then repeats the run to verify checkpoints.

```bash
npm test
npm run test:vehicles
MIXED_VEHICLES=24 MIXED_SECONDS=180 npm run test:mixed
BENCH_LAYOUT=mixed BENCH_VEHICLES=24 npm run benchmark
```

Set `SIMISLAND_REPLAY` to the path of a previous island recording to use its map and seed in the mixed test. Keep local recordings outside Git.

## Stress checks

In the five-minute Four-way test with 48 vehicles, both directions, a 60 km/h limit and no walkers, the centre handled 36 straight movements, 18 left turns and 22 right turns. No driver stopped inside the centre junction. The independent body checks found no overlaps or safety stops.

The mixed checks used the five-road, 22-lot layout from the Stage 2.3.2 recording at tick 58,046. Each run used seed 42, both directions, a mixed fleet at 40 km/h and 1,000 walkers. The durations differ, so the totals describe each run separately.

| Observation | 24 vehicles, 58,046 ticks | 48 vehicles, 10,800 ticks |
|---|---:|---:|
| Junctions cleared, including corners | 432 | 105 |
| Vehicle checkpoints | 436 | 104 |
| Fewest checkpoints by any driver | 15 | 1 |
| Longest vehicle wait | 166.90 s | 130.88 s |
| Longest chain of waiting vehicles | 7 | 9 |
| Vehicles moving at export | 8 | 31 |
| Longest pedestrian stall | 100.25 s | 29.27 s |
| Closest vehicle to walker | 0.039 m | 0.183 m |
| Impacts, overlaps or safety stops | 0 | 0 |

**Inspect the south junction.** Run the 24-vehicle settings above and press **J** twice. The centre intersections handled 95 completed movements on the north road and 87 on the south road. At tick 58,046 (about 16 minutes and 7 seconds), driver **#13** was still waiting at Roads 2 & 4. Fire engine **#10** had committed to a left turn and was waiting for walker **#390**. This run ended with the queue still there. The peak pedestrian stall occurred at Crosswalk 17. Two vehicles also stopped inside junctions for other vehicles during the run. Exit checks reduce blocking without guaranteeing a clear path all the way through a turn.

The 48-vehicle check also reproduces the approach that exposed a stopped fire engine and a walker facing one another. A [regression test](test/traffic.test.ts) puts the walker near each front corner and checks that the first step can increase distance to the goal, then checks that both parties make progress without an impact.

Two independent runs of the 24-vehicle case matched all 969 checkpoints. Of 1,065 marked crossing entries, 240 were occupied. All 240 followed a stop, three different departures and a crawl at or below 3.6 km/h. The 48-vehicle replay matched all 181 checkpoints. The vehicle-only Four-way test matched all 301 checkpoints.

In 12-second local delivery tests the two observers with 24 vehicles each received 362 frames. Four observers with 48 vehicles each received 361 frames. Both tests averaged about 30 updates per second without a dropped frame, but the server recorded 100 and 47 late ticks respectively while other simulations were running. Use the Colossus and Thinker performance samples to judge LAN performance.
