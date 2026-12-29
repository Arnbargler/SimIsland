# SimIsland

**Stage 1.2 is ready for testing on `main`.** One thousand individually selectable shapes travel through a 160 × 100 m test area. They can give way to crossing traffic, step around a wall corner and rejoin their route. Every browser sees the same simulation. See the [three-click regression](STAGE-1.2.md) for the incident that motivated this change.

**Functional before pretty.** This benchmark comes before the 1 × 1 km island and the first neighbourhood. The long-term goal is a contemporary city where 5,000 residents have homes, jobs, needs and imperfect knowledge.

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

1. Refresh Thinker and check for **Stage 1.2**. Press **G**, choose **Crowded passage**, seed **42** and **1,000** shapes. Start a new run. With **#1** selected, Shift-click near the top of the map just right of the divider. Watch the route and trip count for about two minutes, then export the replay. Try another run with a few quick redirects. The [automated test](STAGE-1.2.md) repeats the original clicks at their exact ticks.
2. Restart the passage with the same settings and leave destinations alone for a repeatable comparison.
3. Enable **Collision**. Use **Locate** for IDs **328** and **639** and watch the trip counts. Inspect the longest wait. Look for persistent back-and-forth movement against the divider. After about four minutes, select **Export replay**. The JSON includes measurements from Colossus and this browser.
4. Switch to **Open space** with the same seed and population. Run for about five minutes and export again. Check for about 60 Hz simulation, 30 Hz received and smooth animation. The display target is 60 FPS at 1920 × 1080.
5. Pause, redirect and step to see when the command takes effect. Export before restarting if something looks wrong.

| Control | Effect |
|---|---|
| Click a shape or enter its ID and use **Locate** | Inspect its position, goal, trips, wait and blocker. Locate also zooms in. |
| Click open ground or Shift-click through another shape | Set a new destination for the selected ID. |
| Scroll, drag, double-click a shape, **Fit view** | Zoom, pan, focus or return to the whole area. |
| **Route** and **Collision** | Toggle the path and clearance overlays. Red marks impeded shapes. Amber marks the selection. |
| **B** or **Stats** | Toggle performance readings. Recording continues while hidden. |
| **G** or **Scenario** | Change layout, seed and population from 1 to 1,000. **Start new run** resets the world and recording for everyone. |
| **Pause** / **Resume**, **Step** | Freeze or advance the shared simulation. Space toggles pause and period steps once when paused. |

Selection, camera and overlays belong to the individual browser. The server shares destinations, clock and scenario. Hover over worker labels for timing details.

## Verify a replay on Colossus

Copy the downloaded file to the SimIsland directory on Colossus. Use the actual filename in place of this example.

```bash
npm run replay -- simisland-passage-42-tick-3600.json
```

The verifier reconstructs the run from tick zero. It works with the server stopped. Expect `MATCH`, a final digest, checkpoint and command counts, and recorded performance readings for Stage 1 files. A mismatch reports the first differing checkpoint and a nonzero exit code. Use the recorded commit and Node version. Steering changes affect the checkpoints. Verify the original three-click recording on [Stage 1.1](https://github.com/Arnbargler/SimIsland/commit/028e1cc461494d06a9eb60591095620b38088583) and the original Stage 1 runs on [57a900d14313](https://github.com/Arnbargler/SimIsland/commit/57a900d14313028093578dc3ec88ded1b0256931). The original Stage 0 format remains readable. Keep recordings out of Git.

## Repeatable checks on Colossus

| Command | What it measures |
|---|---|
| `npm test` | Swept collision, movement, clearance, replay, metrics, multi-client controls and Stage 0 compatibility |
| `npm run test:steering` | Both seed-42 baselines and the three-click passage regression, including clearance, arrivals, sustained traffic and replay |
| `npm run benchmark` | Both layouts with two and four loopback clients, 18 seconds per case. Verify the recording and detect an altered command. |
| `BENCH_LAYOUT=passage BENCH_CLIENTS=4 BENCH_SECONDS=60 npm run benchmark` | One minute of passage traffic with four clients |
| `NAV_DELAY_MS=100 npm run benchmark` | Add a 100 ms navigation wait for the commanded move and check replay again. |

## Project notes

- [Stage 1.2 crossing traffic and route repairs](STAGE-1.2.md)
- [Stage 1.1 steering results and test instructions](STAGE-1.1.md)
- [Stage 1 baseline and export fields](STAGE-1.md)
- [55 design decisions](DECISIONS.md)
- [Technical architecture](ARCHITECTURE.md)
- [Development plan and acceptance checks](PLAN.md#build-sequence-and-acceptance-checks)
- [First playable neighbourhood](PLAN.md#first-playable-neighbourhood)
- [Stage 0 results](STAGE-0.md)
