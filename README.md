# SimIsland

SimIsland is a browser-based simulation of a small island where residents have homes, jobs, needs and their own imperfect knowledge of the world. The long-term target is 1,000–2,000 residents sharing the island with a few hundred vehicles.

**Functional before pretty.** First prove that 1,000 simple shapes can move and replay reliably. Then give 24 people a neighbourhood and follow them through a day. A fast city where nobody eats fails.

[Read the development plan](PLAN.md) · [Build stages and acceptance checks](PLAN.md#build-sequence-and-acceptance-checks) · [First playable neighbourhood](PLAN.md#first-playable-neighbourhood)

## Current status

The plan is agreed. Implementation has yet to start. `main` is the branch to pull on Thinker.

## First runnable build

1. **Foundation.** Create a Node.js server, a minimal Three.js client and a shared scenario format. A clean checkout should have documented install, start and test commands. Use the same scenario for the live server, tests, benchmarks and replay.
2. **Movement.** Run 1,000 individually selectable shapes on a bounded map with obstacles. One simulation worker owns movement and collision. Use **G** for settings and **B** for measurements. Test open space and a crowded passage with the same code.
3. **Replay.** Select one shape and change its destination. Export the incident, replay it offline and compare the simulation state at the same tick. Repeat with the inspectors closed. Then change the destination in a controlled test and verify that the result changes.

### What to show at the first review

| Check | Evidence |
|---|---|
| Correctness | Stable IDs, completed journeys, no overlaps or escaped boundaries, and an explanation for any sustained blockage |
| Reproduction | Matching state digests for identical runs on the same build and runtime, plus a detected difference for the changed input |
| Colossus | Actual simulation rate against a 60 Hz target, p99 step time, late ticks and memory growth |
| Thinker | Received updates against a 30 Hz target, delivery gaps and displayed FPS against a 60 FPS target at 1920 × 1080 |

Stop for review here. Roads, lot placement and the first two blocks come next. Save detailed artwork for the stage after the city has run for a simulated week.
