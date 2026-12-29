# Stage 2.1.2 · Minibus and sidewalk clearance

The **6 m minibus** clears every legal movement at both T-junctions on the default Road lab map. The other four vehicles also pass at lane centre. The map runs 1,000 live pedestrians. Vehicle tests use sampled 2D footprints. Driving, braking and yielding to pedestrians come next in [Stage 2.2](PLAN.md#build-sequence-and-acceptance-checks).

## Check it on Thinker

Follow [Start on Colossus](README.md#start-on-colossus) and hard-refresh Thinker with **Ctrl+Shift+R**. Check the version says **2.1.2**.

1. Press **E → Turns**, click the top-left T-junction and choose **Minibus**. All six routes should show **Clear** at **0.00 m**.
2. Select **W → S · Right** and set **−0.50 m**. Look for **Opposing lane** where the front corner swings wide. Reset to zero. Select **Fire engine** to see its tighter initial turn and wider exit.
3. Cancel the draft. Zoom in on the pedestrians rounding the same corner. Use **Collision** to inspect the sidewalk and crossing. Export a replay before applying edits if you see a problem.

## Street dimensions

| Feature | Size |
|---|---|
| Two-lane street | 4 m per lane and 3 m per sidewalk, 14 m overall |
| Corner | 9 m kerb radius, 6 m radius on the lot side of the sidewalk |
| Junction crossing | 12 m wide, from 13 to 25 m along each arm measured from the junction centre |
| Inbound stop line | 26 m from the centre |
| Nine-passenger minibus | 6 × 2.1 m, 3.5 m wheelbase, 1 m front and 1.5 m rear overhang |

The sidewalk follows the rounded kerb at a constant width. It continues straight across the missing arm of a T. A shared corner guide helps walkers find the next crossing. The four-lane profile also specifies 3 m sidewalks and remains disabled.

## Placement and existing maps

End a street at the join or extend it at least **35 m** past the junction centre. Keep **60 m** between junction centres on the same street. The editor checks lots, walkways and driveways against the corner paving and crossings. These limits replace the [Stage 2.1.1](STAGE-2.1.1.md) dimensions.

The original Road lab bends let the fire engine's nose cross the lane boundary between junctions. The default western and eastern bends now use −21 m and +20 m of midpoint displacement. Saved maps keep their own bends and lot dimensions. Connections follow the new sidewalk edge. Older drafts may need extra space near crossings or corners. Check custom bends separately. Verify older replays on their [original build](README.md#verify-a-replay-on-colossus).

## Vehicle results

On [the tested build](https://github.com/Arnbargler/SimIsland/commit/08fa599be9323f470c0cbbefca1adf7dcc371c18), the six junctions provide 14 right turns, 12 straight movements and 14 left turns. **200 of 200** centred checks passed. The [offset test](test/vehicles.ts) then covered the full slider range in 5 cm steps, including the centred cases. Negative offsets move toward the centre line. Positive offsets move toward the kerb.

| Vehicle | Body length × width | Sweeps | Sampled offsets clear on all 40 movements |
|---|---|---:|---:|
| Small car | 3.95 × 1.72 m | 1,480 | −70 to +80 cm |
| Sedan | 4.80 × 1.88 m | 1,400 | −50 to +60 cm |
| Pickup | 6.00 × 2.04 m | 1,240 | −10 to +30 cm |
| Minibus | 6.00 × 2.10 m | 1,240 | −10 to +30 cm |
| Fire engine | 10.15 × 2.50 m | 920 | −15 to +15 cm |

The [turn inspector](src/turns.ts) checks the steering limit, the full body against sidewalk tiles and the opposing lanes on approach and departure. Sample spacing is at most 25 cm of rear axle travel and 1° of rotation. A centred minibus follows an 11 m right or 15 m left rear axle radius. The fire engine's long nose needs two tangent arcs. It turns right at 6.70 m then 45 m, and left at 7 m then 56 m. Its steering minimum is 6.59 m.

An additional 88,860 body positions passed on the two bends between stop lines, travelling both ways at −10, 0 and +10 cm. Clearance depends on position and vehicle size. The inspector keeps warnings visible outside the clear ranges.

## Pedestrian results

Each run used seed 42 and 1,000 walkers. The [walking checks](test/walking.ts) examine speed, wall clearance, swept separation between walkers and exact arrival positions. All three replays matched. Every walker completed a trip during the final five minutes of each run.

| Map | Ticks | Trips | Trips per walker | Longest wait | Longest interval without arrival |
|---|---:|---:|---:|---:|---:|
| Road lab, 22 lots | 90,000 | 81,989 | 55–106 | 19.05 s | 119.48 s |
| Straight network | 90,000 | 95,150 | 67–130 | 27.43 s | 123.68 s |
| Two streets, 23 lots | 89,891 | 96,417 | 64–132 | 7.85 s | 96.42 s |

On Road lab all 21 crossings saw full traversals in both directions during the final five minutes. The 25-minute replay matched at all 1,501 checkpoints. Waits ran their course without a timeout or forced reset.

## Browser and delivery checks

Headless Chromium exercised the T-junction inspector, an extra lot on the eastern bend, save and apply, a street extension, a redirect for walker 1,000, pause, step and reconnect. All three browser exports replayed successfully. Software rendering here is a functional check. Use **B** on Thinker to judge frame rate and LAN delivery.

Two 18-second loopback runs after the walking tests averaged about 60 simulation ticks and 30 updates per second per observer. No updates were missing. The server recorded some late ticks and the largest gap between updates was 142 ms. Both replays matched and both deliberately altered commands were detected.

| Local observers | Late ticks | Server p99 | Longest update gap |
|---:|---:|---:|---:|
| 2 | 25 | 28.11 ms | 123.76 ms |
| 4 | 18 | 36.06 ms | 141.84 ms |

## Repeat the tests

The clean install used Node.js 22.22.1. All 64 core tests, six vehicle tests and four steering scenarios passed, along with the three longer walks above.

```bash
npm ci
npm test
npm run test:vehicles
npm run test:steering
npm run test:engineering
npm run test:network
npm run test:district
BENCH_LAYOUT=engineering npm run benchmark
```
