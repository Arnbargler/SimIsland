# SimIsland

A browser simulation of a contemporary island. The long-term goal is a city where 5,000 residents have homes, jobs, needs and imperfect knowledge. Two neighbours may both walk across town for the last seat at a bakery. Only someone inside can claim it. The other still needs lunch.

**Functional before pretty.** Stage 0 is ready for testing on `main`. One shape crosses a 32 × 20 m test area with one obstacle. The simulation records its decisions so you can reproduce the journey with the server off. This small fixture precedes the 1 × 1 km island.

## Start on Colossus

**Colossus runs the server and all four workers. Thinker only needs a WebGL 2 browser.** Run the following in a terminal on Colossus, including an SSH session from Thinker. Use Node.js 22 or later and npm on Colossus.

```bash
git clone https://github.com/Arnbargler/SimIsland.git
cd SimIsland
npm ci
npm test
npm run start:lan
```

For an existing checkout on Colossus, run `cd SimIsland` and `git pull --ff-only` in place of cloning. Keep the server running while you use the browser. Closing a browser tab leaves the simulation running. Ctrl+C in the server terminal stops it. Each start begins a fresh run.

`npm run start:lan` listens on all IPv4 interfaces by default. Use it only on a trusted LAN. All connected browsers share control of the same shape without a login. Set `HOST` to a specific interface address to override the binding. Plain `npm start` defaults to loopback for local development.

## Thinker checklist

Open **[http://colossus.local:8090](http://colossus.local:8090)** on Thinker. Colossus serves the page, Three.js and live updates on the same port. If the name does not resolve, substitute Colossus's LAN IPv4 address. If 8090 is busy, run `PORT=8091 npm run start:lan` on Colossus and use port 8091 in the browser.

1. Click **Run crossing**. The mint sphere should follow the dashed line around the near side of the block, reach the orange flag and stop. The trip takes 294 steps, about 4.9 seconds at 60 Hz.
2. Click **Return to start**. While moving, click another open spot on the grid. The route should change from the current position. Clicking the block or outside the board should leave the valid route intact.
3. Check the live panel at 1920 × 1080. Look for roughly 60 Hz simulation, 30 Hz published and received, and 60 displayed FPS on Thinker. Step costs cover the previous measurement window. Late ticks count missed deadlines since launch. Hover over a worker name for its activity.
4. Click **Export replay**. The JSON downloads to Thinker. You can keep it there for inspection or copy it to Colossus for verification.

## Verify a replay on Colossus

Copy the downloaded JSON into the SimIsland directory on Colossus. From that directory, run the verifier with the actual filename. Use the same build and Node version that recorded it.

```bash
npm run replay -- simisland-42-tick-1234.json
```

The filename above is an example. The verifier runs independently of the live server. Expect `MATCH`, the stop tick, command and checkpoint counts, and the final digest. A mismatch gives a nonzero exit status. Keep recordings out of Git.

## Repeatable checks on Colossus

| Command | What it checks |
|---|---|
| `npm test` | Geometry, fixed-step motion, command order, changed or incomplete recordings, and two live clients sharing a delayed route |
| `npm run benchmark` | A separate loopback server, one real WebSocket client, a complete crossing, offline verification and a deliberately altered destination |
| `NAV_DELAY_MS=100 npm run benchmark` | The same test with an extra 100 ms before returning the route. Look for the wait in the report and a successful replay. |
| `NAV_DELAY_MS=100 npm run start:lan` | Show the delay in Thinker's browser. The server holds the affected tick and then catches up. |

## How it works

A Node.js supervisor starts four TypeScript workers. Generation compiles the seeded map. Navigation calculates a path around the rectangle with clearance for the moving sphere. Simulation alone commits commands, advances fixed steps and publishes snapshots. Networking serves the client and handles WebSockets. Each accepted move has a sequence number and a tick. The replay uses the same generator, planner and stepping code, comparing state at tick zero, each command, every simulated second and the stop tick.

Stage 0 handles one moving body and one rectangular obstacle. The recorder keeps commands and checkpoints in memory until shutdown. The next proposed build takes this kernel to 1,000 shapes after the Stage 0 review.

| Project notes | Contents |
|---|---|
| [Stage 0 handoff](STAGE-0.md) | Measurements, test conditions and limitations |
| [55 design decisions](DECISIONS.md) | Interview choices and longer-term goals |
| [Technical architecture](ARCHITECTURE.md) | Worker ownership, replay, residents and world data |
| [Development plan](PLAN.md#build-sequence-and-acceptance-checks) | Build order and acceptance checks |
| [First playable neighbourhood](PLAN.md#first-playable-neighbourhood) | The incidents that will test whether residents can actually live here |
