# Stage 2.0 · Two blocks and a map editor

Tested code [d0b7d0d6aeb5](https://github.com/Arnbargler/SimIsland/commit/d0b7d0d6aeb5446360bfab1035db63f03da0cf0b), release 0.3.0, Node v22.22.1. See the [Colossus startup commands](README.md#start-on-colossus) and [Thinker checklist](README.md#thinker-checklist). The documentation commit follows the tested code.

**The quickest test is to move the crosswalk.** With a shape near the middle of the street, Shift-click the opposite sidewalk. Watch the route through the stripes. Press **E**, move the crossing along the road and apply. Try the same trip again. The crossing, collision overlay and walking route should agree in both runs.

## Map editor

Press **E** for a local draft of the island. The live simulation keeps running unless someone pauses it. **District** fits the placed streets and lots. **Island** shows the full kilometre square.

| Control | Behaviour |
|---|---|
| Street | Click two endpoints. The longer axis determines orientation. Endpoints snap to a 2 m grid. A new street starts with a central crosswalk. |
| Lot | Set frontage and depth in metres. Click on either side of a street. The frontage snaps to the sidewalk and can align with a neighbour. Use a north–south street to turn a lot 90°. |
| Crosswalk | Click a new location on the street. A preview shows the signed offset. |
| Erase | Click one lot, or click a street to remove it and all its lots. Erase the last street to start a blank draft. |
| Pan, scroll, + and − | Drag to pan, scroll to zoom at the pointer or use the zoom buttons. |
| Right-click or Escape | Cancel a pending endpoint or leave the current tool. Escape from Pan closes the draft. |
| Undo / Redo | Reverse or restore edits, including a map load. Ctrl+Z and Ctrl+Shift+Z also work. |
| Save map / Load map | Download a map file to the browser machine or replace the draft from a file. Invalid files leave the draft intact. |
| Starter map | Restore the two starter blocks in the draft. |
| Apply & restart | Submit the whole map with the current seed and population. A successful compile starts a new shared run at tick zero. |
| Cancel | Close the editor and abandon the local draft. |

**Save the draft to keep it.** A map stores placements only. Restarting the server opens the starter map. A browser refresh reconnects to the current shared map but loses unsaved draft changes. If another browser restarts during an edit, save the draft, reopen the editor and load it before applying.

**Export replay before applying** if you want to examine the current run later. The export contains its map, seed, population, input sequence, checkpoints, inspector data and server and browser measurements. The verifier needs no separate map file. A replay checks a completed run. It does not resume that run.

## What the map defines

- Coordinates are metres, with X and Z between −500 and 500. The starter district has a 240 m two-lane street and six 36 × 38 m lots on each side. A lane is 4 m wide, each sidewalk 6 m and the marked crossing 12 m.
- The first editor accepts 1–8 straight streets and up to 32 lots. Streets are 40–800 m long. Keep at least 12 m between street footprints and 4 m clear of the island boundary. Each crossing ends at least 10 m from both ends of its street. Intersections and bends are future work.
- Frontage and depth each range from 18 to 60 m. The entire frontage must fit the parent street. A pad sits 5 m back from the front edge and 4 m from its other edges. The short approach marks where a future entrance can go. Pads block motion. Open parts of lots, sidewalks and grass are walkable.
- Walkers can cross a road on the stripes or walk around its ends. An illegal destination leaves the existing route intact. **G** retains Open space and Crowded passage for comparisons. The shapes still use benchmark speeds and have no household or schedule.

## From a placement to a trip

The [map definitions](src/map.ts) turn a street, side, offset and dimensions into world coordinates. The editor, live view, generation worker and replay use the same functions. The server validates the version 1 placement file, orders placements by ID and includes a digest of the canonical map in the scenario revision. File order and editor selection cannot alter the result.

[Generation](src/island.ts) samples separated starts and destinations near the district. It expands the search area on small maps and leaves crossings clear of automatic stops. For each trip a walker samples eight sites and favours shorter walks with a direct line of sight. Uniform trips across the whole map overloaded a few corners. This mix still produces trips between blocks.

[Navigation](src/navigation.ts) derives solid rectangles from the pads and the unmarked portions of the road. It connects visible corners and computes shortest paths through that graph once per map. Clear trips go directly to the target. A spatial index narrows nearby collision checks. The same turning clearance is used when repairing an obstructed route. An early repair aimed both walkers at the same tight corner and produced a wait of over 100 seconds. Giving them room to turn resolved that case without changing goals or moving anyone through an obstacle.

The server checks the candidate and its starting routes before switching sessions. A failure leaves the run, routes and recording intact. Successful installation changes the run ID even if the placements are identical. Stale commands cannot change the replacement run.

## Verification

Run these commands from a clean checkout with Node 22.

```bash
npm ci
npm test
npm run test:steering
BENCH_LAYOUT=island npm run benchmark
```

The quick suite covers map validation, saved placement order, rotated streets, blocked destinations, 1,000 starts near a boundary, edits with two live clients, replay tampering and earlier movement checks. The long suite also runs the open, passage and three-redirect regressions.

| Seed 42, 1,000 shapes, no redirects | Observed locally |
|---|---|
| 3,600 ticks, one minute | All 1,000 shapes had reached a goal. |
| 7,200 ticks, two minutes | 10,913 completed trips. The crosswalk centre line saw 55 northbound and 63 southbound transits. Replay matched. |
| 27,000 ticks, 7½ minutes | 41,742 completed trips. All 1,000 reached a goal. The longest observed wait was about 5.35 s. |

The two-minute test checks every step against the speed limit and the full obstacle list. Each 20-second window contained at least 1,594 arrivals. The longer run was an additional headless check. Queues can persist on other layouts. The wait counter is diagnostic and never triggers forced movement.

A local Chromium check added a second street, replaced a lot, moved the crossing, undid and redid an edit, saved the map, rejected a bad file and loaded the saved map. It applied the draft, paused, sent shape #1000 to a new target and stepped. The exported run matched all seven checkpoints through tick 356. This browser used software rendering, so the display rate needs checking on Thinker.

All 29 quick tests and four longer movement tests passed from a clean install. A previous Stage 1.2 passage export also matched all 473 checkpoints through tick 27,391.

### Local delivery measurements

Each 18-second loopback run used a fresh starter map and one redirect. The simulation rate and p99 step cost come from the last complete server sample. Delivery rates and gaps cover the observer run. Late ticks are cumulative. Both replays matched 21 checkpoints and detected an altered destination at its command tick.

| Observers | Simulation | Step p99 | Received per observer | Largest gap | Missing poses | Late ticks |
|---|---:|---:|---:|---:|---:|---:|
| 2 | 60.04 Hz | 3.54 ms | 30.01–30.03 Hz | 89.84 ms | 0 | 18 |
| 4 | 59.96 Hz | 3.42 ms | 30.00 Hz | 90.14 ms | 0 | 13 |

Check the gaps and late ticks on Colossus with Thinker rendering. Recordings capture both ends of the connection. Keep them outside Git.

## Next review

Compare an unedited seed-42 run with one saved and reloaded edit on Thinker. If routes, waits and delivery hold up, the next proposed step is one plain building with a real entrance. Test sidewalk-to-interior travel in both orientations before adding stairs, basement and roof access. Keep the same placement, collision and replay rules throughout.
