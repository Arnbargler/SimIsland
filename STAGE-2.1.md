# Stage 2.1 · Connected streets in 2D

Tested code [81fcdca6da3d](https://github.com/Arnbargler/SimIsland/commit/81fcdca6da3d4533d6bdcc1f77c3cc1ed4113b4e), release 0.4.0, Node v22.22.1. The documentation commit follows the code. [Start on Colossus](README.md#start-on-colossus) and follow the [Thinker checklist](README.md#thinker-checklist).

**The network is the new default.** At seed 42, 1,000 walkers travel around two blocks with a shared north–south street. The upper road continues past both blocks, forming a T at each side. The lower road turns at both ends. The central street runs straight through both roads. This gives us two four-way intersections, two T-junctions and two corners on one map.

There are 18 automatic junction crossings and three mid-block crossings. Select a walker near a four-way intersection, then Shift-click the diagonally opposite sidewalk. Look for two separate crossings with a turn at the corner. **Collision** shows the exclusion areas for walker centres and **Route** shows the planned path. The full footprint of a walker has to fit between the kerbs.

## Draw a network

Open **E**. The editor and the live view both look straight down, with equal scales on the X and Z axes. Roads, lots and clearances use metres. The editor works on a local draft while the server continues the current run.

| Control | What to try |
|---|---|
| Street network | Restore the five streets, six junctions and 22 lots. |
| Starter map / Crossing test | Load the 12-lot and 23-lot regression maps. |
| Clear map | Start a blank draft in Street mode. Undo restores the previous draft. Add a street before saving or applying. |
| Street | Click two endpoints. The longer axis sets the direction. Draw across another street for a four-way intersection, end on its centreline for a T, or join two tips for a corner. The preview counts new junctions. |
| Crosswalk | Click a legal position to move the road's mid-block crossing. Stripes on the approaches to a junction are fixed. |
| Lot / Erase | Place a lot facing the sidewalk. Erase a lot or an entire street with its attached lots. Losing a junction rebuilds the pavement and available crossings. |
| Save map / Load map | Save placements to Thinker or restore a validated draft. Undo and redo also work across loads. |
| Apply & restart | Start the new map for everyone at tick zero. Export the old replay first. Cancel leaves the running map alone. |

### Placement rules

- Each street runs east–west or north–south. The editor snaps to a 2 m grid and looks for a perpendicular centreline or endpoint within 10 m. Saved coordinates for street centres and lengths must be whole metres.
- Use 1–8 streets, each 40–800 m long, with up to 32 lots. Keep the street footprint at least 4 m inside the island. Leave 12 m between unrelated street footprints. Collinear extensions, diagonal roads and curves are outside this stage.
- A lane is 4 m wide. Each sidewalk is 6 m wide. A junction reserves 10 m on each side of its centre, followed by 12 m of marked crossing on each connected arm. Leave at least 32 m from a junction to a free end or 54 m between junction centres.
- Keep 10 m between crossing edges and between a crossing and a free end. A junction can temporarily displace a mid-block crossing. The original offset stays in the map and becomes active again when there is room.
- Lots must clear all roads, pavements, junctions and other lots. The [original editor guide](STAGE-2.0.md#map-editor) covers lot dimensions, panning, zooming and keyboard controls.

## One source for crossings and movement

The [map file](src/map.ts) still stores version 1 street and lot placements. The [network compiler](src/network.ts) orders streets by ID and splits them at real centreline intersections. Eleven links join the six junctions and four open ends in the default map. The same compiler derives the sidewalks, centre markings, stripes and solid asphalt. A missing arm leaves a continuous sidewalk. The intersection centre stays closed to pedestrians.

The [island compiler](src/island.ts) keeps automatic starts and stops clear of asphalt. [Navigation](src/navigation.ts) routes around the unmarked road sections and building pads. The [crossing guides](src/crossings.ts) use the marked opening on the route and apply the walker's seeded passing preference. Only free ends allow the walk-around manoeuvre. Walkers may still use open ground. No watchdog changes goals or forces a queue to move.

The editor derives geometry for the preview. The server validates and compiles the placements independently. All observers receive the same new run after a successful reset. A failed edit leaves the previous world and recording intact. Replays contain the placements, so a saved map file is optional.

## Verification

```bash
npm ci
npm test
npm run test:steering
npm run test:district
npm run test:network
BENCH_LAYOUT=network npm run benchmark
```

All 45 quick tests, four steering cases and two long district tests passed locally. The [network test](test/network.ts) uses the same [swept clearance checks](test/walking.ts) as the earlier crossing case. Across 90 million individual steps it checked speed, separation between moving walkers, clearance against all walls and exact destinations at arrival. All 1,501 checkpoints matched. Every marked crossing carried traffic both ways in the final five minutes.

| Default network · 25 minutes with no redirects | Result |
|---|---:|
| Completed trips | 93,394 |
| Trips per walker | 66–123 |
| Complete crosswalk traversals | 25,809 |
| Peak wait without progress on a leg | 5.07 s |
| Longest interval between arrivals, including travel | 158.82 s |
| Trips in the final five minutes | 18,555 |
| Walkers arriving in the final five minutes | 1,000 |

The same run extended to tick 132,974 reached 138,226 trips. Over 90,000 ticks, seed 17 produced 93,861 trips and swapping the X and Z axes at seed 42 produced 93,554. These extra runs measured arrivals and waits. They do not guarantee that every custom map will stay clear.

The Stage 2.0.1 two-street regression still reached 95,342 trips at tick 89,891. The earlier Thinker recording matched all 2,228 checkpoints and all ten redirects through tick 132,974. The private recording stays outside Git.

Local Chromium checks covered a blank map, snapping in both drawing directions, adding a seventh junction to the preset, moving a mid-block crossing, undo, redo, saving, loading and rejecting an invalid file. The browser applied the edited map, tried an illegal destination, redirected walker #1000 to a crossing, stepped once and reconnected. Both browser exports verified. Chromium used software rendering. Measure display rate on Thinker.

### Local delivery

Two 18-second trials per observer count used a clean install, loopback connections and one redirect. No position updates went missing. Each export matched 21 checkpoints and detected a deliberately altered command. Observer rates cover the full run. The p99 step time comes from the final complete server sample.

| Observers | Trial | Simulation | Received per observer | Largest gap | Step p99 | Late ticks |
|---|---|---:|---:|---:|---:|---:|
| 2 | First | 60.02 Hz | 30.01 Hz | 159.29 ms | 14.99 ms | 43 |
| 2 | Repeat | 60.01–60.02 Hz | 30.00–30.01 Hz | 64.68 ms | 11.73 ms | 5 |
| 4 | First | 60.00 Hz | 30.00 Hz | 96.68 ms | 7.25 ms | 22 |
| 4 | Repeat | 60.00 Hz | 30.00 Hz | 70.63 ms | 8.97 ms | 2 |

## Next review

Check sustained traffic and late ticks on Colossus with Thinker connected. Export the default run around tick 90,000 before editing, then try another layout. Save the replay of any persistent queue. The [next proposed milestone](PLAN.md#build-sequence-and-acceptance-checks) is Stage 2.2, vehicle movement in 2D with actual footprints, steering, braking and turning clearance.
