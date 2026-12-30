# Stage 2.5.1 · Ownership and occupants

The parking lab now includes residents who own vehicles, ride as passengers, leave a parked car, walk into a building and return to the same car. IDs remain unchanged during the run. A resident is represented once, either on foot or in a particular seat. The server derives the position of a seated resident from the vehicle's current pose.

## Try it on Thinker

1. Hard-refresh after restarting the server on Colossus. Choose **Mixed traffic → Course → Parking lab**, then enable **Vehicle ownership & occupants**. Parking and point-to-point driving are already enabled for this course. Start with 24 vehicles and 1,000 residents.
2. Select a vehicle and enable **Follow**. The inspector shows its owner, seats in use and every member of its travelling party. Click the owner's or passenger's ID to follow that resident. Click the vehicle ID in the resident inspector to return to the car.
3. Shift-click a lot with the vehicle selected to send it there. In a parking bay, the driver and passengers get out through accessible side doors, walk to the building, visit for five simulated seconds and walk back. The car cannot reverse out until the entire party has boarded.
4. Zoom in on a moving vehicle to see its seated residents as small dots. At island scale use the vehicle marker and inspector to see who is aboard. All 1,000 resident IDs remain available through the ID field throughout the run.
5. Press **B** and expand **More traffic stats** for counts of boardings, exits, passenger boardings, occupied vehicles waiting for riders and unsuccessful door checks. Export a replay for the roster and selected resident details.

For the saved district, load the map with **E → Load map → Apply & restart**, select **Mixed traffic → Current island**, enable **Driveways & parking** and **Vehicle ownership & occupants** and set the desired seed and counts. Clear occupants to repeat the Stage 2.5 engineering test on the same roads and parking layout. Vehicle-only runs continue to use the existing parking test.

## Rules of this test

- Every vehicle has one unique owner. A run needs at least as many residents as vehicles. The seeded travelling parties include solo drivers, companions and full vehicles. Remaining residents continue their ordinary pedestrian trips. A companion uses an available seat and keeps their assigned vehicle for this stage. The IDs persist for the lifetime of the simulation and replay. Starting a new run creates a new population.
- The test starts with the existing fleet on the road and its parties already aboard. Seat capacities, including the driver, are four for small cars, five for sedans and pickups, nine for minibuses and four for fire engines. Public bus boarding, independent passenger requests and route schedules belong to the next stage.
- The resident who gets out appears at a valid door approach outside the solid body. Door clearance checks include the actual vehicle footprints, buildings and other residents. Every subsequent walking step uses the same collision and crowd solver as other pedestrians.
- The destination is a temporary errand inside the lot's existing placeholder building. Residents walk through the open entrance using a short local route with the current car footprints. They visit for five seconds, then use an accessible door to rejoin their own vehicle. A blocked transfer waits or uses another accessible door where one exists. Door checks run twice per simulated second.
- A boarded resident has a seat pose and no independent outdoor collision disc. The resident never becomes a second pedestrian inside the car. Parking remains occupied until the vehicle actually leaves. A vehicle with riders outside cannot depart even if the road is clear. The fixed 15-second engineering dwell applies only when ownership is disabled.
- There is no timed rescue. Congestion, blocked door approaches and waiting for a gap remain observable. Car errands have their own phases and statistics. The pedestrian stall location summary covers ordinary pedestrian trips.

## Replay and diagnostics

The optional `drive.occupants` flag participates in the world revision. The simulation worker owns the rider assignments and parking decisions. Replay checkpoints cover the party, seat, visit phase and timer in addition to the existing vehicle and pedestrian state. Exports include the complete ownership roster and the existing performance statistics. A changed roster is rejected during verification.

```bash
npm test
MIXED_OCCUPANTS=1 MIXED_SECONDS=240 npm run test:soak
SIMISLAND_REPLAY=./simisland-mixed-42-tick-109712.json MIXED_OCCUPANTS=1 \
  MIXED_SECONDS=180 MIXED_OUTPUT=./occupant-check.json npm run test:soak
npm run replay -- ./occupant-check.json
```

The checks cover full small cars and minibuses, blocked door approaches, departure interlocks, seat capacity, population accounting and deterministic replay. The soak command also tests for duplicate seat/bay claims and checks that every moving vehicle has its entire party aboard.

## Seed 42 checks

The new scenario preserves the 11 roads, 500 lots, seed, 200-vehicle fleet and 50 km/h cruise setting from the supplied tick 109,712 replay. It enables parking, destinations and ownership. The 500-vehicle stress run changes only the fleet count. All three runs have 1,000 residents.

| Map | Vehicles | Simulated time | Exits | Boardings | Passenger boardings | Parking departures |
|---|---:|---:|---:|---:|---:|---:|
| Parking lab | 24 | 240 s | 34 | 29 | 11 | 16 |
| Saved district | 200 | 180 s | 201 | 175 | 88 | 74 |
| Saved district | 500 | 60 s | 163 | 150 | 74 | 46 |

The 200-vehicle run assigned 401 residents to vehicle parties. At 180 seconds, 375 were aboard, 20 were walking to or from the vehicle or building and six were visiting. The other 599 residents continued ordinary pedestrian trips. The 500-vehicle stress case assigned 964 of the 1,000 residents to travelling parties. Its traffic is consequently much more vehicle-heavy. Counts of exits and boardings exclude the initial seating at scenario creation.

All runs finished with zero impacts, overlaps and safety stops. The 200-vehicle run recorded 227 unsuccessful door checks. This is a count of attempts, and repeated checks at one blocked doorway are counted separately. At 180 seconds 13 vehicles were waiting for their parties. The simulation leaves genuine waits visible.

The browser smoke test verified owner and vehicle links, following a resident after leaving a car, and exporting the party roster. 217 regular tests and nine additional driving tests passed. LAN performance remains to be checked on Colossus and Thinker.

Fire engine 100 again had the longest traffic wait, 153.17 seconds at the end of the 200-vehicle run. Its blocker was vehicle 12. As in Stage 2.5, no timeout forces it into traffic.

All 181 saved-district, 241 Parking lab and 61 stress-test replay checkpoints matched. The browser export also matched all 23 checkpoints.
