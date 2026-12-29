# Stage 2.1.1 · Road lab

Tested code [4270d9d41b48](https://github.com/Arnbargler/SimIsland/commit/4270d9d41b4802aa25610bb5f31a5ff601c2f360), release 0.4.1, Node v22.22.1. The documentation commit follows the code. [Start on Colossus](README.md#start-on-colossus) and open [the browser client](http://colossus.local:8090) on Thinker.

The default 2D map puts 1,000 pedestrians on five streets with six junctions, 21 crosswalks and 22 lots. The two curved streets connect the ends of the blocks. The lots use 11 combinations of width and depth. Fourteen have a driveway. Press **E** to edit the map. **Road lab** restores this layout in the draft. **Street network**, **Crossing test** and **Starter map** keep the earlier layouts available.

## Try a turn

Select **Turns** and click the top four-way junction. Choose **W → S · Right** and start with zero lane offset. Watch the outline of the vehicle and the area covered by its body. The white path follows the rear axle. Green shows poses with clearance. Red marks poses that fail one or more checks.

| Vehicle | What to check |
|---|---|
| Small car and sedan | Both clear this right turn on the centre of their lane. |
| Pickup | At zero offset its nose reaches the opposing lane. Move 0.20 m toward the kerb and check that the warning clears. |
| Bus | The 8.00 m radius is tighter than this bus's 8.40 m minimum. Moving toward the centre line can resolve the steering limit while leaving a conflict with oncoming traffic. |
| Fire engine | Choose a left turn. The long front overhang can reach the far kerb even when the rear axle follows a valid route. |

**District** zooms back out. Try a T-junction or a corner. Route choices follow the connected arms. U-turns are excluded. The 11 links produce 22 directional lanes and 40 legal movements across the six junctions.

The [inspector](src/turns.ts) tests rectangular bodies every 25 cm or less on straight approaches and every degree on the turn. It compares the rear axle radius with the wheelbase and steering limit, then checks the body against sidewalks and the opposing lane on entry and exit. The five profiles are design examples. The slider moves in 5 cm steps and leaves at least 20 cm on each side on a straight. Positive moves toward the kerb. These are static checks. Speed, braking, steering transitions, cross traffic and alternative wide turns still need moving-vehicle tests.

## Build a street

- In **E → Street**, click two points. Zero bend draws a straight street. For a curve, try **28** on a 200 m street. Positive bends go south on east–west streets and east on north–south streets. Negative bends go the other way. The preview shows the maximum bend for a short street.
- The active profile has one 4 m lane in each direction and a 6 m sidewalk on each side. These are simulation test dimensions. The other planned profile has four lanes and sidewalks. Four-lane placements are disabled while the two-lane geometry is under review.
- A curved street keeps 32 m straight at each end. Its centreline uses a smooth arch with a minimum design radius of 30 m. Join curves at their ends. Through intersections need straight streets. To extend a straight street, start at its tip and draw out along its axis with bend set to zero. Existing lots and crossings keep their world positions.
- Junctions have 6 m inner kerb radii. Each real arm has a 12 m crossing starting 10 m from the centre and an inbound stop line 1 m before the crossing. **Crosswalk** moves a mid-block crossing. Junction markings stay fixed. Keep at least 10 m between crossing edges.
- Test limits remain 1–8 streets, 40–800 m long, up to 32 lots on 1 km². Leave 12 m between unrelated streets and 4 m to the island edge. The [junction rules](STAGE-2.1.md#placement-rules) for short approaches and closely spaced intersections still apply.

## Fit a lot

Choose **Lot**. Enter frontage and depth independently (6–500 m), setback (0–100 m) and whether to include a driveway. The editor uses half-metre steps. Click near the desired centre. The live preview follows the nearest frontage and can snap beside an existing lot.

The [shared placement code](src/lots.ts) fits an axis-aligned rectangle to the outermost sidewalk point under its frontage, then adds the requested setback. It extends the walkway to the sidewalk and the optional driveway to the kerb. A lot can project past a dead end if both entrances still reach the street. The preview rejects overlap with roads, junctions, other lots and their access paths. Driveways must clear marked crossings.

These are solid building pads. The connections establish where people and cars will reach a building. Parking, reversing and actual doors come later. Save the map before leaving the draft. **Apply & restart** begins a new run for every observer. **Cancel** leaves the current run intact.

## Verification

```bash
npm ci
npm test
npm run test:steering
npm run test:engineering
npm run test:network
BENCH_LAYOUT=engineering npm run benchmark
```

All 61 tests passed on a clean install. Tests cover all nine junction orientations, oblique collision, shifted crossings on both curve directions, static turn clearance, flexible lots, conflicting accesses, input validation, command replay and the original straight-road scenarios. Moving the crossing through 100 positions kept the curved lot and both connectors fixed. A separate sweep of 96 curved layouts found routes to all 2,464 tested entrances.

The [five-minute check](test/engineering.ts) verified 18 million pedestrian steps, including speed, wall clearance, separation throughout each step and exact arrival positions. All 301 replay checkpoints matched. All 21 crossings carried traffic both ways.

| Road lab, seed 42 | Result |
|---|---:|
| Trips through tick 18,000 | 15,839 |
| Trips per walker | 8–28 |
| Trips in successive minutes | 2,906 · 3,216 · 3,230 · 3,199 · 3,288 |
| Peak reported wait | 9.78 s |
| Longest time between arrivals, including the initial trip | 152.95 s |

A separate 90,000-tick run completed 80,857 trips. Each walker finished at least 57. Peak reported wait was 9.78 s. No interval without arrival reached three minutes. Swapping the axes and using seed 87 produced 32,269 trips through tick 36,000. These observations measured progress separately from the step-by-step check above.

The [straight network](test/network.ts) completed 93,538 trips in 90,000 ticks. All 1,501 replay checkpoints matched. All 1,000 walkers arrived in the last five minutes and all 21 crossings still carried traffic both ways. The longest wait rose from 5.07 s in Stage 2.1 to 58.93 s in this run.

**Keep this wait as an example of natural congestion.** Select **Street network**, seed 42 and 1,000 walkers, then let the run continue without redirects. Near tick 44,000, walkers #241 and #114 meet head-on on the south crossing of the lower four-way junction. At tick 45,131 each reports the other as its blocker. The wait clears in ordinary traffic and #241 reaches the original destination at tick 49,116. No timeout, teleport, goal change or automatic intervention is needed.

Chromium loaded the lab, inspected a bus and pickup, added a 17.5 × 18 m lot with a 7.5 m setback and driveway inside the eastern bend, saved, reloaded and applied the map. It also edited the old network, rejected an invalid draft, redirected walker 1000, stepped and reconnected. All three browser exports matched in the headless verifier. Chromium used software rendering. Measure actual display speed on Thinker.

## Delivery and replay

Two 18-second trials per client count used the clean install and loopback connections while a separate regression was running. No observer missed a position update. Each run matched all 21 checkpoints and detected a deliberately changed redirect. Rates cover the full run. Step p99 is from the last complete server sample.

| Observers | Trial | Simulation | Received per observer | Largest gap | Step p99 | Late ticks |
|---|---|---:|---:|---:|---:|---:|
| 2 | First | 60.03–60.07 Hz | 30.01–30.04 Hz | 64.98 ms | 52.62 ms | 21 |
| 2 | Repeat | 60.02–60.03 Hz | 30.01 Hz | 108.62 ms | 6.88 ms | 24 |
| 4 | First | 60.06 Hz | 30.03 Hz | 90.85 ms | 21.90 ms | 21 |
| 4 | Repeat | 60.02 Hz | 30.01 Hz | 85.27 ms | 5.32 ms | 21 |

The averages hide short delays. Check **B** on Thinker and export a recording from Colossus to compare late ticks and gaps. For older recordings, run the verifier from the matching Git revision. Version 1 maps still load. Rounded corners change the space available to walkers and can change a previously recorded route.

## Next review

Check the [Thinker checklist](README.md#thinker-checklist) before moving on. Review the bus and fire engine warnings. Decide where those vehicles will need wider turns or a different path. Keep the failures visible. Stage 2.2 can then start with one moving car and test its whole body, stopping distance and steering through several turns. Give drivers a repeatable lateral preference with smooth corrections so successive cars take slightly different paths.
