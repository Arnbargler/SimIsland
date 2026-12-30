# SimIsland technical architecture

The [55 decisions](DECISIONS.md) define the goals. The [plan](PLAN.md) sets the order and tests. See [Stage 2.4](STAGE-2.4.md) for intersections, [Stage 2.3](STAGE-2.3.md) for mixed traffic, [Stage 2.2](STAGE-2.2.md) for driving, [Stage 2.1.8](STAGE-2.1.8.md) for pedestrian congestion, [Stage 2.1.7](STAGE-2.1.7.md) for pedestrian trips, [Stage 2.1.5](STAGE-2.1.5.md) for the road editor, [Stage 2.1.2](STAGE-2.1.2.md) for the road lab, [Stage 2.1](STAGE-2.1.md) for connected streets, [Stage 2.0.1](STAGE-2.0.1.md) for the crossing regression and [Stage 2.0](STAGE-2.0.md) for the first editor. The designs below also cover later stages.

**One simulation owns the island.** A resident can decide to visit a bakery, the navigation worker can propose a route, and a client can draw a chair. Only the simulation can decide whether that resident actually reached the bakery, sat down and ate.

## How the choices fit together

| Decisions | Rule |
|---|---|
| 3, 5, 43, 49, 54 | Each resident has one record shared by all players. Any nearby player gets full simulation. A change of view never grants control, a second inventory or a free action. |
| 6, 43, 53 | The observer can fly, walk and see through a Sim's eyes. Changing a destination is a recorded developer command. A future physical player has a separate identity. |
| 9, 35, 36 | The map editor places roads and complete buildings. A future design tool authors buildings. In-world renovation and construction are actions subject to world rules. All use the same validation. |
| 10, 23, 48, 49 | Civil time, physical steps, aging and display frames have separate rates. A slow frame never changes the length of a step. |
| 20, 24 | The simulation resolves a conversation's effects. A model can verbalize them for an observer. A model proposing a new intention uses a separate, recorded input. |
| 27, 33 | A simulated impact, including an accidental crash, produces a contact event and consequences. Unexplained clipping is a defect. |
| 32, 40 | Choose routes using available modes, costs and personal constraints. Cosmetic rain cannot change a trip. |
| 41, 44–49 | Players can lower visual quality independently. Only the server chooses simulation detail. It reports the cost and effect of each change. |
| 50, 55 | Start all four worker roles in the first build. Measure their costs from day one. Further parallelism needs evidence and belongs in an agreed phase. |

## Runtime and ownership

**Colossus hosts SimIsland. Thinker runs the browser.** Build and run the server and all four workers on Colossus. Serve the client and its dependencies from that same host. Thinker renders the scene and sends commands over a WebSocket using the page's host and port. A browser refresh reconnects to the running world. See the [LAN launch instructions](README.md#start-on-colossus).

Use TypeScript for the browser, Node.js server, shared protocols, workers, tests and tools. Serve Three.js and the browser bundle locally with native HTML and CSS controls. Use WebSockets on the LAN. Prefer an established library when its correctness, maintenance or performance warrants the dependency. Test it on a representative case and lock versions. Keep the simulation independent of Three.js, the DOM and sockets so headless tests run the same rules.

A small Node.js supervisor starts and stops four dedicated worker threads and reports failures. Each does real work even in the smallest running example.

| Worker | Owns | First proof |
|---|---|---|
| World generation | Seeded generation, validation and compilation of versioned world data | Compile bounds, an obstacle and a reachable destination. Produce the same revision twice. |
| Navigation | Route searches on a read-only map revision | Return a route around the obstacle or a specific reason no route exists. |
| Simulation | The only writable live state, clock, random streams, command order, actions, movement, claims and replay | Assign a stable ID, accept a destination, request the route, advance and publish the result. |
| Networking | HTTP, WebSockets, sessions, input decoding and snapshot delivery | Serve the browser, forward a command and stream the resulting movement. Measure delivery gaps per client. |

Use bounded message queues and versioned data. Share immutable map data or send it once per revision. Batch work by tick where useful. Measure queue depth, round-trip time, bytes copied, worker time and delays at synchronization points. A slow browser can discard superseded poses and resynchronize from a snapshot. Keep reliable commands and their acknowledgements distinct from replaceable poses.

