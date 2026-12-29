# Stage 2.3.2 · Mixed traffic

Pedestrians and vehicles share the same 60 Hz simulation on Colossus. Thinker receives both groups in one frame at 30 Hz. Crosswalks influence walking routes. A driver can pass a clear crossing at road speed and must watch for people crossing anywhere, including between the stripes and the next junction.

## Try it on Thinker

1. [Restart Colossus](README.md#start-on-colossus), refresh with **Ctrl+Shift+R** and check for **Stage 2.3.2**. The initial run is still pedestrian-only.
2. To reuse a layout, choose **E → Load map**, open a saved map or island replay and choose **Apply & restart**. This imports the geometry. Confirm the seed separately in the scenario dialog.
3. Choose **Mixed traffic → Current island** and **Start new run**. To repeat the test below, use seed **42**, **1,000** walkers and **6** vehicles, mixed fleet, both directions, **40 km/h**. Restarting affects every observer.
4. Follow **4** for the minibus or **5** for the fire engine. Walkers have IDs **7–1006** with this fleet. Click a blocker ID to inspect the other side of a wait. Use **Collision** and zoom in to check front overhang and rear corners on bends. **Pause** and **Step** advance both populations together.
5. Compare an empty mid-block crossing with a busy one. Watch for a driver braking before a walker reaches the lane, or a walker waiting for the back of a passing vehicle. Use **B** for stats and **Export replay** to capture an encounter.

### Why the empty crossings looked like stop signs

Stage 2.2 scheduled two-second braking trials at destinations that could sit close to crosswalks. In new runs the amber flags are pass-through checkpoints. A clear flag or stripe alone never requires braking. Bends, other vehicles and pedestrians still affect speed. To repeat the old braking trial, choose **Vehicles** and enable **Stop at checkpoints for braking tests**. Old vehicle replays retain their original stops.

## Who yields

Drivers check both lanes of each marked crossing. If people are still crossing on approach, the driver brakes to stop roughly a metre before the stripes. Each stopped driver counts the people who clear the road after the stop. Watch the inspector change from **Waiting · 0/3** to **Inching**.

- When the whole crossing clears, the driver can resume immediately, even if only one person crossed.
- When three different people have cleared and more are still crossing, the driver can inch into an available gap at up to 3.6 km/h. A person in the vehicle's path can bring it back to a stop. There is no timeout.
- A walker who arrives too late for a driver to stop normally waits at the kerb. Near a moving vehicle, walkers can slow down or step back within their normal walking speed. A walker facing the vehicle's path gives it more space than someone walking alongside it. Someone already directly in front can finish crossing while the driver brakes.

The [traffic controller](src/traffic.ts) looks ahead along each vehicle's curved path using its wheelbase, width and both overhangs. It checks the current location and recent motion of nearby pedestrians. A person beside a long vehicle can stay there while the vehicle passes if the gap stays open. A turn that swings the body toward them can require braking.

Each tick, the [fleet](src/fleet.ts) checks the space swept by the proposed vehicle motions against the walkers' starting positions. The [crowd](src/crowd.ts) then checks its steps against the accepted movements. Walkers can sidestep, move away or wait for a gap. They still prefer sidewalks and marked crossings, can cross elsewhere and stay visible on lot visits. With fewer than two lots they roam instead. No timer removes a blocker or awards progress.

Vehicles still follow one closed two-lane circuit. A map needs a loop with enough room for the selected bodies and their turns. Other branches may go unused. [Stage 2.4](PLAN.md#build-sequence-and-acceptance-checks) covers general intersection priority and blocked exits.

## Replay and diagnostics

| Readout | How to interpret it |
|---|---|
| Yields and resumes | A driver begins or ends yielding to pedestrians. A yield can be a slowdown. The difference counts drivers still yielding. |
| Crawls | Number of times a stopped driver first moved forward after letting three different walkers through an occupied crossing. The export records a `creep` event with a walker still on the crossing. |
| Waiting walkers | Walkers currently blocked by a vehicle. Select one to see its blocker. |
| Closest gap | Smallest observed gap between a pedestrian's edge and a vehicle body at tick boundaries, in metres. Kerb clearance is a separate measurement. |
| Hits | A moving vehicle's proposed sweep reached a pedestrian. The server records the incident and refuses that movement. There is no injury model. |
| Overlaps | A walker and a vehicle actually intersected after a tick. Investigate any nonzero value. |

The export includes the last 128 interactions in `trafficEvents`. Each contains the tick, both IDs, vehicle speed in km/h, steering, gap and walker position. The pairs `brake` / `resume` and `wait` / `cross` describe the start and release of each constraint. A `cross` event means the walker is free to proceed. The marked and unmarked crossing totals measure completed crossings. Use `impact` and `overlap` to distinguish a rejected movement from actual clipping.

Playback rebuilds both groups from the scenario and command log. The performance samples and event history help diagnose the run. They do not drive it.

## Stage 2.3.2 crossing check

On the eight-road island, use seed 42 and follow the fire engine **#5** from the start. It stopped at tick 485. At tick 726, about four seconds later, it started inching forward with four walkers still on the crossing. Load a previous replay using **E → Load map** to test these rules. Direct playback of an older export keeps its original behaviour.

Over 54,266 ticks, drivers entered marked crossings 232 times. On all 45 entries with a walker still touching the crossing, the driver had stopped, let at least three different walkers clear the road and entered at 3.6 km/h or less. Compared with Stage 2.3.1, the longest vehicle wait fell from 148.52 to 16.32 seconds and vehicles passed 199 checkpoints, up from 149. Five walkers were flagged as stalled at the end, the longest for 9.35 seconds. There were no impacts or overlaps. Two runs matched at all 906 replay checkpoints.

The [focused tests](test/traffic.test.ts) cover a walker leaving before a stop, a repeat crosser, a second stop for someone still in the lane and a pedestrian backing away from a passing minibus. The [mixed test](test/mixed.ts) checks occupied entries against the driver's last stop, walker count and speed, then measures the gap between each vehicle and every nearby walker.

In a separate set of 80 close passes, walkers started 25 cm from a moving vehicle and faced its path. Across five vehicle types, both directions, both sides and four speeds, the walkers backed up 22–85 cm and continued after the vehicle passed. The three-minute Road lab run had 67 entries onto marked crossings, including 30 occupied entries after stopping. All 181 replay checkpoints matched. No impacts, overlaps or safety stops occurred.

## Stage 2.3.1 crossing check

The original seed-42 mixed replay ran for 54,266 ticks on the eight-road island. A vehicle entered whenever its first corner reached the marked area. In Stage 2.3 the fire engine entered one crossing at tick 432 with six walkers still on it. In Stage 2.3.1 it braked before the stripes, stopped at tick 485 and showed **Yielding to Walker #314**.

| Same map, seed, 1,000 walkers and six vehicles | Stage 2.3 | Stage 2.3.1 |
|---|---:|---:|
| Vehicle entries onto marked crossings | 310 | 174 |
| Entries with a pedestrian centre already on the crossing | 228 | 0 |
| Vehicle checkpoints | 268 | 149 |
| Lot arrivals | 2,277 | 2,271 |
| Longest vehicle wait | 3.13 s | 148.52 s |
| Impacts / overlaps | 0 / 0 | 0 / 0 |

The longest wait was the minibus at a busy crossing. It resumed when the crossing cleared. All six vehicles passed at least 22 checkpoints. No timeout breaks a queue. The [mixed test](test/mixed.ts) now checks pedestrian movement across both lanes on every vehicle entry, including the entry tick itself. The three-minute Road lab run passed all 32 entries and all 181 replay checkpoints.

## Original Stage 2.3 seed 42 checks

Both runs used the settings above. The [mixed test](test/mixed.ts) independently checks body separation at each tick's start, midpoint and end, measures progress and verifies playback.

| Measurement | Saved island · 8 roads, 11 crossings, 17 lots | Road lab |
|---|---:|---:|
| Simulated time | 360 s | 180 s |
| Vehicle checkpoints | 105 | 51 |
| Lot arrivals | 701 | 468 |
| Marked / unmarked crossings | 1,144 / 186 | 1,340 / 15 |
| Driver yields / resumes | 139 / 138 | 225 / 225 |
| Distinct walkers who waited for vehicles | 109 | 121 |
| Longest wait, vehicle / walker | 3.13 s / 7.35 s | 9.02 s / 12.25 s |
| Smallest independently sampled gap | 0.1626 m | 0.0929 m |
| Hits / overlaps / vehicle safety stops | 0 / 0 / 0 | 0 / 0 / 0 |
| Replay checkpoints matched | 361 / 361 | 181 / 181 |

All six drivers yielded in both runs. One was still yielding when the saved-island run ended. With vehicles alone on the same island, the fleet passed 111 checkpoints in six minutes. A separate [empty-crossing test](test/fleet.test.ts) compares a minibus in each direction with the stripes present and removed. The [mixed scenarios](test/traffic.test.ts) cover occupied crossings, a late walker, a turning fire engine and a deliberately unavoidable impact.

For a local 10-second benchmark, two observers received about 30 frames/s with 11 late server ticks and an 8.16 ms p99 step. Four observers received about 30 frames/s with 37 late ticks and a 22.29 ms p99 step. Both recordings matched. Compare these short loopback measurements with the actual Colossus and Thinker performance samples.

Run the default checks or supply an existing island replay to use its map and seed. The saved island recording stays outside the repository.

```bash
npm test
npm run test:vehicles
npm run test:mixed
SIMISLAND_REPLAY=~/Downloads/simisland-island-42-tick-70033.json MIXED_SECONDS=360 npm run test:mixed
BENCH_LAYOUT=mixed BENCH_SECONDS=10 npm run benchmark
```
