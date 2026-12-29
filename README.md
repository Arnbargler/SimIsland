# SimIsland

SimIsland is a browser-based simulation of a contemporary island. Residents have homes, jobs, needs and imperfect knowledge. Two neighbours may both walk across town for the last seat at a bakery. Only someone inside can claim it. The other still needs lunch.

**Functional before pretty.** Start with a 1 × 1 km island. Prove movement and replay with 1,000 simple shapes, then follow 24 named people through a day. Work toward a city that runs for a week and eventually supports 5,000 residents on up to 5 × 5 km.

## Project status

The design interview is complete. This repository contains the plan. Implementation has yet to start. Use `main` for future builds on Thinker.

| Read | What it covers |
|---|---|
| [55 design decisions](DECISIONS.md) | The choices, their original numbers and what comes later |
| [Technical architecture](ARCHITECTURE.md) | How the workers, replay, world, residents and browser fit together |
| [Development plan](PLAN.md#build-sequence-and-acceptance-checks) | The build order and what each phase must demonstrate |
| [First playable neighbourhood](PLAN.md#first-playable-neighbourhood) | The incidents that will test whether residents can actually live here |

## Next proposed build

[Stage 0](PLAN.md#first-implementation-brief) takes one shape around one obstacle. A TypeScript server on Node.js runs four dedicated workers for generation, navigation, simulation and networking. Only the simulation changes the world. A minimal Three.js browser sends a destination and displays the result.

The first test is whether we can reproduce that journey offline, even when a worker runs late, and detect the difference when the destination changes. Review that evidence before moving to 1,000 shapes.

The initial performance targets are 60 simulation steps per second on Colossus, 30 updates per second over the LAN and a consistent 60 FPS at 1920 × 1080 on Thinker. Test an older Intel integrated GPU separately at reduced quality. These are targets awaiting measurements.
