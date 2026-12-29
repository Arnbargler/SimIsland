# SimIsland

**Stage 1 is ready for testing on `main`.** One thousand individually selectable shapes travel through a 160 × 100 m test area. Watch them in open space or send opposing streams through a crowded passage. Both scenarios start moving immediately. Every browser sees the same simulation.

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

1. Let **Open space** run for a minute at 1920 × 1080. Look for 1,000 shapes, a rising trip count, about 60 Hz simulation, 30 Hz received and smooth animation. The display target is 60 FPS.
2. Click a shape and click open ground to redirect it. Its ID stays stable. Watch the amber route, then pause and step. A redirect issued while paused takes effect on the next step. Shapes choose another destination after arrival.
3. Select **Export replay**. The JSON downloads to Thinker. It includes the server measurements and this browser's measurements. Export before changing scenarios.
4. Press **G**, choose **Crowded passage** and start a new run. Try seed 42 with 1,000 shapes for at least a minute. Enable **Collision** and click the longest current wait to inspect a blockage. Export again while it is happening.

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

The verifier reconstructs the run from tick zero. It works with the server stopped. Expect `MATCH`, a final digest, checkpoint and command counts, and recorded performance readings for Stage 1 files. A mismatch reports the first differing checkpoint and a nonzero exit code. Compare on the same commit and Node version. The original Stage 0 format remains readable. Keep recordings out of Git.

## Repeatable checks on Colossus

| Command | What it measures |
|---|---|
| `npm test` | Swept collision, movement, clearance, replay, metrics, multi-client controls and Stage 0 compatibility |
| `npm run benchmark` | Both layouts with two and four loopback clients, 18 seconds per case. Verify the recording and detect an altered command. |
| `BENCH_LAYOUT=passage BENCH_CLIENTS=4 BENCH_SECONDS=60 npm run benchmark` | One minute of passage traffic with four clients |
| `NAV_DELAY_MS=100 npm run benchmark` | Add a 100 ms navigation wait for the commanded move and check replay again. |

## Project notes

- [Stage 1 handoff, export fields and measurements](STAGE-1.md)
- [55 design decisions](DECISIONS.md)
- [Technical architecture](ARCHITECTURE.md)
- [Development plan and acceptance checks](PLAN.md#build-sequence-and-acceptance-checks)
- [First playable neighbourhood](PLAN.md#first-playable-neighbourhood)
- [Stage 0 results](STAGE-0.md)
