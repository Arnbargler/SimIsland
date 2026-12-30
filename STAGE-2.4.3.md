# Stage 2.4.3 · Point-to-point driving

A driver has a destination on a particular side of a road. The driver follows connected lanes, comes to rest, waits two seconds and starts the next trip from the same place. A lot destination means the adjacent road frontage. The car still occupies the lane and traffic can queue behind it. [Driveways and parking](PLAN.md#build-sequence-and-acceptance-checks) come next.

## A quick test on Thinker

1. Save any custom draft before changing maps. Follow the [Colossus startup instructions](README.md#start-on-colossus). Refresh Thinker with **Ctrl+Shift+R**.
2. Choose **Mixed traffic → Course → Dead ends**, leave the seed at **42**, use **24 vehicles** and **1,000 walkers**, and start the run. This map has a four-way intersection, four dead ends, 28 lots and no loop. The preset enables **Point-to-point driving**.
3. With the mixed fleet, follow **4** for the minibus or **5** for the fire engine. Turn on **Route**. Click a lot on another arm, then a point behind the driver on the same side of the road. Use **Shift-click** to aim through other traffic. Look for the amber goal, remaining distance, turn state and arrival count. Press **V** to return to the driver after selecting a walker.
4. Try a point well out in a field. The message explains the rejection. Check that the goal and trip survive. While paused, each **Step** processes one queued request and advances one tick. Only accepted requests enter the replay.
5. Try **Current island** or **500-lot district** and tick **Point-to-point driving**. Compare with circuits on the same map by clearing the checkbox. Circuits still need a loop. The optional checkpoint braking test belongs to vehicle-only circuit runs.

Use **B** and **More traffic stats** for redirects, excluded road ends, waits, yields, impacts and server timing. **Vehicle trips** counts arrivals in destination mode. The junction pass count includes completed turnarounds. Use **Export replay** to capture the run, then [verify it on Colossus](README.md#verify-a-replay-on-colossus).

## How a trip works

- **Road or lot.** Click within 12 m of the centreline to pick a road and its travel side, or inside a lot to use its frontage. A goal moves to the nearest safe stopping point on that side within 36 m of the requested station. The whole vehicle must clear marked crossings and junction connectors.
- **Reachability.** Generation checks the lane and turn sweeps for each model. The planner keeps a way back. A driver cannot be sent onto a disconnected street or down a spur it cannot get out of. If a vehicle cannot start safely, the server rejects the new scenario and keeps the old run.
- **Dead ends.** Clear road ends gain a rounded turning area and continuous 3 m sidewalk in the driving view and mixed walking geometry. The outer radius is 16 m. The full footprint must clear the map boundary, other roads, walks, driveways and lots. These areas are derived from the map at run start and leave the saved road definitions unchanged. **Excluded ends** counts sites without room for the area. Each vehicle must also pass its own steering and clearance checks.
- **Route choice.** The server runs Dijkstra's algorithm on directed lanes and legal turns. It counts the remaining approach, connector distances and travel up to the actual stop. Each blocked driver on an upcoming lane adds an estimated two seconds at that driver's cruising speed. The estimate applies when starting or redirecting a trip. Drivers stay in their queue between these decisions. Automatic destinations use the seed, driver ID and completed trip count.
- **Physical movement.** A redirect keeps the current pose, speed and any turn already committed to or too close to change under normal braking. To return to a point behind it, a vehicle must find a legal path around the block or through a turning area. The existing crossing, following, junction and body checks apply. There is no timeout that moves a vehicle out of a jam.
- **Replay.** The recording includes the mode, map, seed, fleet settings and accepted clicks by vehicle and tick. Checkpoints include the current target and directed route. Earlier circuit recordings use their existing rules. Independent trips are available in both **Vehicles** and **Mixed traffic**.

## Repeatable checks

Run from the repository root with Node.js 22 or later.

```bash
npm test
npm run test:vehicles
MIXED_DESTINATIONS=1 MIXED_SECONDS=240 npm run test:soak
```

The last command defaults to the Dead ends map and 24 vehicles. To start a fresh destination test from a mixed replay's map, seed and speed, substitute its filename and choose a fleet size that fits.

```bash
SIMISLAND_REPLAY=./simisland-mixed-42-tick-109712.json \
MIXED_DESTINATIONS=1 MIXED_VEHICLES=200 MIXED_SECONDS=120 npm run test:soak
```

Use `npm run replay -- <filename>` to reproduce the original recording. A new stress run deliberately chooses new trips.

- [Navigation checks](test/destinations.test.ts) cover two physical U-turns, continuous poses, arrival and departure, unreachable roads, a blocked map edge, routes around queues and replay after a mid-turn command.
- [Turnaround sweeps](test/turnaround.test.ts) exercise all five models and check the fit of the generated pavement.
- [Live checks](test/destinationLive.test.ts) send browser commands through the server in both travel modes, including an invalid destination followed by a valid one while paused.

## Local checks before LAN testing

These are fresh headless runs with seed 42, 1,000 walkers, mixed vehicle types and automatic destinations. The 500-lot layout came from a circuit replay. The simulation records an arrival only when a vehicle reaches its goal and stops.

| Layout | Vehicles | Cruise limit | Simulated time | Vehicles moving at end | Vehicle arrivals | Junction passes | Impacts / overlaps |
|---|---:|---:|---:|---:|---:|---:|---:|
| Dead ends | 24 | 40 km/h | 240 s | 19 | 23 | 58 | 0 / 0 |
| 500 lots | 200 | 50 km/h | 120 s | 152 | 29 | 425 | 0 / 0 |
| 500 lots | 500 | 50 km/h | 60 s | 389 | 3 | 305 | 0 / 0 |

No vehicle safety stops were recorded in these checks. In the 200-vehicle run one driver had waited 113.15 seconds by the end. The 500-vehicle test averaged about 16.2 ms per simulation step here, close to the 16.67 ms budget before LAN delivery. These short runs exercise load and geometry. They cannot establish long-term throughput. Compare **late ticks**, **p99**, the longest waits and completed trips over a longer run on Colossus.

A separate test sent 60 redirects across all five vehicle types on the 500-lot map. All 61 checkpoints matched after exporting and replaying those commands. The opening 600 ticks of the original circuit recording also matched all 11 checkpoints.
