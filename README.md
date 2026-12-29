# SimIsland

**Stage 2.1.3 is ready for LAN testing.** Colossus runs the 1 km² island with 1,000 pedestrians. On Thinker, press **E → Street** to choose **Straight** or **Curved**. Snap the ends together, close a block and check a bend against all five vehicle sizes as you draw.

**Functional before pretty.** The blue rectangles are solid building pads. Vehicles are 2D clearance previews. Moving traffic is on hold while we review the road pieces and editor. See the [street editor guide](STAGE-2.1.3.md) and the [roadmap](PLAN.md#build-sequence-and-acceptance-checks).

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

1. Press **Ctrl+Shift+R** and check **Stage 2.1.3**. Press **E → Clear map** to start a blank draft. Save any existing edits first. The live run continues.
2. With **Street → Straight**, click twice to draw a road. Start near its open end and draw a corner. Extend in line from an end or aim at the side of a straight road to make a T. Check the highlighted targets and proposed joins before clicking.
3. Choose **Curved**. Click two ends about 200 m apart. Move across the dashed line to shape the bend and click again to place it. Alternatively, type a bend in metres, try **Flip** and click **Place curve**. Try a tight bend and watch for the fire engine warning.
4. Try connecting two roughly aligned ends with **Snap** on, then **Undo**. Switch **Snap** off to compare. Try a lot with a driveway and check **Turns** at a junction. **Road lab** restores the preset in the draft.
5. **Save map**, **Clear map** and **Load map**. Check the joins, then **Apply & restart**. Verify the same layout on the live map. Use **Collision** to inspect crossings and **B** for performance. Save a replay if anything looks wrong.

Draft edits stay in this browser. Cancel leaves the live run alone. Refreshing reconnects to the current run. Restarting Colossus restores the five-street network, so save custom maps on Thinker.

| Control | Effect |
|---|---|
| Click a shape or enter its ID and use **Locate** | Inspect its position, goal, trips, wait and blocker. Locate also zooms in. |
| Click open ground or Shift-click through another shape | Set a new destination for the selected ID. |
| Scroll, drag, double-click a shape | Zoom, pan or focus. |
| **E** or **Map editor** | Draw or extend streets, fit lots, inspect turns, move a crossing or save and load maps. See the [street editor guide](STAGE-2.1.3.md). |
| **Route** and **Collision** | Toggle the path and clearance overlays. Red marks impeded shapes. Amber marks the selection. |
| **B** or **Stats** | Toggle performance readings. Recording continues while hidden. |
| **G** or **Scenario** | Change layout, seed and population from 1 to 1,000. **Start new run** resets the world and recording for everyone. |
| **Pause** / **Resume**, **Step** | Freeze or advance the shared simulation. Space toggles pause and period steps once when paused. |

Selection, camera and overlays belong to the individual browser. The server shares destinations, clock and scenario. Hover over worker labels for timing details.

## Verify a replay on Colossus

Copy the downloaded file to the SimIsland directory on Colossus. Use the actual filename in place of this example.

```bash
npm run replay -- simisland-island-42-tick-90000.json
```

The verifier reconstructs the run from tick zero. It works with the server stopped. Expect `MATCH`, a final digest, checkpoint and command counts, and recorded performance readings for crowd runs. A mismatch reports the first differing checkpoint and a nonzero exit code. Use the recorded commit and Node version. Steering and kerb changes affect the checkpoints. Use [Stage 2.1.1](https://github.com/Arnbargler/SimIsland/commit/212cc9d632495376a56d7721d15e50274e733351) for the wider sidewalks and 12 m bus. Use [Stage 2.1](https://github.com/Arnbargler/SimIsland/commit/81fcdca6da3d4533d6bdcc1f77c3cc1ed4113b4e) for its original network replays. The [Stage 2.0.1](https://github.com/Arnbargler/SimIsland/commit/a17e61f8efb52986c0f897734d133e9e53bc488b) two-street recording also matches Stage 2.1. Check original Stage 2.0 recordings on [Stage 2.0](https://github.com/Arnbargler/SimIsland/commit/191150b9a0ed61a57c40cba59f6af71cfa6f6fb0). Verify the original three-click recording on [Stage 1.1](https://github.com/Arnbargler/SimIsland/commit/028e1cc461494d06a9eb60591095620b38088583) and the original Stage 1 runs on [57a900d14313](https://github.com/Arnbargler/SimIsland/commit/57a900d14313028093578dc3ec88ded1b0256931). The original Stage 0 format remains readable. Keep recordings out of Git.

## Repeatable checks on Colossus

| Command | What it measures |
|---|---|
| `npm test` | Map validation and rotation, clearance, swept collision, replay, metrics, multi-client controls and Stage 0 compatibility |
| `npm run test:steering` | Starter district, open space, crowded passage and the three-click regression. Checks include clearance, arrivals, sustained traffic and replay. |
| `npm run test:vehicles` | Sweep all five vehicles through 40 movements at every allowed offset, then check both bends in both directions. |
| `npm run test:editor` | Build a seven-piece loop from rough clicks. Check both continuations, all five junctions, vehicle clearance, ten minutes of pedestrian trips and replay. |
| `npm run test:engineering` | Simulate 25 minutes on Road lab. Check 90 million steps, both crossing directions, exact arrivals and replay. |
| `BENCH_LAYOUT=engineering npm run benchmark` | Measure delivery and replay on Road lab with two and four local clients. |
| `npm run test:network` | Check the 25-minute network run, including speed, clearance, exact arrivals, both directions on all 21 crossings and replay. |
| `BENCH_LAYOUT=network npm run benchmark` | Test the straight network with two and four loopback clients, one redirect and replay verification. |
| `npm run test:district` | Recreate the 23-lot run through tick 89,891. Check every step, exact arrivals, traffic in both directions and all replay checkpoints. |
| `BENCH_LAYOUT=crossing npm run benchmark` | Two and four loopback clients on the 23-lot map, with a manual redirect and replay checks. |
| `npm run benchmark` | Starter, open space and crowded passage with two and four loopback clients, 18 seconds per case. Verify the recording and detect an altered command. |
| `BENCH_LAYOUT=island BENCH_CLIENTS=4 BENCH_SECONDS=60 npm run benchmark` | One minute on the 12-lot starter map with four clients |
| `NAV_DELAY_MS=100 npm run benchmark` | Add a 100 ms navigation wait for the commanded move and check replay again. |

## Project notes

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
