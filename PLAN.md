# SimIsland development plan

**Build one neighbourhood that works for an entire day. Then prove the same rules work for a city.**

SimIsland starts fresh. [AIsland](https://github.com/Arnbargler/AIsland) and [AIworld](https://github.com/Arnbargler/AIworld) remain playable references. Our guiding principle is **functional before pretty**. Plain geometry is enough to prove movement, access, daily routines and traffic.

## What starts fresh

Write new implementation code, map definitions, models, textures, network messages and tests. Carry forward the design decisions, failure cases, measurement methods and visual references. Use the old programs to understand a problem. Describe each regression in plain language and recreate it with the new engine. Old replay files remain useful in their original checkout.

Build a browser client with Three.js and a headless Node.js server. Use JavaScript modules, locally served dependencies and WebSockets on the trusted LAN. Use Colossus for server measurements and Thinker for displayed frame rate. Target a living island with roughly 1,000–2,000 residents, a few hundred vehicles and eventually an autonomous Boss. Larger counts are stress tests.

The cost of starting fresh is rebuilding the roads, buildings, lighting and inspectors we already like. The payoff should be measurable when we add the **second** example of each feature. If each new café requires edits throughout the engine, the rewrite has missed its purpose.

## One place to develop and test

- Use `main` as the one branch Thinker pulls. Every handed-off milestone must be runnable there. Keep any temporary work branches short-lived and integrate them before declaring a milestone ready.
- Tag each accepted build. Show the running commit, scenario, seed and tick in B. The handoff names the last tested commit, remaining issues and the next small task. Retain a known-good rollback without maintaining a second game.
- Use the same scenario description for the server, G settings, tests, benchmarks and replays. Include the generator version, seed, authored map or deterministic generator settings, population, clock and fleet. A manual map and a generated map pass through one compiler.
- Keep one current plan, one short handoff and a small decision log. Replace obsolete instructions. Every experimental switch gets an explicit decision to keep it as a real setting or remove it with the losing implementation.

## First playable neighbourhood

Build two plain blocks with a crossing, a small house design, flats over a bakery, a second café and a workplace. Repeat simple buildings to provide beds for 24 named residents. Use coloured shapes, functional doors, stairs, furniture and visible paths. Give residents different speeds, wake times, preferences and shifts. Start at home before the morning rush.

At 24× civil time, a 300 m walk at 1.5 m/s takes 80 island minutes. Keep walking and collision in physical time. Use estimated route duration, including reasonable crossing and indoor delays, to decide when to leave. Let a resident underestimate a journey, arrive late and learn from it. Change the clock rate in a test and verify that nobody starts sprinting.

### Four incidents the neighbourhood must explain

| Situation | Expected behaviour | Evidence |
|---|---|---|
| Two hungry neighbours, one chair | Both may try. A reachable seat can be claimed only inside. One eats. The other leaves hungry, remembers the rejection and tries the café or home. | Trace the entrance, claim, release, departure and actual hunger change. Repeat with the arrival order reversed. |
| The bakery closes | Customers can leave. Staff can finish a task and exit. Residents can reach the flats without entering the kitchen or crossing a locked shop. | Test entry and departure for each role before and after closing. |
| A worker lives close by across a long block | Walking distance and the available crossing affect departure time. A delay remains visible. | Compare planned and actual travel time, arrival, time at work and reason for missing a shift. |
| A bus and pedestrians block one another | Physical occupancy and right of way determine what happens. A genuine jam is allowed to persist. | V shows the wait chain. N shows individual intentions. Replay reproduces the incident with inspectors open or closed. |

Add the bus case when vehicles arrive. Keep a separate controlled test for a full restaurant with no reachable alternative. The resident must remain hungry and explain why. **No watchdogs.** Never award credit, delete a live claim or move someone merely because a timer ran out. A resident can choose to give up and walk away. The inspector should explain why.

## Decisions to settle before expanding

| Area | Who owns the decision |
|---|---|
| World and editor | A versioned plan holds stable IDs, lots, roads, spaces, access rules and placements. One compiler derives walkable surfaces, openings, collision, vehicle clearances, use positions and render descriptions. Meshes are replaceable. |
| Resident | Individual needs, preferences, obligations and observations score the next goal. Start with simple utility scoring and short plans. Keep the goal when one attempt fails. Reassess on arrival, interruption, a relevant event or a deadline. |
| Place | A building contains spaces. Each space describes access and available activities. A chair provides a position, capacity and approach. A venue determines when a visitor can claim it. A home assignment, a job, a shared queue and a temporary chair claim have distinct rules. |
| Action | One action controller validates, starts, interrupts, completes and cleans up actions. Eating changes hunger when food is consumed. A cancelled journey earns nothing. A failed replacement plan leaves the old valid route intact. |
| Movement | The route planner proposes paths. The simulation owner executes steps, crossings, doors, stairs and vehicle interactions. The planner cannot claim a table, change hunger or declare an arrival. |
| Simulation | One authoritative worker commits movement, occupancy, time and actions. Keep moving data in typed arrays. Wake sleeping and seated residents by event. Profile before moving routing or generation to additional workers. Reject stale proposals. |
| Observation | B shows costs and outcomes. N explains a Sim's goal, alternatives, choice, next action, blocker and recent failures. V follows vehicle dependencies. G changes scenarios. Inspectors consume no simulation randomness. |
| Presentation and transport | Use stable IDs, a fixed height convention that supports towers, and separate pose data from occasional interactions. Measure full snapshots at 30 Hz first. Change bandwidth or rendering only with measured benefit. The browser can simplify distant visuals while every resident continues living. |
| Future AI | The Boss proposes intentions through the same action system. Give the model only the resident's observations and memories. A slow or unavailable model cannot block a tick or bypass a locked door. |

### What a resident knows

Someone may know a restaurant's location, usual hours and how crowded it was yesterday. On approach they may see a queue. Once inside they can discover which seats are usable. Keep this personal knowledge separate from the server's exact occupancy data. Give each observation a time and source. Let old observations lose influence. Prove that two Sims can form different opinions about the same venue.

## Build sequence and acceptance checks

Each stage is a runnable commit. Keep the next stage out until the current check passes or the tradeoff is explicitly recorded.

| Stage | Deliverable | Advance when |
|---|---|---|
| 0 · Foundation | Reproducible install, one server command, one test command, a small scenario format and clear module ownership. | A clean checkout runs on both machines. One documented command starts the same world on either host. |
| 1 · Movement and replay | 1,000 moving shapes, swept collision, fixed steps, worker ownership, minimal browser, B and G, stable IDs and replay from tick zero. | Two runs of the same build, runtime, seed and inputs match. A changed input affects the result. Verify clearance, cadence and delivery. Use a small and a dense fixture in the same engine. |
| 2 · World and editor | Two blocks, basic street geometry, crossing, entrances, multiple floors and a tiny placement tool. Define the car and bus turning envelopes now. | Save, reload and rotate a lot. The generated and edited versions compile consistently. Invalid placement explains the conflict and preserves the valid map. |
| 3 · A day in 24 lives | The first playable neighbourhood, full daily routines, personal observations, N and focused incident replay. | Watch wake-up through bedtime. Reproduce the first three incidents above. Account for missed meals, sleep, shifts and unfinished trips. Keep the causes visible. |
| 4 · Reuse and transport | A second mixed-use layout using existing capabilities, an elevator, a few cars, one bus route, actual passengers and V. | Adding a rotated café with flats needs only catalogue data and reusable parts. Check tall-floor travel, boarding, departures, crossing safety and the bus incident. |
| 5 · City and week | Expand through 100, 500 and 1,000 named residents with representative traffic. Run seven civil days. Then probe 2,000 and higher stress loads. | Compare daily outcomes by resident, worst waits, failed plans, outstanding queues, memory, delivery and render performance. Reproduce unexplained outliers. Record natural congestion separately from broken logic. |
| 6 · Art and expansion | Original modular architecture, furniture, vehicle models, animations, lighting and visual quality settings. Add further services, relationships and the Boss one mechanic at a time. | Validate geometry against the simulation, retain behaviour under each quality setting and meet the display target on Thinker. Repeat representative replays after each substantial change. |

Use plain geometry through stage 5, with enough contrast and movement to follow individuals. A small visual prototype may run alongside a technical test when it answers a specific rendering question. Keep catalogue production for stage 6.

## Measuring success

- **Timing.** Start at 60 simulation steps and 30 publications per second. At 60 Hz, each step has 16.67 ms. Report mean, p95, p99, late ticks, accumulated delay, delivered updates, gaps and memory growth. Target sustained 60 displayed FPS at 1920 × 1080 on Thinker. Compare the same camera and workload, including a busy ground-level view.
- **Behaviour.** Count real arrivals, completed work, meals, sleep, cancellations, retries and unmet needs. Show the worst cases alongside averages. A fast city where nobody eats fails. Maintain a controlled, adequately supplied test alongside deliberately overloaded scenarios.
- **Reproduction.** Capture build, runtime, map identity, initial settings, ordered accepted actions, tick, optional focus and a state digest. Compare repeat runs on the same build. After an intentional rule change, compare outcomes such as the seat remaining unclaimed before arrival. Keep private recordings out of Git.
- **Scale.** At 24× one week covers seven hours of physical simulation. Run headless checks without wall-clock pacing, retaining every physics step. Benchmark live delivery separately on Colossus and Thinker. Increasing the civil clock rate changes the relative cost of travel and is a different experiment.

## First implementation brief

Build stages 0 and 1 first. Open a simple browser view of 1,000 moving shapes on a bounded map with obstacles. Give every shape a stable ID. Let the observer select one and change its destination. Record that command in the same order the server accepts it. Export the incident, reproduce it offline and compare the final digest. Add a test that changes the command and detects the difference.

Deliver the commands, measured results, known problems and a short Thinker checklist on `main`. Stop there for review. The next build uses the same kernel for the neighbourhood.
