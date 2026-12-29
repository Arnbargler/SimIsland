# Stage 2.1.7 · Sidewalks and visible visits

Road lab starts with 1,000 pedestrians, 22 lots and 21 marked crossings. Colossus owns movement and visits. Thinker draws every dot in 2D. Vehicle movement remains on hold.

## Follow one person

1. Click a dot. **Locate** zooms to the selected ID. Amber marks the selection and its route. The inspector names the destination lot.
2. Watch the dot cross the mint doorway and walk to a point inside the blue pad. That is when the trip counts. A dot that reaches the pavement outside has more walking to do.
3. Visitors remain visible, selectable and solid. They turn lilac unless selected. The **Visiting** countdown lasts 4 to just under 13 simulated seconds. A pause also pauses the countdown.
4. Watch the same ID choose another reachable lot and walk out through the same doorway. **Export replay** captures the run, including any queue.

For a quieter view, use **G → Scenario** to start with 24 walkers. Choose **E → Two lots → Apply & restart**. The two opposite lots have one explicit crossing. A pedestrian may start on either side. After the first visit the next lot is always across the road. Try removing the crossing. Walkers can still get across. The preset keeps your population, so 1,000 walkers will put both doorways under heavy pressure.

## Editing and movement

- Roads keep their existing shapes and manual stripes. The editor and the new simulation freeze the visible crossings in older presets into explicit lists. Adding a road never places stripes for you.
- A lot has one pedestrian approach, a threshold and a visit area. A driveway is separate. Furniture, room routing, business capacity and reservations are future work.
- Sidewalks and crosswalks are strong preferences. A walker can step past the kerb, outside a stripe or onto a lawn to get around a group. Grass costs time at 80% of normal walking speed. Unmarked asphalt has a higher route cost. Once on the road, walkers can move at full speed.
- Walkers cruise at 1.15 to 1.80 m/s. About 15% give less weight to staying on preferred routes. Their destinations, speed, lateral preferences and visit times derive from the seed and stable IDs.
- Each dot has a 0.30 m physical radius. The server checks the entire step against the island boundary, building walls and moving bodies. Walkers can use the opening at a door. An occupied destination cannot grant an arrival. A queue can persist. There is no timeout, teleport or automatic clearing.
- Applying a map with at least two lots starts lot trips. Walkers can use grass to travel between separate roads. If a lot has no reachable partner it contributes to **Unreachable lots**. A draft without any reachable pair keeps the current run and explains the issue.
- Applying a map with fewer than two lots uses free roaming. On larger layouts choose **G → Travel → Free roaming** to restore manual point destinations. In free roaming the building pads are solid. Existing recordings without a travel setting keep their original movement rules.

## Reproduce the checks

| Command | Coverage |
|---|---|
| `npm test` | Detours around groups extending across a sidewalk or a crosswalk, grass speed, unmarked trips, doors, visits, narrow and rotated lots, network poses, exports, legacy recordings and editor controls |
| `npm run test:pedestrians` | Three simulated minutes of Road lab, with per-step clearance, pair sweeps, arrival, visit and replay checks |
| `npm run test:vehicles` | Static clearances for all five vehicles. The editor no longer has a Turns tool. |
| `BENCH_LAYOUT=pedestrians BENCH_CLIENTS=2 BENCH_SECONDS=24 npm run benchmark` | Two local observers of 1,000 walkers, including server timing, delivery gaps and replay verification |

The seed 42 stress run checked 10,800,000 body steps. It recorded 481 arrivals across all 22 lots, 442 departures, 1,362 marked crossings and 15 unmarked crossings. The longest measured wait was 3.72 seconds. At one-second sampling intervals, up to 38 walkers were off their preferred paths. All 181 replay checkpoints matched. These are observations for this fixture. They do not set limits on how long someone can wait.

A separate local two-observer run received 721 frames per client with none missing. The server averaged 59.923 Hz and published at 29.962 Hz. It recorded 98 late ticks and a longest observed delivery gap of about 141 ms on this shared test host. Use a Thinker replay to measure LAN performance.

## Replay fields

The scenario records `travel: "lots"` or `travel: "free"`. Server samples include walking and visiting populations, total lot arrivals, marked and unmarked road crossings, walkers currently off preferred paths and the count of lots without a reachable partner. A trip across the road that touches unmarked asphalt counts as one unmarked crossing. Stepping off the kerb and returning on the same side adds none. Walking includes anyone delayed en route. Inspection includes the destination lot, remaining visit ticks, route, wait and blocker. Checkpoints cover visit state, crossing progress and route guides. Timing readings are for diagnosis and do not drive the simulation.

Next, review congested corners, doorway queues and passing in **Stage 2.1.8** before introducing moving vehicles.
