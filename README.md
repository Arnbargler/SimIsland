# SimIsland

**Stage 2.0 is ready for LAN testing.** Colossus runs 1,000 moving shapes on a 1 × 1 km island. Thinker opens on two blocks with a residential street, sidewalks, a crosswalk and 12 numbered lots. Press **E** to edit the map.

**Functional before pretty.** The blue rectangles are solid building pads. This stage tests whether a street or lot you draw changes where a walker can go. Homes, jobs and daily routines come later. See the [Stage 2.0 handoff](STAGE-2.0.md) for the editor limits, routing and measurements.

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

Open **[http://colossus.local:8090](http://colossus.local:8090)** on Thinker and refresh any old tab. Use Colossus's LAN IPv4 address if its hostname does not resolve. If 8090 is busy, use `PORT=8091 npm run start:lan` and adjust the browser address.

The LAN command listens on all IPv4 interfaces by default. Use it on a trusted network. All connected browsers can control the shared run without a login. Set `HOST` to a particular interface address if needed. Plain `npm start` defaults to loopback.

## Thinker checklist

1. Refresh Thinker and confirm **Island district**, **1 street**, **12 lots**, **Seed 42** and **1,000 shapes**. Use **Whole island** to see the boundaries and **District** to return. Watch **Shapes with arrivals** for about two minutes. On the untouched starter map it should reach 1,000. Export the replay before restarting.
2. Choose a shape near the middle of the street. Shift-click the opposite sidewalk. Check the route through the stripes. Try a destination inside a pad or on unmarked asphalt. The existing trip should continue.
3. Press **E**. Select **Crosswalk** and click farther along the street. Erase a lot, choose a smaller frontage and replace it. Try an overlap, then undo and redo a valid change. **Save map** downloads a JSON file to Thinker.
4. Choose **Starter map**, then **Load map** and open the downloaded file. Check that the crossing and replacement lot return. **Apply & restart** starts a fresh simulation for every browser. Repeat the crossing test. Walkers may also go around either end of a street.
5. Export a second replay. Each island replay includes its own map plus server and browser readings. Watch for persistent queues, clipping or an apparent gap between a route and the visible map. Aim for 60 Hz simulation, 30 Hz received and 60 FPS at 1920 × 1080.

Draft edits stay in this browser. Cancel leaves the live run alone. Refreshing reconnects to the current run. Restarting Colossus starts the default district again, so save custom maps on Thinker.

| Control | Effect |
|---|---|
| Click a shape or enter its ID and use **Locate** | Inspect its position, goal, trips, wait and blocker. Locate also zooms in. |
| Click open ground or Shift-click through another shape | Set a new destination for the selected ID. |
| Scroll, drag, double-click a shape | Zoom, pan or focus. |
| **E** or **Map editor** | Draw a street, place lots, move a crossing or save and load maps. See [controls](STAGE-2.0.md#map-editor). |
| **Route** and **Collision** | Toggle the path and clearance overlays. Red marks impeded shapes. Amber marks the selection. |
| **B** or **Stats** | Toggle performance readings. Recording continues while hidden. |
| **G** or **Scenario** | Change layout, seed and population from 1 to 1,000. **Start new run** resets the world and recording for everyone. |
| **Pause** / **Resume**, **Step** | Freeze or advance the shared simulation. Space toggles pause and period steps once when paused. |

Selection, camera and overlays belong to the individual browser. The server shares destinations, clock and scenario. Hover over worker labels for timing details.

## Verify a replay on Colossus

Copy the downloaded file to the SimIsland directory on Colossus. Use the actual filename in place of this example.

```bash
npm run replay -- simisland-island-42-tick-3600.json
```

The verifier reconstructs the run from tick zero. It works with the server stopped. Expect `MATCH`, a final digest, checkpoint and command counts, and recorded performance readings for crowd runs. A mismatch reports the first differing checkpoint and a nonzero exit code. Use the recorded commit and Node version. Steering changes affect the checkpoints. Verify the original three-click recording on [Stage 1.1](https://github.com/Arnbargler/SimIsland/commit/028e1cc461494d06a9eb60591095620b38088583) and the original Stage 1 runs on [57a900d14313](https://github.com/Arnbargler/SimIsland/commit/57a900d14313028093578dc3ec88ded1b0256931). The original Stage 0 format remains readable. Keep recordings out of Git.

## Repeatable checks on Colossus

| Command | What it measures |
|---|---|
| `npm test` | Map validation and rotation, clearance, swept collision, replay, metrics, multi-client controls and Stage 0 compatibility |
| `npm run test:steering` | Starter district, open space, crowded passage and the three-click regression. Checks include clearance, arrivals, sustained traffic and replay. |
| `npm run benchmark` | All three layouts with two and four loopback clients, 18 seconds per case. Verify the recording and detect an altered command. |
| `BENCH_LAYOUT=island BENCH_CLIENTS=4 BENCH_SECONDS=60 npm run benchmark` | One minute of district traffic with four clients |
| `NAV_DELAY_MS=100 npm run benchmark` | Add a 100 ms navigation wait for the commanded move and check replay again. |

## Project notes

- [Stage 2.0 map editor and district routing](STAGE-2.0.md)
- [Stage 1.2 crossing traffic and route repairs](STAGE-1.2.md)
- [Stage 1.1 steering results and test instructions](STAGE-1.1.md)
- [Stage 1 baseline and export fields](STAGE-1.md)
- [55 design decisions](DECISIONS.md)
- [Technical architecture](ARCHITECTURE.md)
- [Development plan and acceptance checks](PLAN.md#build-sequence-and-acceptance-checks)
- [First playable neighbourhood](PLAN.md#first-playable-neighbourhood)
- [Stage 0 results](STAGE-0.md)