### One simulation, two views

Through Stage 2.8 the browser shows the island in 2D. Three.js already draws the orthographic district. Keep the editor, movement checks and debugging overlays in plan view while pedestrian and vehicle traffic are under development. All distances, widths, radii and clearance tests use world metres. Changing zoom, window size or display quality cannot change a physical result.

Once the combined 2D travel and building tests pass review, Stage 3.0 adds a 3D renderer using the same map revision, entity IDs, poses and clock. Keep 2D permanently as the engineering view. Switching views must preserve the live connection, selection, run and recording. A camera change alone cannot issue movement commands or reset a traveller's progress. Verify the same replay with either view and headlessly.

## Time, ordering and replay

Start at **60 fixed physical steps per simulated physical second**. At normal physical speed the budget is 16.67 ms per step. Publish a full snapshot every second step as the initial 30 Hz baseline. The browser interpolates between snapshots. Measure before adding deltas or changing publication frequency.

Civil time advances by the configured amount per physical step. Changing it affects schedules and the civil cost of a journey. Physical fast-forward runs more fixed steps per real second. Pause stops the world and single-step advances exactly one tick. Headless runs can remove wall-clock pacing. Report missed budgets and achieved speed. Never hide overload by dropping physics steps, silently changing the clock or moving a stuck resident.

### What happens at a tick

1. Assign each accepted external command a tick and sequence number. Apply commands in that order, including edits and time controls. While paused, the control channel must still accept step and resume.
2. Resolve due work in a defined order. A deterministic job carries its request ID, subject, plan version, map revision and intended commit tick. Discard obsolete proposals. Sort the remaining results by stable request ID. If a required result is late, hold the boundary and measure the wait. Never let the fastest worker win a contested resource.
3. Process due events, evaluate goals, resolve competing claims and advance actions and movement using stable tie-breaks. A failed replacement route leaves the previous route intact if still valid.
4. Schedule new work for future ticks, then publish the completed state on the configured cadence. Use deterministic random streams keyed by purpose and stable identity. Logging, presentation and inspectors consume no simulation draws.

### What a replay must recover

Record from tick zero. Include the build and runtime, format versions, map identity and reproducible starting data, seed, settings, accepted inputs with their tick and order, and the stop tick. Capture any external result used by the simulation, including a model intention, its effective tick or a fallback. Replay uses the recording without a live model or network. Include changes to observer regions when they alter simulation detail. Camera smoothing and rendered frames stay outside replay. Include inspector focus and performance samples as diagnostic metadata only.

Periodically digest canonical state in stable ID order, including timers, random stream positions, outstanding logical requests, resources and claims. Exclude wall time, worker completion timing, transport buffers and diagnostics. Compare the first mismatching checkpoint and narrow to the first divergent tick and entity. Require matches on the same build and runtime. Across intentional rule changes, check the expected incident outcomes. Keep private recordings out of Git.

Fresh starts and reproducible replays work together. Later automatic saves will need a versioned checkpoint of all state needed to resume, including pending actions, scheduled events and random streams. Test restart against an uninterrupted run before enabling persistent worlds.

## World data and live changes

The [road compiler](src/network.ts) builds the same geometry from [placements](src/map.ts) on the server and in the browser. A [path](src/roadPath.ts) stores either two endpoints or three points on a circular arc. Station zero lies halfway along the path. Project road picks, access points, kerbs and lane offsets into this local frame. Fixed pavement sections keep edges stationary during crossing edits. Old cosine bends remain readable.

The [road tools](src/roadTools.ts) and [straight road snapping](src/streetDraft.ts) convert pointer positions into one proposed map. Only the browser snaps. An extension adjusts the centre and subtracts that shift from lot and crosswalk offsets to preserve world positions. Preview and commit use the shared validator. One undo entry contains the whole change. Snap settings, pointer positions and zoom stay out of recordings.

Each new road stores an explicit list of crossing offsets. The offsets place stripes and give pedestrians a preferred crossing route. Old version 1 maps without the list retain the original crossing rules during replay. The editor copies their visible stripes into explicit lists once, before any edit. Removing an intersection cannot resurrect a deleted stripe.

