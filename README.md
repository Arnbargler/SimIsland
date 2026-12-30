# SimIsland

**[Stage 2.6.2.4](STAGE-2.6.2.md) makes pedestrian signal timing independent of stranded vehicles or walkers. The 9 m fire engine and expanded Four-lane and Controls labs remain in place.** Place stop and yield signs, junction traffic lights and pedestrian-actuated signals in the editor. Mixed two- and four-lane junctions and tapered transitions share the existing swept-body driving checks. All travel modes are now selected in Scenario.

**Functional before pretty.** Colossus runs the 1 km² island. Thinker draws it in 2D. The server still starts with 1,000 pedestrians. You can run walking, driving and mixed traffic separately on the same layout. See the [road editor guide](STAGE-2.1.5.md) and the [roadmap](PLAN.md#build-sequence-and-acceptance-checks).

## Start on Colossus

Colossus runs the server and four workers. Thinker needs only a WebGL 2 browser. Use Node.js 22 or later and npm on Colossus. For an existing checkout, stop the previous server with Ctrl+C, then run these commands on Colossus.

```bash
cd ~/SimIsland
git pull --ff-only
npm ci
npm test
npm run start:lan
```

For a first install, start in your home directory and replace the first two commands with `git clone https://github.com/Arnbargler/SimIsland.git` followed by `cd SimIsland`. Keep the terminal running. The simulation continues when the browser disconnects. Each server start begins a fresh run.

Open **[http://colossus.local:8090](http://colossus.local:8090)** on Thinker and press **Ctrl+Shift+R** to refresh any old tab. Use Colossus's LAN IPv4 address if its hostname does not resolve. If 8090 is busy, use `PORT=8091 npm run start:lan` and adjust the browser address.

The LAN command listens on all IPv4 interfaces by default. Use it on a trusted network. All connected browsers can control the shared run without a login. Set `HOST` to a particular interface address if needed. Plain `npm start` defaults to loopback.

## Thinker checklist

1. Hard-refresh with **Ctrl+Shift+R** and check for **Stage 2.6.2.4**. Choose **G → Travel → Mixed traffic → Course → Controls lab**. Try 160 walkers/residents, 65 vehicles, seed 42, 40 km/h and Mixed fleet. The larger Controls lab has nine roads, 16 intersections, 40 lots, 24 crossings, 14 bus stops and nine controls. Point-to-point driving and bus service are enabled automatically.
2. Press **J** to watch junctions; zoom into the signal heads and stop lines. In **B** observe stops, phase changes, pedestrian requests/WALK phases, control holds, and traffic clearance. Select a stopped vehicle to see why it is waiting.
3. Press **E → Signs & signals** and select the control icon to author your own controls: click the highlighted inbound approach for a stop/yield sign, a junction centre for traffic lights, or an existing marked crossing for a pedestrian-actuated signal. Select the same control and click again to remove it. Save and apply the map; choose **G → Current island** to test it with vehicles.
4. Export a replay. The map, control decisions, vehicle statistics and performance are recorded. Try the expanded **Four-lane lab** under Scenario with 160 walkers, 65 vehicles, seed 42 and 40 km/h. It has seven roads, nine junctions, 50 lots, 18 crosswalks, 14 bus stops and two routes with five minibuses. Enable parking and vehicle ownership to exercise the full mix. See the [Stage 2.6.2 guide](STAGE-2.6.2.md).

### Compare with circuit traffic

1. Choose a course with a loop, such as **Road lab**, and clear **Driveways & parking** and **Point-to-point driving**. Select **G → Travel → Mixed traffic → Start new run**.
2. With the default fleet, **ID 4** is the 6 m minibus and **ID 5** is the fire engine. The walkers have IDs **25–1024**. Press **J** to cycle through intersections or **V** to return to the vehicle. Click a vehicle or walker to follow it. Turn on **Collision** to compare vehicle corners and pedestrian bodies.
3. Follow a driver at a busy crosswalk. Watch the **Waiting** count advance as walkers clear the road. **Inching** means the driver is moving at up to 3.6 km/h while people are still crossing. The driver can stop again if someone is in the way or resume normally if the crossing clears early. The optional **Stop at checkpoints for braking tests** setting is available in **Scenario → Travel → Vehicles** only.
4. Press **B** to toggle junction and performance stats. Click the blocker ID to follow a queue. Check **Yields**, **Resumes**, **Closest gap** and **Hits / overlaps**. Expand **More traffic stats** on short displays. **Export replay** captures the mixed run, recent interactions and server/browser performance. See [how to read a mixed replay](STAGE-2.3.md#replay-and-diagnostics).

### Try the full district

1. Save any custom map you want to keep. In **G → Travel → Mixed traffic**, choose **Course → 500-lot district**, set **Vehicles** to **500** and leave **Walkers** at **1,000**. Tick **Point-to-point driving** for independent trips. For circuits, clear it, choose **Both directions** and enable **Use connecting roads**. Start the run. Building the individual routes can take tens of seconds.
2. Press **J** to watch one of the 30 junctions. IDs **1–500** are vehicles and **501–1500** are walkers. Use **B** for server rate, late ticks and traffic stats. Export a replay for a closer look at waits and contacts.
3. To keep your own layout, choose **Current island** instead. The editor accepts up to 500 lots that fit. Vehicles need enough clear lane space to start. A failed request leaves the current run intact. Reduce the fleet or leave room for turnarounds. Circuits require closed loops.

### Pedestrian checks

1. **Save map** before refreshing an existing draft. Press **Ctrl+Shift+R** and select **G → Lot visits** under Travel. To rerun a layout, set the desired seed and population in **G**, then use **E → Load map** with a map or an island replay and choose **Apply & restart**.
2. Click a walker or use **Locate**. The amber ring follows the selection. Follow the route through a doorway. Visitors turn lilac, and the selected dot stays amber with a **Visiting** countdown.
3. For a quieter test, set the population to **24** in **G → Scenario**, start the run, then choose **E → Two lots → Apply & restart**. After the first visit every trip goes to the opposite side. Remove the crosswalk to see how routes change. Applying a map keeps the current population. Leaving it at 1,000 can overwhelm these two entrances.
4. Draw your own roads and place lots. Add **Crosswalk** stripes where needed. Even with no stripes, walkers can still cross the road. Watch **Marked crossings**, **Unmarked crossings** and **Off preferred paths**. Zero or one lot uses free roaming.
5. Use **B** to see **Current stall** and **Peak stall**. Click either ID to locate the walker. **Export replay** includes [congestion by location](STAGE-2.1.8.md#replay-details), visits, crossings and performance samples.

### Editing across reconnects

Keep the editor open if the server restarts or another browser changes the run. You can edit, save and undo while offline. **Apply & restart** becomes available again when Thinker reconnects. It installs the draft for everyone using the current population and seed. If the connection drops during Apply, the draft stays open so you can retry.

**Save map** before refreshing the page, closing the editor or leaving the tab. The draft lives in this page. Cancel leaves the shared run alone. A fresh server starts with the Road lab preset.

## Controls

| Control | Effect |
|---|---|
| Click a shape or enter its ID and use **Locate** | Inspect its position, goal, trips, wait and blocker. Locate also zooms in. |
| Click open ground or Shift-click through another shape | Redirect the selected ID in free roaming, open space or passage mode. Pedestrian lot visits are autonomous. |
| Click a road or lot with a driver selected | Redirect a vehicle in point-to-point mode. Shift-click through traffic. While paused, press **Step** to process one request. |
| Scroll, drag, double-click a shape | Zoom, pan or focus. |
| **E** or **Map editor** | Draw roads, place crosswalks and traffic controls, fit lots or save and load maps. See the [road editor guide](STAGE-2.1.5.md). |
| **Route** and **Collision** | Toggle the path and clearance overlays. Red marks impeded shapes. Amber marks the selection. |
| **B** or **Stats** | Toggle stall details and performance readings. Recording continues while hidden. |
| **Follow** | Keep the selected vehicle centred while you zoom. |
| **J** or **Junction** | Watch intersections in turn, starting with four-way junctions. The camera stays in place as traffic passes. |
| **V** | Follow the last selected driver and bring the vehicle inspector into view. |
| **G** or **Scenario** | Change layout, travel mode, seed and population (1–1,000 walkers or 1–500 vehicles, subject to available lane space). **Start new run** resets the world and recording for everyone. |
| **Pause** / **Resume**, **Step** | Freeze or advance the shared simulation. Space toggles pause and period steps once when paused. |

Selection, camera and overlays belong to the individual browser. The server shares destinations, clock and scenario. Hover over worker labels for timing details.

## Verify a replay on Colossus

Copy the downloaded file to the SimIsland directory on Colossus. Use the actual filename in place of this example.

```bash
npm run replay -- simisland-mixed-42-tick-21600.json
```

The verifier reconstructs the run from tick zero. It works with the server stopped. Expect `MATCH`, a final digest, checkpoint and command counts, and recorded performance readings for walker and vehicle runs. A mismatch reports the first differing checkpoint and a nonzero exit code. The verifier still supports Stage 2.1.7 lot recordings using the original steering. In general, use the recorded commit and Node version. Steering and kerb changes affect the checkpoints. Use [Stage 2.1.1](https://github.com/Arnbargler/SimIsland/commit/212cc9d632495376a56d7721d15e50274e733351) for the wider sidewalks and 12 m bus. Use [Stage 2.1](https://github.com/Arnbargler/SimIsland/commit/81fcdca6da3d4533d6bdcc1f77c3cc1ed4113b4e) for its original network replays. The [Stage 2.0.1](https://github.com/Arnbargler/SimIsland/commit/a17e61f8efb52986c0f897734d133e9e53bc488b) two-street recording also matches Stage 2.1. Check original Stage 2.0 recordings on [Stage 2.0](https://github.com/Arnbargler/SimIsland/commit/191150b9a0ed61a57c40cba59f6af71cfa6f6fb0). Verify the original three-click recording on [Stage 1.1](https://github.com/Arnbargler/SimIsland/commit/028e1cc461494d06a9eb60591095620b38088583) and the original Stage 1 runs on [57a900d14313](https://github.com/Arnbargler/SimIsland/commit/57a900d14313028093578dc3ec88ded1b0256931). The original Stage 0 format remains readable. Keep recordings out of Git.

## Repeatable checks on Colossus

| Command | What it measures |
|---|---|
| `npm test` | Map validation and rotation, clearance, swept collision, replay, metrics, multi-client controls and Stage 0 compatibility |
| `npm run test:steering` | Starter district, open space, crowded passage and the three-click regression. Checks include clearance, arrivals, sustained traffic and replay. |
| `npm run test:pedestrians` | Check 10.8 million pedestrian steps on Road lab, including body separation, solid walls, doorway entry, stationary visits, departure and replay. Stress two doors with 220 walkers and check ongoing throughput. |
| `BENCH_LAYOUT=pedestrians npm run benchmark` | Measure delivery and replay with two and four observers of the new lot trips. |
| `npm run test:mixed` | Run 1,000 walkers and 24 vehicles on Road lab for three simulated minutes. Check body separation and replay. |
| `MIXED_OCCUPANTS=1 MIXED_SECONDS=240 npm run test:soak` | Check seat capacity, boarding, exiting, population accounting and parking departures. |
| `MIXED_PARKING=1 MIXED_SECONDS=240 npm run test:soak` | Check entering, parking, reversing and merging among 1,000 walkers in [Parking lab](STAGE-2.5.md#repeatable-checks). |
| `MIXED_DESTINATIONS=1 MIXED_SECONDS=240 npm run test:soak` | Exercise independent trips with 24 vehicles and 1,000 walkers on [Dead ends](STAGE-2.4.3.md#repeatable-checks). |
| `MIXED_VEHICLES=48 npm run test:soak` | Run an hour of mixed traffic. Check waits, stops, detour targets, contacts and progress. [Reuse a replay map](STAGE-2.4.1.md#repeat-the-tests). |
| `BENCH_LAYOUT=capacity BENCH_CLIENTS=2 npm run benchmark` | Run 500 lots, 500 vehicles and 1,000 walkers with two local observers. Verify delivery, replay, reachable lots and reported contacts. |
| `BENCH_LAYOUT=mixed npm run benchmark` | Check both populations with two and four local observers. |
| `npm run test:vehicles` | Sweep all five profiles through 40 movements, check the bends, measure braking and run two 200-second driving tests with replay. |
| `BENCH_LAYOUT=vehicles npm run benchmark` | Check a 24-vehicle run with two and four local observers, including delivery, timing and replay. |
| `npm run test:editor` | Replay the seven-piece loop for ten minutes, then a ten-road map with all six tools and four manual crosswalks for five minutes. Check every pedestrian step. |
| `npm run test:engineering` | Simulate 25 minutes of legacy free roaming on Road lab. Check 90 million steps, both crossing directions, exact arrivals and replay. |
| `BENCH_LAYOUT=engineering npm run benchmark` | Measure delivery and replay on Road lab with two and four local clients. |
| `npm run test:network` | Check the 25-minute network run, including speed, clearance, exact arrivals, both directions on all 21 crossings and replay. |
| `BENCH_LAYOUT=network npm run benchmark` | Test the straight network with two and four loopback clients, one redirect and replay verification. |
| `npm run test:district` | Recreate the 23-lot run through tick 89,891. Check every step, exact arrivals, traffic in both directions and all replay checkpoints. |
| `BENCH_LAYOUT=crossing npm run benchmark` | Two and four loopback clients on the 23-lot map, with a manual redirect and replay checks. |
| `npm run benchmark` | Starter, open space and crowded passage with two and four loopback clients, 18 seconds per case. Verify the recording and detect an altered command. |
| `BENCH_LAYOUT=island BENCH_CLIENTS=4 BENCH_SECONDS=60 npm run benchmark` | One minute on the 12-lot starter map with four clients |
| `NAV_DELAY_MS=100 npm run benchmark` | Add a 100 ms navigation wait for the commanded move and check replay again. |

## Project notes

- [Stage 2.6 bus service](STAGE-2.6.md)
- [Stage 2.6.1 four-lane roads](STAGE-2.6.1.md)
- [Stage 2.6.2 traffic controls](STAGE-2.6.2.md)
- [Stage 2.5.1 vehicle ownership and occupants](STAGE-2.5.1.md)
- [Stage 2.5 driveways, bay choices and backing out](STAGE-2.5.md)
- [Stage 2.4.3 vehicle destinations, dead ends and redirect tests](STAGE-2.4.3.md)
- [Stage 2.4.1 pedestrian detours, the Crosswalk 4 incident and hour-long tests](STAGE-2.4.1.md)
- [Stage 2.4 route choices, intersection priority, blocked exits and stress tests](STAGE-2.4.md)
- [Stage 2.3 mixed traffic, continuous driving and the seed-42 test](STAGE-2.3.md)
- [Stage 2.2 vehicle movement, turning clearance and braking](STAGE-2.2.md)
- [Stage 2.1.8 doorway passing, stall tracking and replay maps](STAGE-2.1.8.md)
- [Stage 2.1.7 sidewalks, visible lot visits and congestion tests](STAGE-2.1.7.md)
- [Stage 2.1.5 shared junctions, curve branches and the diagonal test](STAGE-2.1.5.md)
- [Stage 2.1.4 road pieces, three-point curves and manual crosswalks](STAGE-2.1.4.md)
- [Stage 2.1.3 street drawing, snapping and end-to-end connections](STAGE-2.1.3.md)
- [Stage 2.1.2 minibus, sidewalks and clearance results](STAGE-2.1.2.md)
- [Stage 2.1.1 road geometry, turning clearance and variable lots](STAGE-2.1.1.md)
- [Stage 2.1 street network and editor](STAGE-2.1.md)
- [Stage 2.0.1 crossing regression](STAGE-2.0.1.md)
- [Stage 2.0 map editor and district routing](STAGE-2.0.md)
- [Stage 1.2 crossing traffic and route repairs](STAGE-1.2.md)
- [Stage 1.1 steering results and test instructions](STAGE-1.1.md)
- [Stage 1 baseline and export fields](STAGE-1.md)
- [55 design decisions](DECISIONS.md)
- [Technical architecture](ARCHITECTURE.md)
- [Development plan and acceptance checks](PLAN.md#build-sequence-and-acceptance-checks)
- [First playable neighbourhood](PLAN.md#first-playable-neighbourhood)
- [Stage 0 results](STAGE-0.md)
