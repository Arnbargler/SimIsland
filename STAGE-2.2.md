# Stage 2.2 · Vehicle movement

The driving test runs on Colossus at 60 Hz. Thinker draws the same 2D roads and receives vehicle poses at 30 Hz. The server starts with the existing 1,000 pedestrians. Walking and driving are separate scenarios. [Stage 2.3](PLAN.md#build-sequence-and-acceptance-checks) brings them together.

## Try it on Thinker

1. [Update and restart Colossus](README.md#start-on-colossus), refresh the browser with **Ctrl+Shift+R** and look for **Stage 2.2**.
2. Choose **Vehicles → Start new run**. The first preset uses Road lab, six vehicles, both directions and a 40 km/h cruise setting. The seed comes from the current run. The default is 42. A preset replaces the active map for all observers, so save any custom map first.
3. Click a vehicle or enter its ID and press **Locate**. In the default fleet, try **4** for the 6 m minibus and **5** for the fire engine. Scroll to zoom. Drag, **District** or **Whole island** detaches the camera. **Follow** brings it back.
4. Enable **Collision**. The lines show body corners, axle locations and recent corner traces. Zoom in on the rear inside corner and the outside front overhang as the vehicle turns. The browser draws the trace from observed poses. The server checks every simulation step even with the overlay off.
5. Use **G** to change course, profile, direction, seed, count (1–12) or cruise speed (10–60 km/h). Choose one fire engine and compare the same circuit in both directions. Set **Travel** to **Lot visits** or **Free roaming** to return to walking.
6. **Pause**, **Step** and **Export replay** work during driving. Selection, camera, zoom and overlays are local. Restarting the scenario affects everyone.

## Using an existing island

To keep the active map, press **G**, select **Travel → Vehicles** and **Course → Current island**. To drive on a saved map or a previous island replay, use **E → Load map → Apply & restart** while driving. This imports geometry. Set the seed separately in **G** to reproduce a particular run.

The compiler chooses one closed circuit, preferring the largest area among the cycles found during its road graph traversal. Both directions use the same roads. Branches, dead ends and other loops may remain unused. An island needs at least two clear stopping sites and enough space for the fleet and its turns. A layout that fits a car may be too tight for the fire engine. If generation fails, the live run and recording stay intact. Try a smaller vehicle, fewer vehicles, a gentler bend or a preset.

## What to watch

| Readout | Meaning |
|---|---|
| Speed | Actual km/h. Drivers slow for bends, leaders, conflicting turns and destinations. The cruise setting is an upper limit. |
| Heading and steering | Compass heading from north and equivalent front wheel angle. Positive steering turns right. Hover over the model name for physical dimensions. |
| Lane offset | Rear axle displacement from lane centre, positive to the right. Each seeded driver has a preferred side and makes small changes along the road. They centre up before junctions and use less space on bends. |
| Kerb clearance | Conservative gap in metres from the swept body to the sidewalk over the current path interval. The reading is capped at 12 m. Minimum clearance retains the tightest interval travelled by any vehicle in this run. |
| Distance to stop | Remaining path length to the current destination, measured at the rear axle. The amber flag marks that destination. |
| Stopping distance | Predicted metres if full service braking starts now, calculated as speed squared divided by twice the braking rate in SI units. |
| Last stop | Measured travel from the first tick of the final braking sequence to a destination, with the starting speed. The first tick can include partial braking. |
| Checks and safety stops | One body sweep per driver per tick. If two proposed sweeps would overlap, the server holds the affected poses and counts a safety stop. Investigate any nonzero count with a replay. |
| At stop and blocked | An arrival requires a full stop. The vehicle stays visible for two seconds, then aims for the next site. A traffic wait shows a blocker and earns no trip. |

## How it works

The [course compiler](src/driveCourse.ts) builds rear axle paths in metres from directed road links. It uses the [tested turn arcs](src/turns.ts) at standard junctions and tangent curves for rotated editor joins. The wheelbase and steering lock determine the tightest possible turn. The compiler checks the full body between samples against sidewalk tiles and checks opposing lane clearance on road sections. A wide turn can share space with an opposing turn even when both vehicles clear the kerb individually.

[Trip generation](src/drive.ts) compares opposing turn sweeps. The [fleet controller](src/fleet.ts) computes the speed available through future curves and integrates movement in fixed steps. A follower measures available distance to the leader and accounts for its braking. For conflicting turns, a vehicle already inside clears first. On approach, the smaller remaining braking margin goes first, with stable IDs resolving ties. All vehicles propose movement from the same previous tick. A final check compares their swept boxes before movement commits.

This is a two-lane circuit test. Drivers repeat their seeded paths and stop at on-road test destinations clear of stripes and junctions. There is no free destination picking, general intersection priority, passing, parking, passenger service or four-lane traffic yet. No timeout clears a queue, moves a vehicle or awards a trip.

## Replay and checks

The recording saves the map, seed, count, profile, direction and cruise speed in the scenario. The server rebuilds the course and checks the driving state every second and at export. Inspector and performance samples are observations. Playback uses the scenario and tick log. Vehicle frames add heading and brake state while retaining the rear axle position and blocker ID. The pedestrian frame layout is unchanged.

- `inspection.selected.vehicle` and `inspection.longestWaits` describe the selected driver and traffic waits.
- `performance.server.latest.vehicles` includes active braking, destination stops, peak speed, minimum clearance, swept checks and safety stops. The server and browser timing histories remain in the same export.
- `npm run replay -- <filename.json>` verifies the recording and prints the measured stop and fleet summary. Use the same commit and Node version for direct comparison.

### Reference runs

Node 22.22.1 in development. The [driving test](test/driving.ts) independently measures a small car on the same straight. Measured distances begin with the first braking tick. The difference from continuous full braking was less than one tick of travel at each speed.

| Cruise | Predicted | Measured |
|---|---:|---:|
| 20 km/h | 3.429 m | 3.481 m |
| 40 km/h | 13.717 m | 13.720 m |
| 60 km/h | 30.864 m | 30.999 m |

Each run below used seed 42 and both directions. All vehicles completed trips. There were zero safety stops and all replay checkpoints matched.

| Circuit and fleet | Cruise | Simulated time | Trips | Minimum kerb gap | Longest wait | Checks |
|---|---:|---:|---:|---:|---:|---:|
| Road lab, 10 vehicles covering all profiles both ways | 60 km/h | 200 s | 86 | 0.134 m | 3.43 s | 120,000 |
| Road network, 12 fire engines | 60 km/h | 200 s | 100 | 0.147 m | 14.72 s | 144,000 |
| Road lab, default fleet of 6 | 40 km/h | 360 s | 88 | 0.147 m | 6.58 s | 129,600 |
| Eight-road replay map, default fleet of 6 | 40 km/h | 360 s | 85 | 0.217 m | 2.68 s | 129,600 |

The last run used the map from the tick 70,033 island recording. The circuit followed roads 1, 2 and 3. An independent body check at every tick found no overlapping vehicles or sidewalk incursions. The two 360-second runs matched 361 checkpoints apiece. The original recording stays outside Git.

- `npm test` covers course generation, pose delivery, rejected drafts, replay tampering and a deliberately overloaded 72 × 79 m loop. Twelve fire engines can gridlock there. The test checks that they remain visible and the queue retains its blockers.
- `npm run test:vehicles` runs the earlier offset and bend sweeps plus the three braking measurements and both 200-second fleet tests.
- `npm run test:pedestrians` checks the separate walking scenarios. The Road lab test completed 10.8 million pedestrian steps and matched 181 checkpoints.
- `BENCH_LAYOUT=vehicles npm run benchmark` runs 12 vehicles for 18 seconds with two observers and then four. In the local loopback test every observer received 542 frames with zero missing updates, about 30 Hz. The two-observer run recorded 12 late simulation ticks and the four-observer run recorded one. Both recordings matched. Measure LAN timing and display FPS separately on Colossus and Thinker.