The compiler groups pairwise road contacts at a shared station before checking spacing. Each road contributes one arm at its tip or two along its length. One node owns the combined approaches and supplies the exact snap position to the editor. A straight continuation can become a junction when a third piece joins it. Removing the branch restores the original connection.

The [angled join compiler](src/pathJoins.ts) accepts endpoints on circular arcs and finds through intersections between straight centrelines. It sorts the arms by bearing and uses the narrowest gap to calculate the distance needed for sidewalks to separate. On a sharp fork, a rounded outer edge prevents the pavement folding through the centre. Rendering and collision use the same triangles. Automated vehicle clearance tests cover the standard perpendicular junctions.

At a standard perpendicular junction, a 9 m kerb radius and 3 m sidewalk width give two concentric arcs of 9 m and 6 m. Their shared centre is 13 m from both street centrelines. The compiler uses the same tiles for rendering, walking clearance, footprint validation and vehicle sweeps. A diagonal sidewalk guide helps pedestrians see the next crossing around the corner. A missing arm gets a continuous straight sidewalk.

The [lot compiler](src/lots.ts) takes independent width, depth, setback, side and entrance settings for each design. It finds the outermost sidewalk edge beneath the frontage. The lot stays rectangular and the two entrances follow the street at their far ends. Test the lot, walk and optional drive against other lots, access paths and streets. Preserve legal edge contact. A driveway crosses its own sidewalk but has to clear marked crossings.

For `travel: "lots"`, [walking routes](src/walking.ts) use the drawn sidewalk tiles and a weighted graph. Sidewalk links and marked crossings cost their length. Grass shortcuts and unmarked road links cost more. Each entrance has two sets of next steps for different levels of preference. A seeded 15% of pedestrians take shortcuts more readily. When separate roads have no nearby links, add sight lines across open ground and around building corners. Walkers choose another reachable lot after each visit.

[Surface geometry](src/walkSurface.ts) combines sidewalks, crossing tiles, walks and pads to guide routes and measure usage. The terrain underfoot determines speed. A walker on grass moves at 80% of cruising speed. A crossing starts on entering asphalt and ends on leaving it. Measure the exit against the entry side in the street's local frame. Count a complete traverse as unmarked if any part left the marked area.

The actual movement sweep checks other bodies, building walls and island limits. A row of slow neighbours can add a pair of temporary guides around its exposed end. They can extend beyond the preferred surfaces. They never replace the destination or waive collision checks. The same physical rules apply to new `travel: "free"` runs, where manual targets are allowed and the whole pad remains solid.

For lot trips, a follower yields behind a walker moving in the same direction. A wall between two people suppresses their steering influence. A sidestep that hides the next guide can add a temporary turning point around a doorframe. Both new segments must clear the walls, and the original destination remains in the route. Checkpoints distinguish the clearance radius of each detour. Replay alone can request the previous lot movement revision.

