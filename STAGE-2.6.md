# Stage 2.6 — public transport

**One stop design only:** the recessed pull-out bay (style 2). No curbside stops, no 3D work, no automatically added crosswalks.

## Map and geometry

- The existing 6 m × 2.1 m minibus has nine passenger seats and one separate driver. Buses count toward the configured total vehicle population.
- The bay is 3.5 m wide, extends 44 m along the road (12 m tapers and 20 m central apron), and moves the 3 m sidewalk outward. The longer apron provides clearance for the actual steerable minibus and its overhang. A 14 m × 4.9 m shelter behind the sidewalk has two three-place benches and standing space. The placeholders are 2D surfaces and waiting positions, not finished building assets.
- Stops have stable IDs, road ID, side and station in metres. Routes have stable IDs, an ordered list of distinct stop IDs and a bus count; the last stop loops to the first. A service cannot redirect to an arbitrary lot. Stops currently require straight sections, including angled straight road pieces; buses themselves can drive connected curved roads and turns.
- A placement cannot intersect lots, other road surfaces, shelter footprints, junctions or crossing clearance. The approach and departure need room within one directed lane link. Unsafe steering or disconnected route legs fail generation instead of allowing a bus to jump or leave the pavement.
- The editor's Bus stop tool places the bay on the selected side of a road. Bus route selects stops in travel order; use Finish route, select an existing route to edit its order or bus count, or Delete route. Save/load, apply and undo/redo use the same map definitions. Erase a stop or its road to remove affected references. The route selection overlay connects stop markers in service order, not the vehicle's physical road path.

## Simulation

The public fleet uses the normal lane graph, junction priority, road crossings, swept vehicle/pedestrian collision checks, and the same shared starting-space allocator as private vehicles. Forward entry and exit curves follow the original lane pose and are checked against steering lock and available pavement. A single bay occupant is admitted on arrival. A parked bus is outside the through lane; to depart it requires adequate braking space in the adjacent lane, then advances its merge position along the road as it moves. There is no timed relocation or jam rescue.

The transport controller uses existing resident IDs, including one driver per service vehicle. A seeded subset walks to a stop using the same pedestrian navigation and collision solver as ordinary walkers. Six shelter waiting positions correspond to the benches; the other positions leave access lanes for standing queues. Only residents who actually reach the stop are eligible to board; those who can fit after the current alighting passengers leave are selected in arrival order. As soon as the bus parks, that group leaves the shelter together, including while people are still getting off. They walk independently to separated waiting points along the curb on the downstream side of the door. The closest ready passenger approaches the door once all riders alighting at this stop have exited. Individual boarding remains serialized through the physical door, with the same pedestrian and vehicle clearance checks. A full minibus leaves the remaining shelter queue for the next service. No timers move people through blocks or abandon the waiting group. Riders remain represented by the same IDs and seat-relative positions while carried. After alighting, they walk onwards to a lot, or transfer at a stop shared by two routes. They can make another trip after their lot visit. There is no timetable, fare system, dynamic service scheduling or personality-based choice of public versus private transport yet.

Public passengers and drivers never also belong to private owner parties. Parking and ownership continue to work alongside transit. The passenger intent generator currently uses nearest reachable stops and the fewest route transfers, rather than a complete destination/time-dependent travel planner. Full shelters and congested merges can produce real waits.

## Thinker test

1. On Colossus pull main, rebuild and start/restart the LAN server as usual.
2. Hard-refresh Thinker (Ctrl+Shift+R). Confirm **Stage 2.6**. In **G → Mixed traffic → Bus lab**, begin with 100 residents, 6 vehicles (including two service buses), Small car, seed 42, 40 km/h. The preset supplies four bays and one cyclic route. It does not replace a saved map unless you start the run.
3. Watch bus #1 or #2 at a bay. Select a bus driver or passenger from its inspector; select a waiting resident to see their stop and route. Use B for bus statistics, including boardings/alightings, stops, full departures, transfers, completed trips and door checks. The route overlay on the selected bus shows its current physical driving path.
4. Make a new route using existing stops or place your own stops with E. To test transfers, make two routes sharing a stop, e.g. 1→2 and 2→3→4. Set Bus service in G for your custom island, and choose enough total vehicles for the number of buses.
5. Export a replay if something interesting happens. The map, service roster, rider phases, vehicle IDs, capacities, counters and ordinary performance statistics are included. Replay verification also checks the roster and deterministic controller state. No real-time clock or inspector selection drives the simulation.

## Regression checks

- Seed 42 Bus lab, two service buses plus four cars, 100 residents, 600 simulated seconds: physical bay entry, safe merging, repeated boardings and alightings, full departures and completed onward walks; zero vehicle/pedestrian impacts and overlaps.
- Two routes sharing stop 2, four private vehicles with parking and ownership: actual transfers and completed journeys, no duplicate ownership, zero vehicle/pedestrian impacts and overlaps.
- Saved seed-42 district (11 roads, 500 lots, 1,000 residents, 200 total vehicles) with two new stops on the outside of road 6 at offsets -261 and -81: the map retained every lot and crossing. The 120-second stress check reached one bus stop, with 141 moving vehicles at the end, 64 vehicle arrivals and zero vehicle/pedestrian impacts or overlaps. No passenger boarded during that short heavy-traffic sample; use the smaller Bus lab to examine boarding and capacity first.
- First 600 ticks of the prior Stage 2.5.1 user-map ownership recording still match all 11 checkpoints.
- Automated tests cover map validation, continuous sidewalks, stop and itinerary identity, full service, simultaneous group approach during unloading, individual boarding, driver/passenger identity, transfer integration and deterministic playback. The Stage 2.6 group-boarding update changes transit movement/checkpoint hashes; reproduce older transit recordings with their original recorded build (initial Stage 2.6: ba20efa5dca6).

Next: four-lane roads and traffic controls, still 2D.
