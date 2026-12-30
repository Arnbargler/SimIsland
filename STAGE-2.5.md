# Stage 2.5 · Driveways and parking

A driver chooses a lot, travels there and looks for a space **on arrival**. Other drivers can get there first. Cars stay visible and solid throughout the visit. This is a 2D driving test. Walking to a car, opening a door, boarding, ownership and passengers are [Stage 2.5.1](PLAN.md#build-sequence-and-acceptance-checks).

## Try it on Thinker

1. [Start the server on Colossus](README.md#start-on-colossus). Refresh the browser with **Ctrl+Shift+R**. Open **Mixed traffic**, choose **Course → Parking lab** and start the run. This preset replaces the island, so save custom work first. For a quieter test, use **Vehicles**.
2. Click a driver, enable **Follow** and **Shift-click** a lot through any traffic. The inspector starts with **Bay chosen on arrival**. Watch the vehicle turn in, yield to people on the sidewalk and park. Check its lot and bay number. Zoom in on the minibus or fire engine to see the swing of the rear corners.
3. After 15 seconds of simulation time, the driver can reverse out. Another vehicle using the aisle, people crossing the driveway or a queue on the road can extend the wait. Try **Pause → Step** and **Collision**. Redirects are available again when the driver returns to the road.
4. Send two approaching vehicles to a single driveway. The first driver able to enter takes the space. The other looks for another accessible lot and the inspector identifies the unavailable one. Clicking a road still sends a driver to a two-second stop.
5. Open **B** and expand the traffic details. **Bays in use** counts vehicles pulling in, parked or backing out. **Times parked** advances once the vehicle reaches the bay. **Departures** counts completed exits. **Export replay** captures the scenario, accepted redirects, selected driver, traffic and performance samples.

For a saved map, use **E → Load map → Apply & restart** with a map or island replay, then choose **Mixed traffic → Current island**. Set the seed and counts separately and tick **Driveways & parking**. Parking enables **Point-to-point driving**. Clear parking on a different course to compare [ordinary destinations or circuits](STAGE-2.4.3.md).

## Lot layouts

**E → Lot → Parking** controls new lots. Width runs along the street. Depth runs away from it. These are minimum dimensions for the test layouts. Larger lots keep their authored size.

| Choice | Minimum width × depth | Parking in this run |
|---|---|---|
| Auto | Varies | Largest fitting layout, subject to access checks. This is the default for older maps. |
| None | Any valid lot | Pedestrian access only in the parking test. |
| Single | 10 × 20 m | One forward-entry bay |
| Double | 18 × 20 m | Two side-by-side bays |
| Angled | 46 × 38 m | Shared aisle and 60° bays |
| Parallel | 68 × 38 m | Shared aisle with parallel bays inside the lot |

The test bays are deliberately generous at 3.3 × 11.2 m so the same layout can exercise the entire catalogue. Parallel spaces sit beside an internal aisle. Street parking and backing into a tight kerbside gap remain future work.

Parking mode derives a driveway, building pad, walls, doorway and separate walk inside the existing parcel and across its setback. The lot boundary stays put. The **Driveway (walking & circuits)** checkbox retains its earlier role in other modes. Save and reload a map to keep its layout choices.

A driveway needs room away from junctions, marked crossings and neighbouring access paths. Auto skips obstructed entrances. An explicitly chosen layout gives a placement error if the parcel or entrance does not fit. Even a physically clear driveway can lack a legal route or enough turning room for a given vehicle. The bay counter includes spaces reachable by at least one vehicle type in this run. Selecting an unreachable lot leaves the current trip intact.

## Driving rules

- One in three initial drivers tries a nearby errand if one is available, so short runs exercise the entrances. The other initial trips and subsequent automatic trips use seeded choices within the reachable lane network.
- Arriving drivers check the aisle, vacant bays, the swept path into the space and the ability of parked neighbours to get out. One vehicle at a time manoeuvres within a lot. A driver who would block the reverse exit looks elsewhere.
- The entry follows a turn from the actual lane position, with speed capped at 2.2 m/s. Reverse retraces the path at up to 1.6 m/s. The vehicle keeps its heading and backs into the same lane. Waiting for a safe gap can take time on a saturated road.
- Drivers predict pedestrians along the turn and check the complete movement before accepting each step. People can walk past a waiting vehicle and around a parked vehicle. Congestion remains visible. There is no timed rescue.
- Replays record the parking setting and check the bay, phase, merge decision and blocker. Earlier runs without parking keep their original road and lot behaviour.

## Repeatable checks

Run from the repository on Node.js 22 or newer. The first command includes geometry, sidewalk priority, competition for a bay, the shared-aisle regression and live client replay checks.

```bash
npm test
npm run test:vehicles
MIXED_PARKING=1 MIXED_SECONDS=240 npm run test:soak
```

For a fresh parking test with an exported island, substitute its path below. The parking check reuses the map, seed, cruise speed and fleet size from the replay with 1,000 walkers and a mixed fleet. Set `MIXED_VEHICLES` to override the fleet size. Use a new output name for each recording.

```bash
SIMISLAND_REPLAY=./simisland-mixed-42-tick-109712.json MIXED_PARKING=1 \
  MIXED_SECONDS=180 MIXED_OUTPUT=./parking-check.json npm run test:soak
npm run replay -- ./parking-check.json
```

## Seed 42 results

These are fresh headless simulations with 1,000 walkers on Node.js 22.22.1. The district cases used the 11 roads and 500 lots from the tick 109,712 export at 50 km/h. The original recording contained 200 vehicles. The stress case changed only the fleet size after enabling destinations and parking.

| Map | Vehicles | Simulated time | Reached a bay | Returned to road | Longest driver wait |
|---|---:|---:|---:|---:|---:|
| Parking lab | 24 | 240 s | 23 | 21 | 31.05 s |
| Saved district | 200 | 180 s | 94 | 77 | 154.18 s |
| Saved district | 500 | 60 s | 80 | 55 | 56.97 s |

All three runs recorded zero impacts, overlaps and safety stops. The district has 450 physically clear driveway layouts and 400 bays with a usable approach for at least one fleet member. Its original 10 × 22 m parcels fit the single layout. Use Parking lab to see all four types.

At 180 seconds, 133 vehicles were moving and 652 junction movements had completed. Fire engine 100 was waiting for a gap to back out of lot 339. The blocking vehicle changed as traffic passed the driveway. In a one-minute extension the engine was still waiting at 240 seconds, after 214.18 seconds without a gap. The test leaves that congestion visible.

All 181 checkpoints on the 200-vehicle run matched, as did all 241 Parking lab checkpoints. The once-per-second check found no duplicate bay claims during the Parking lab run. A Chromium test also started the 500-lot course with 200 vehicles, exported from the browser and compared the entire scenario with the saved one after enabling parking and destinations. Measure LAN performance separately on Colossus and Thinker.
