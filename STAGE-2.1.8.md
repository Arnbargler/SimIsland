# Stage 2.1.8 · Pedestrian congestion

A dot can move every tick and still get nowhere. In the seed 42 recording, #159 and #321 spent over seven minutes shuffling a few millimetres back and forth at the door of lot 5. The export showed zero blocked walkers. Both pedestrians were still trying to enter.

## Test on Thinker

1. Start the updated server on Colossus using the [LAN instructions](README.md#start-on-colossus). Refresh Thinker with **Ctrl+Shift+R**. Check for **Stage 2.1.8**.
2. Use **G → Scenario** to check **Island**, **Lot visits**, seed **42** and **1,000** walkers. These are the defaults.
3. Use **E → Load map** and choose the original island replay or a saved map. Check the road, crossing and lot counts. **Apply & restart** starts everyone at tick zero with the current settings. Loading a file alone only edits the local draft.
4. Open **B → Stats**. Click a walker ID beside **Current stall** to follow a delay. **Peak stall** keeps the longest event since restart. Its label is the event location. The button follows that walker wherever they are now. Pause and step to inspect a tight pass.
5. Choose **Export replay** to keep the map, seed, details of ongoing stalls, location totals, peaks and performance readings. A cleared queue can still be investigated after the fact.

**Load map** accepts version 1 map files up to 1 MiB and version 2 island replays up to 8 MiB containing a map up to 1 MiB. It imports geometry only. It never restores positions, sends the recording to the server or changes the seed or population. For an exact verification of the recorded run, use `npm run replay -- <file.json>` on Colossus.

## Reading a delay

| Reading | Meaning |
|---|---|
| Blocked | The walker is impeded on this tick. The current wait can end as soon as their local route changes. |
| Stalled ≥3 s | At least 180 ticks have elapsed since the walker made half a metre of forward progress. Visitors are excluded. |
| Current stall | The longest ongoing stall, with walker ID, elapsed time and location. |
| Peak stall | The longest stall observed anywhere in the run, including resolved delays. |

The [progress tracker](src/progress.ts) measures remaining distance along the planned route. It skips temporary avoidance points. A walker must move at least 0.5 m from their last progress position **and** improve their best remaining route distance by at least 0.5 m. Walking sideways, retracing a step or repeatedly swapping temporary guides cannot reset the timer. Reaching the actual destination ends the trip, even on a short final leg. The next departure starts a fresh measurement. Pausing stops the clock.

A long detour or an occupied destination can produce a legitimate stall. A stall is a reason to look. No duration triggers steering, a forced arrival, removal, a teleport or a new goal.

## Yielding and passing

Previously, losing sight of the next leg during a sidestep put the previous position at the front of the route. The next step could exactly undo the first. Walkers now look for a path around the wall corner with room for another pedestrian. Both legs have to clear the actual walls, including rotated doorframes. In tight quarters they try a closer turn or reconnect along the previous clear leg. Once the next leg is clear within one body width of the turning point, walkers can pass without occupying the same point.

A follower yields to the walker ahead. People screened by a wall do not steer each other. Every accepted step still checks moving bodies, solid geometry and the island boundary. The existing sidewalk preference, grass speed, manual crossings, visit timers and visible visitors stay in effect.

## Replay details

- `performance.server.latest.pedestrians.progress` and the timestamped samples report the current count and the longest current and historical stalls. All durations in the JSON use ticks at 60 Hz.
- `inspection.selected.stallTicks` describes the selected walker. `inspection.longestStalls` and `inspection.longestWaits` each hold up to ten walkers.
- `congestion` contains a single cumulative row for each lot, crosswalk and junction, plus **Elsewhere**. Stall counts measure episodes. Each peak includes the walker, tick and position. The tracker assigns the location once when the stall reaches three seconds. It checks the pad, then doors within 4 m, crosswalks within 10 m and junctions within 15 m, in that order.
- Lot rows include completed arrivals and departures. Completed road crossings are attributed near the entry point projected onto the road centreline. Crossing outside the stripes stays unmarked. Junction entries count approaches into the 15 m zone sampled once per second. These are proximity counts, so a walker can enter a zone and turn back.
- The verifier selects the original steering for `v2-lots-` recordings. Live lot runs use `v2-lots2-`. The same map and seed can now produce different checkpoint hashes and arrival times. Diagnostic counters never affect motion.

## Regression checks

- `npm test` exercises simultaneous arrivals, two-way traffic through a rotated door, a 65-second physical obstruction, millimetre shuffling with zero instantaneous wait, location attribution, network export and legacy replay.
- `npm run test:pedestrians` checks every step of 1,000 walkers on Road lab for three simulated minutes, then stresses two entrances with 220 walkers for 150 seconds. The tests verify the recordings and check that both entrances still handle arrivals in the final 30 seconds.
- `npm run test:vehicles` retains the automated clearance checks for all five vehicles. Vehicles still do not move in the live simulation.

The Road lab run completed 468 arrivals across all 22 lots, 434 departures and 1,364 road crossings. All 181 checkpoints matched. The two-lot test completed 142 and 149 arrivals respectively. Its longest stall was 8.72 seconds and all 151 checkpoints matched. These are observations for these fixtures, never time limits on the simulation.

## Seed 42 field recording

The original Stage 2.1.7 recording verified through tick 70,033 on Node 22.22.1 with all 1,169 checkpoints matching. The 8 roads, 11 marked crossings and 17 lots were then used for fresh runs with the same population, seed and duration. No map changes or manual commands were needed. The source recording stays outside Git.

| Observation | Recorded run | Stage 2.1.8 |
|---|---:|---:|
| Walkers with at least one arrival | 1,000 | 1,000 |
| Completed lot arrivals | 3,078 | 3,010 |
| Departures | 3,056 | 2,983 |
| Marked crossings | 3,553 | 3,451 |
| Unmarked crossings | 537 | 574 |
| Visitors at export | 22 | 27 |

The two fresh runs matched at all 1,169 checkpoints. Each step was checked for speed, wall clearance, swept body separation and truthful arrivals. The new run completed 68 fewer trips in the same time. Yielding changes travel times and who meets at each doorway.

Both #159 and #321 reached lot 5 and then visited another lot. All 172 visits to lot 5 ended in departures by export. In a separate test starting the original pair together at their recorded tick 45,000 positions and velocities, both reached their goals in 417 ticks (6.95 seconds). This isolates the original encounter even though the new traffic changes when they reach the door.

The longest sustained stall was 627 ticks (10.45 seconds) for #490 inside lot 16. No stalls remained active at export. The original wait counter measured interruptions on a single route segment, so its 8.75-second peak missed the long oscillation and cannot be compared directly with the new stall metric.