[Progress diagnostics](src/progress.ts) observe completed ticks. They track a half-metre improvement in both net displacement and distance remaining on the original route, independent of temporary guide changes. After three simulated seconds the delay appears in Stats. The peak and per-location totals survive resolution. These counters never feed back into the simulation. See [the replay fields](STAGE-2.1.8.md#replay-details).

A visit starts on exact arrival inside the pad. The walker stays in the collision grid and outgoing poses for the full timer. A wire status of `-2` marks a visitor. The inspector records the lot ID and tick countdown separately from blockage. Checkpoints include destinations, timers, crossing progress, totals and the remaining route.

For legacy free roaming, [navigation](src/navigation.ts) uses a grid for short steps and a bounding box tree for long sight lines. A final sweep against each expanded convex tile protects the unmarked asphalt and solid pads. The collision overlay clips to those same planes. Sparse sidewalk points keep route graph size independent of the number of tiles in a bend. A crossing uses its local direction to separate the two walking streams.

For up to 384 visibility nodes, precompute shortest paths as before. Beyond that size, build local visibility links, connect separated groups with clear sight lines and run A* on demand. A sealed block must have a pedestrian exit before the shared run starts. The server reports the problem and leaves the draft editable.

An open editor keeps the draft and history in the page through disconnects and changes to the shared run. A page reload still discards unsaved edits. The browser sends a complete map with `applyMap`. The simulation validates it and restarts for everyone using the seed and population active when it processes the request. Only the submitting connection receives `mapApplied` in its initialization message. Other browsers keep their editors open. A rejected draft leaves the current world intact. Save a replay before applying to preserve the previous run.

Run IDs still protect moves, selections, scenario resets and other controls that address a specific simulation. Applying a map is independent of that ID. A reconnect never submits a draft on its own.

### Traffic in plan view

[Stage 2.3](STAGE-2.3.md) combines a crowd and a fleet in one [traffic simulation](src/traffic.ts). Generation validates the island and builds the rear axle courses and pedestrian surfaces before installation. Navigation receives just the pedestrian routing world. All actors share the simulation worker, clock, observer protocol, inspection, performance capture and checkpoint schedule. A pure vehicle run skips the pedestrian routing job.

- **District capacity.** The editor and server share a 500-lot limit. Both driving modes allow up to 500 vehicles, subject to clear starting space. The [500-lot district](README.md#try-the-full-district) exercises both limits with 1,000 walkers. On maps above 32 lots, the walking graph connects separated groups with clear links across open ground and uses a bounded queue to find routes. Smaller maps preserve the existing path tie breaks.
- **Route storage and proximity.** Each driver's sampled path uses seven double-precision columns in one buffer. Generation transfers ownership to simulation. A spatial grid returns nearby IDs in stable order for following, vehicle sweeps and pedestrian previews. The same physical checks decide which movements are safe. Junctions index occupants by directed lane each tick.
- **Turn geometry.** Use a circular rear axle path when the centred outer front corner fits. For longer overhangs, join a tight initial arc to a wider exit arc with matching headings. Select the path from vehicle dimensions before applying a lane offset. Check the actual oriented body and the steering limit at sampled poses. The [vehicle tests](test/vehicles.ts) also sweep both curved roads from stop line to stop line.
- **Course geometry.** [Driving paths](src/driveCourse.ts) start from the directed links and the [tested turn shapes](src/turns.ts). Each rear axle path includes its own seeded side preference, a gradual return to centre at junctions, tangent headings and signed curvature. Check the full sweep between samples for kerb clearance and lane fit. [Trip generation](src/drive.ts) compares turn sweeps in opposing directions.
- **Motion.** Integrate speed at 60 Hz. Use the wheelbase and curvature for the equivalent steering angle. Look ahead to bends, a slower leader, an occupied turn or the next destination. Compare proposed swept bodies before committing any step. Ordinary circuit checkpoints advance without affecting speed. The brake test and arrivals at ordinary road goals each schedule a two-second dwell. The original single circuit keeps its opposing turn checks for comparison and playback.
- **Network circuits.** Starting from the outer circuit, close individual links and through movements with a shortest return path by link count. Assign the resulting circuits in turn, keeping both directions available. Validate each profile on its assigned route. Start on clear directed links away from crossings and junctions. A single lane can be shared by drivers on differently sized loops with opposite winding.
- **Independent destinations.** [The planner](src/destinations.ts) builds a directed graph per vehicle type from validated lane sections and connectors. A [turnaround](src/turnaround.ts) can connect opposite lanes at a clear end. Keep mutually reachable lanes together so every automatic choice has a way back. A shortest-path search uses physical length plus the current queue penalty. Count just the remaining approach and the part of the last lane up to the stop. A redirect retains any committed movement. The next trip starts at the same station and pose.
- **Driveway geometry.** In parking mode the [layout compiler](src/parkingLayout.ts) derives the drive, pedestrian path, walls and bays from the same parcel frame. The editor and renderer use that geometry too. The lane graph checks the approach for each vehicle model and lane variant. A destination names a lot. Only the driver at the entrance can occupy a bay.
- **Parking and merging.** [Parking](src/parking.ts) checks for a free bay, a shared aisle and clearance for the parked neighbours to get out. [Manoeuvres](src/parkingPath.ts) start at the actual lane pose. Reverse traverses the samples backwards while preserving the vehicle heading. A driver holds the lane at the driveway until the rear clears it, then requests a gap before backing into traffic. The leader check sees that opening while it is in use. Walkers still meet the full vehicle footprint, including while it is stationary. The replay includes bay assignment, phase, lane commitment, blocker and parking totals.
- **Vehicle ownership.** [Occupants](src/occupants.ts) assigns existing resident IDs to seats and controls door transfers. The shared crowd solver excludes seated residents from outdoor collision and steering, while their pose comes from the vehicle. On foot, a resident uses a local route to a lot or vehicle door. Parking departure requires the travelling party to be aboard. The simulation worker publishes the owner, party and current occupants without creating a second resident entity.
- **Replay of destination changes.** The simulation resolves clicks on a tick, logs accepted commands and checks the goal, selected links, lane variant and driver dynamics. Generation transfers shared piece buffers once per graph. The simulation worker resolves a vehicle request against the current approach, braking distance and queues on its command tick. Pedestrian navigation jobs continue in the navigation worker. The client receives the selected path and stats. No graph search runs in the browser.
- **Intersection priority.** Generation compares circuit sweeps at each shared junction. Destination runs cache conflicts between connector and model pairs as they arise. [Junctions](src/junctions.ts) reads one fleet snapshot before any vehicle steps. Drivers with insufficient exit space hold at the approach. Conflicting movements respect an existing commitment, then arrival at braking range, movement type and stable ID. An accepted step beyond the last service braking point commits the driver until its rear clears the rounded kerb. A pedestrian can still interrupt a turn. Record arrival order and commitment in the replay hash. The camera and inspector never participate in a decision.
- **Delivery.** A driving initialization identifies each vehicle by catalogue index. In a mixed frame vehicles come first, then walkers. One atomic packet carries all X/Z positions and blocker IDs, with headings and brake lights only for the vehicle prefix. Pedestrian-only frames retain the original layout. The browser interpolates heading across the angle wrap. A replay rebuilds the course from the saved map, settings and seed, then checks the evolving state and telemetry.
- **Marked crossings.** Generation uses the same kerb-to-kerb tiles as the walking surface. For each course it finds where the first vehicle corner enters and the last leaves. Drivers approach an occupied crossing from either lane with a one-metre stopping margin. A complete stop starts a separate count for each driver. After three different walkers clear the road, the requested speed rises at 0.7 m/s² to a maximum of 1 m/s while the crossing stays occupied. All braking and collision tests still apply. Empty crossings release the driver immediately. The replay includes the crossing state in the checkpoint hash. Stage 2.3 and 2.3.1 recordings retain their earlier movement rules.
- **Pedestrian clearance.** A moving vehicle's accepted position and heading influence nearby walkers' preferred steps. Walkers slow their approach, then step away from a nearby side or front corner. They keep the component along the vehicle where possible. The crowd caps the step at each walker's speed and checks it against obstacles, other people and vehicle sweeps. A stopped vehicle stays solid. Its possible future turn does not reserve space against a walker.
- **Local detours.** In new mixed runs (`mixed4`), [vehicle obstacles](src/vehicleObstacles.ts) use the accepted poses for this tick. A group bypass must clear current vehicle bodies, walls and bounds. Discard its temporary points if traffic covers the route. Build the whole pedestrian grid before choosing detours. If another person fills a temporary gap, rejoin the original leg only when a wall does not obstruct it. Near a stopped vehicle, test paths around the expanded, rotated corners and use the first visible corner to steer. Recompute that direction every tick. Preserve the real destination and exact arrival test. Both route modes share the same rules. Playback of `mixed3` preserves the earlier steering, including the network-only bumper sidestep.
- **Shared space.** Drivers preview their actual course with the current crowd and short projections of pedestrian motion, including people outside marked crossings. For forward-only trips, a conservative bound around the upcoming swept path lets the preview skip empty stretches. Changing course invalidates the bound. The crossing check and final physical sweep always run. The fleet sweeps against pedestrian starting positions, then each walker checks the accepted vehicle sweeps as well as walls and neighbours. A rejected contact step is distinct from an overlap of committed bodies. Traffic counters never choose who moves.
- **Diagnostics.** Record the intended movement, blocker and progress. Inspect both directions, late arrivals and the full chain of waits. A legitimate queue may persist. No watchdog can move a traveller, release an occupied space or count a blocked trip as complete.

### Levels and later edits

The current street map uses X and Z in metres on a single level. When adding floors, use stable level IDs and a signed vertical coordinate with an explicit unit and range in the wire format. Associate walkable surfaces and occupancy with their level. Overlapping floor plans must allow separate occupants above and below one another. Connect levels through explicit routes such as stairs. Show one floor at a time in 2D. Round-trip a basement, a rooftop and a tall tower in tests. Preserve local positions and floor connections when rotating a building. Partition spatial queries into cells so a larger island need not scan every lot.

A versioned scenario identifies the generator and seed or authored map, catalogue versions, population, fleet, time settings and controlled events. Server, editor, scenario creator, benchmarks and replays use this format. The compiler derives walkable surfaces, openings, crossings, collision shapes, vehicle clearances, approach and use positions, and render descriptions from the same roads, lots, spaces, access rules and modular placements. Replacing a mesh cannot move a door.

For an edit, compile a candidate against the current revision. Validate entrances, clearance, affected occupants, claims and connections. Reject a conflict with a reason and preserve the working world. Commit a valid revision atomically at a tick boundary, invalidate affected routes and reject stale results. A future demolition must account for occupants and possessions before it can take effect.

## Residents, resources and movement

| Question | Responsible system |
|---|---|
| What do I think is possible? | Personal knowledge records source, time, confidence and emotion. Someone may remember yesterday's queue or believe a rumour. Only the world knows actual occupancy. |
| What do I want? | A goal planner scores needs, preferences and obligations, then builds a short plan. Reconsider on arrival, interruption, deadline or a relevant event. Keep the goal if one attempt fails. |
| What can I use here? | Spaces expose activities, permissions and opening hours. Objects describe approach, capacity, use positions and contents. Separate home and job assignments, queues, temporary claims and actual occupancy. |
| Can I get there? | Navigation proposes a path. Simulation validates and executes crossings, doors, stairs and vehicle interactions. Its collision data determines real progress and arrival. |
| What actually happened? | One action controller validates, starts, interrupts, completes and cleans up actions. Transfer a resource or change a need exactly when the action earns it. Release a claim on a valid lifecycle event. |

For example, a hungry resident can choose a bakery without knowing whether a chair is free. **Choosing a destination grants no seat.** Once inside, the resident can attempt a reachable seat claim under the venue's rules. On failure, remember the rejection, leave hungry and reconsider available food sources. A second café supplies the same activities through data. No special meal-routing branch is needed.

Use typed arrays for frequently updated movement data and a spatial index for local queries. Wake sleeping and seated Sims on relevant events. Test swept movement against thin obstacles. Genuine gridlock and poor choices can persist. An inspector may flag a long wait, but a timer alone cannot release a live claim, move a resident or award a meal.

Give the future Boss only personal observations and memories. Model requests run asynchronously. Validate returned intentions through the ordinary planner and action rules. If an answer is stale or unavailable, continue with local planning. Watching someone speak cannot change what the participants learned.

## Distance, performance and observation

Start the movement benchmark at full detail. Keep it as a comparison when adding distance-based simulation. A resident moves gradually between these levels, using separate entry and exit distances to avoid repeated changes near a boundary.

| Level | Work performed |
|---|---|
| Nearby | Full movement, collision, perception and object interaction. |
| Intermediate | Simplified movement along the actual route, preserving elapsed time and checking consequential boundaries. |
| Distant | Scheduled or statistical activity with individual state. Scarce resources and contested interactions still pass through the authoritative rules. |

Use the highest detail required by any of the two to four players. Promote in advance along a player's approach. When jumping to a distant Sim's eyes, prepare the new view through intermediate levels before displaying it. Preserve route progress, identity, needs, possessions, relationships, claims and pending actions through every change. Resolve contested interactions at sufficient detail before granting anything. An inspector selecting an ID does not pin it at full simulation.

Track the number of Sims and cost per level. If the server falls behind, expose and optimize the bottleneck first. Then benchmark any further distant simplification against the same scenarios and report losses. Keep nearby simulation intact. Record the policy in the scenario and any run-time changes in replay. Graphics quality, weather effects and frame rate remain local. At high altitude the browser draws terrain and simplified buildings only.

## Developer mode

Build tools alongside the systems they inspect. In Stage 2.4, **J** cycles through intersection views and **V** follows the last vehicle. **Mixed traffic** and **Vehicles** open scenario settings, **B** toggles stall details and performance readings, **G** opens scenario settings and **E** opens the map editor. Use the route and collision overlays, pause, step, inspect a walker and export a replay.

Add timing graphs, controls for both clocks, object inspection, replay playback, a controlled scenario creator and test edits for needs and personality as those systems arrive. **V** will follow vehicle wait dependencies. **N** will explain a resident's decision history, alternatives, actions, blockers and failures. Keep all mutations on the recorded command path. Read-only inspection must leave replay results unchanged.

[Development plan and acceptance tests](PLAN.md) · [All design decisions](DECISIONS.md)

### Public transport (Stage 2.6)

Authored stop IDs, stop side/station and ordered cyclic route IDs are part of the world map. The bus bay compiler displaces the sidewalk around its asphalt apron and adds a shelter. Bus-specific lane-to-bay curves and the forward merge are separate from through-lane routing. A bus retains one vehicle identity and its driver; each resident has at most one current seat. The transport controller lets eligible waiting passengers approach the parked bus together, even while unloading, then resolves individual physical door transfers before movement. The shared swept-body solver moves pedestrians and vehicles. Rider itineraries, routes, stop occupancy, waiting positions, counters and boarding state are checkpointed and exported. The traffic rules still allow a real congestion event to persist. See [Stage 2.6](STAGE-2.6.md).

### Multi-lane traffic (Stage 2.6.1)

Roads may author `lanes: 4`; omitting it retains the 14 m two-lane profile. The 22 m avenue has two 4 m lanes in each direction and 3 m sidewalks. Every surface compiler shares the profile dimensions, including pedestrian crossings, lots, parking and bus-bay frames. Existing road IDs and two-lane route IDs remain stable. Straight changes of width use a tapered ribbon.

The point-to-point graph distinguishes outer and inner lanes. On straight runs it introduces virtual connectors in clear space away from crossings, lots, bus bays and junctions. These do not alter the map or add signals. Lane switches use tangent-continuous, swept-body-checked paths; vehicles route toward the appropriate approach lane before turns. A staggered decision can reroute around a slower leader to the same destination, then move right when a gap opens. Connector conflicts and exit occupancy use the existing junction controller; the final physical sweep is still authoritative. In replays, lane changes and replans are recorded in vehicle statistics. These are finite safe changing sections rather than arbitrary mid-curve weaving; the 2D phase allows us to study additional gap selection before more complex traffic rules.

### Authored traffic controls (Stage 2.6.2)

[Control placement](src/controls.ts) is shared by the editor, map validator and simulation. A stop or yield sign identifies the inbound road, direction and world junction point, rather than a generated graph ID. A signal controls every inbound approach of one real junction, including mixed-width approaches; lane-change connectors and two-arm tapers are not intersections. A crossing control identifies one existing marked crossing. Deleting its road or the crossing removes the obsolete control; the map format remains version 1 with an optional controls array.

[Signal state](src/signals.ts) belongs to the authoritative fleet. Clock transitions are tick-based; opposing approaches share green, amber permits drivers that cannot normally stop, and junction all-red is fixed at two seconds. The next approach group receives green on schedule even if a vehicle remains committed; junction priority and collision checks still enforce safe movement. A stop sign requires one second stationary at the entry line; signed approaches yield to conflicting priority traffic as well as the regular exit and swept-body constraints. Pedestrian buttons are requested by a Sim headed toward the marked crossing. Vehicle clearance precedes WALK, and pedestrians already on the crossing may finish before green resumes. Uncontrolled asphalt and sidewalks remain traversable. The physical vehicle and pedestrian sweeps remain authoritative even when the signal permits travel. Control waits do not require watchdogs, forced movement or relocation.

Server statistics publish control counts and individual head colors alongside traffic metrics; decisions participate in replay hashes. The browser draws status rather than choosing it. Point-to-point routes are required on controlled maps. Junction signals are fixed-cycle; the separately authored pedestrian gates retain clearance and on-demand requests; adaptive timing and emergency priority are later work.
