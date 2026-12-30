# SimIsland development plan

**Functional before pretty.** Keep the island in 2D until pedestrians and vehicles work together under load. Build roads, pedestrian trips, vehicle traffic, parking, buses and detailed indoor access in that order. Keep the 2D view permanently for engineering and debugging when 3D arrives.

[Design decisions](DECISIONS.md) · [Technical architecture](ARCHITECTURE.md) · [Current handoff](README.md#thinker-checklist)

**[Stage 2.6.2.4](STAGE-2.6.2.md) is ready for Thinker.** The pedestrian-actuated signal clock advances independently of crossing occupancy. The 9 m fire engine and larger Four-lane and Controls labs remain available, along with manually placed stop/yield signs, independently timed junction signals, pedestrian calls and mixed-width turns. Emergency vehicles are next. All traffic work remains in 2D.

**The longer Stage 2.3.2 run uncovered a deadlock.** All 12 vehicles were moving at tick 58,046. By tick 136,965, all 12 were stopped and 579 pedestrians were stalled. A crowd detour had aimed inside pickup #3. Keep the small regression and the one-hour checks alongside the [intersection checks](STAGE-2.4.md).

**Stage 2.1 passed its LAN replay check.** The five-street recording reached tick 88,692 with 92,064 completed trips, two redirects and all 1,482 checkpoints matching. All 1,000 walkers finished a trip in the final five minutes. All 21 crossings carried traffic in both directions. Keep the [original network](STAGE-2.1.md) available in the editor.

**Stage 2.0.1 passed the LAN test.** The 23-lot run completed 141,093 trips through tick 132,974. Every one of the 1,000 walkers completed a trip in the final five minutes. Colossus recorded zero late ticks and Thinker received all 66,488 expected updates. All 2,228 replay checkpoints matched, including ten redirects. Keep the [crossing regression](STAGE-2.0.1.md) alongside new network tests.

## What starts fresh

[AIsland](https://github.com/Arnbargler/AIsland) and [AIworld](https://github.com/Arnbargler/AIworld) remain playable references. Write new code, maps, models, textures, network messages and tests. Carry forward lessons, failure cases, measurement methods and visual references. Describe a regression in plain language and recreate it in SimIsland. Old recordings belong with the build that produced them.

The first island is 1 × 1 km. Allow room for 5 × 5 km and 5,000 residents over time. A thousand moving shapes establish a movement baseline. A thousand people with homes, jobs and journeys are a separate test.

The cost of starting fresh is rebuilding roads, buildings, lighting and inspectors. Judge the payoff when adding the **second** example of a feature. If a new café needs changes to the planner, navigation and hunger code, stop and fix the underlying design.

## One place to develop and test

- Agree on the objective, limits and acceptance checks for each phase. Work independently inside those limits. Review the evidence and outstanding problems before starting the next phase.
- Colossus pulls `main`, builds the project and runs the server. Thinker opens the browser client served by Colossus. Hand off runnable milestones on `main` and tag accepted builds for rollback.
- Keep the plan current. Each handoff names the tested commit, commands, checks, measured results, remaining issues and next proposal. Resolve experimental switches by keeping a useful setting or removing the experiment.
- Use one versioned scenario format for live runs, developer controls, tests, benchmarks and replays. Compile generated and manually placed worlds the same way.
- Use plain, distinguishable geometry. Reserve catalogue production and visual polish for after the city test.

## Build sequence and acceptance checks

The 2D traffic sequence below supersedes the earlier proposal to build interiors immediately after Stage 2.0.1. Review the evidence at each step. A test can expose a genuine jam. Keep the replay and explain the cause without using a watchdog to clear it.

| Stage | Deliverable | Evidence for review |
|---|---|---|
| 0 · Foundation | A TypeScript project, Node.js supervisor, four working threads, minimal Three.js browser and a versioned scenario. One shape travels around one obstacle. | From a clean checkout, generate the world, issue a destination, see the route executed in the browser, then reproduce the run headlessly from tick zero. See the [first brief](#first-implementation-brief). |
| 1 · Movement and replay | Scale the same engine to 1,000 selectable shapes with stable IDs, fixed steps, swept collision, B and G, pause, step, overlays and incident export. | Run open space and a crowded passage. Check bounds, thin walls, overlap, completed trips, sustained blockages and delivery. Change one destination and detect the first divergence. Measure with two and four LAN observers. |
| 1.1 · Steering | Score safe movement against the intended direction, smooth turns and allow slowing or waiting. Preserve real queues. | Repeat the seed-42 runs. Check arrivals for every ID, reversals, distance without progress, clearance, replay and timing. |
| 1.2 · Crossing traffic | Yield to nearby crossing streams. Allow safe deviations and repair obstructed legs while keeping the destination. | Recreate the three redirects. Verify the selected shape reaches its exact goal, trips continue late in the run, every step is safe and the new recording matches. Keep the sealed queue test. |
| 2.0 · District and map editor | One square kilometre, two blocks, a two-lane residential street, sidewalks, a movable crossing and numbered lots. Save, reload and apply a draft to a new 1,000-shape run. | Check matching starter and loaded worlds. Move a crossing and rotate a street with its lots. Validate real route clearance, atomic replacement, stale controls, arrivals and standalone replay. |
| 2.0.1 · Crossing traffic | Let walkers slide along clear kerbs and spread out when passing in opposite directions. Recreate the 23-lot layout in the editor and tests. | Complete 89,891 ticks. Check every walker still arrives in the final five minutes, both directions keep flowing, all steps have clearance and replay matches. |
| 2.1 · Road networks | Connect perpendicular streets at corners, T-junctions and four-way intersections. Join sidewalks and mark crossings on the approaches. | Draw, save, reload and apply a network. Check routes and clearance on both axes, through successive crossings and around corners. Reject illegal edits. Measure sustained foot traffic and verify replay. |
| 2.1.1 · Road engineering | Fit curved two-lane streets, round junction corners, connect variable lots and test legal turns for five vehicle sizes. | Move a crosswalk without moving a building. Check sidewalks and driveways, reject overlap, inspect stop lines and compare vehicle sweeps at different lateral positions. Verify pedestrian trips and replay on the new layout. |
| 2.1.2 · Street scale | Use a nine-passenger minibus, 3 m sidewalks and an independent kerb radius. Fit long vehicles using tangent arcs. | Check every vehicle on each junction movement and both bends. Vary the lane position and retain warnings for unsafe offsets. Repeat the walking and replay tests. |
| 2.1.3 · Street editor | Choose straight or curved pieces, shape a bend in the map and preview clearance. Snap nearby ends, align short gaps, continue a street and form junctions. | Build and edit a loop without typing coordinates. Undo a join in one step. Save, reload and apply. Verify pedestrian routes, lane continuity, turns and replay. Review street construction on Thinker before Stage 2.2. |
| 2.1.4 · Road pieces and crossings | Remove the eight-road limit. Draw any bearing, fixed diagonals, curves through an apex and soft left or right bends. Place every new crosswalk by hand. | Build more than eight roads. Save and reload zero, one or several crossings. Check angled joins, curved lots, pedestrian clearance, a sealed block and replay. Review construction on Thinker. |
| 2.1.5 · Shared junctions | Add branches at an occupied corner, a seam, a full junction or the side of a circular arc. Size forks using the space available for sidewalks. | Connect two occupied corners in both directions. Check counts, paving, pedestrian access, undo, save and replay. Observe how manual crossings affect queues. |
| 2.1.6 · Editor reconnects | Keep local edits and undo history independent of the shared run. | Change the run from another browser or restart the server. Apply the open draft after reconnection and verify the installed map and replay. |
| 2.1.7 · Sidewalks and visible visits | Favour sidewalks and marked crossings, allow detours over grass and unmarked roads, and enter lots through pedestrian doors. Keep visitors visible and selectable. | Run the two-lot case and 1,000 walkers on Road lab. Check clearance, detours around groups, marked and unmarked crossings, exact arrivals, visits, departures, counters and replay. |
| 2.1.8 · Pedestrian congestion | Review queues at entrances, corners and crossings using recorded runs. Refine yielding and passing under load. | Track sustained waits and throughput by location. Keep real jams reproducible. No watchdogs or forced moves. |
| 2.2 · Vehicle movement | Give vehicles physical footprints, destinations, steering, acceleration, turning radii and braking. Vary position smoothly within the lane by driver and situation. | Drive a turn in both directions. Measure the swept footprint, clearance and stopping distance at several speeds. Repeat the recorded trip. Review long vehicle turns before testing the four-lane street. |
| 2.3 · Mixed traffic | Put pedestrians and vehicles on the same map and clock. | Test an occupied crossing, an approaching car and a turning vehicle. Trace braking, clearance, waits and resumed travel for both modes. Distinguish impacts from clipping. |
| 2.4 · Intersections and right of way | Resolve conflicts between through traffic, turns and pedestrians. Show who is waiting for whom in the vehicle inspector (V). | Replay different arrival orders and simultaneous approaches. Check priority, committed movements and blocked exits. Preserve a genuine gridlock for inspection. |
| 2.4.1 · Stopped vehicles | Route around a stopped footprint and reconsider temporary detours as traffic changes. Preserve the trip destination and crossing rules. | Recreate the three blocked walkers. Test 12 vehicles on the single loop and 24 and 48 on the network with 1,000 walkers for one hour each. |
| 2.4.2 · Larger districts | Raise both the lot and vehicle limits to 500. Keep physical clearance, individual driving paths and recorded replay behavior. | Load and save 500 lots. Exercise both traffic modes, inspect the last actor, verify a mixed replay and reject requests over the limits. |
| [2.4.3 · Point-to-point driving](STAGE-2.4.3.md) | Give each driver a reachable destination. Find a path by lane distance, legal turns and current queues. Keep circuit tests. | Reach a selected road or lot frontage, turn around at a dead end and depart again. Reject disconnected goals safely. Replay a change of destination mid-turn. |
| [2.5 · Driveways and parking](STAGE-2.5.md) | Connect the street to single and double driveways, small car parks and larger sites with internal aisles. Test parallel and angled spaces, forward entry and reversing. | Drive across a busy sidewalk, yield, manoeuvre into a space and pull out. If a space fills en route, find another on arrival. No advance reservations. |
| [2.5.1 · Ownership and occupants](STAGE-2.5.1.md) | Give vehicles persistent IDs, owners, positions, seats and occupants. A pedestrian walks to an accessible vehicle door and gets in. Passengers can ride along. | Track each person and vehicle exactly once. Verify walking to a parked car, boarding, capacity, unloading, a blocked door and finding the same car later. |
| [2.6 · Bus routes and stops](STAGE-2.6.md) | Draw routes and stops in the editor. Use the 6 m, nine-passenger minibus. Connect walking, waiting, boarding, riding, transfers and onward walking. | A full bus leaves someone to wait for the next service. Trace each passenger, check the doors and reproduce the bus incident below. |
| [2.6.1 · Four-lane roads](STAGE-2.6.1.md) | Add the 22 m profile to all editor pieces. Route by physical lane, choose turn approaches, merge at tapered two-/four-lane joins, pass slower vehicles in available space and return right. | Check all five vehicle bodies, crosswalks, curbside lots, parking and buses. Replay lane changes without position jumps. |
| [2.6.2 · Traffic controls](STAGE-2.6.2.md) | Author stop and yield signs, traffic lights and pedestrian buttons. | Compare the same approaches under different controls and traffic volumes. |
| 2.6.3 · Emergency vehicles | Add emergency priority, yielding and pull-over behavior. | Check that emergency vehicles can progress without teleporting other traffic. |
| 2.7 · Mode choice and trip demand | Choose between walking, driving and bus service using available routes, travel cost and preferences; keep destination and person identity through each leg. | Compare trips across several maps and seeds, including full parking and missed buses. |
| 2.7.1 · Building footprints and interiors | Assemble a house, convenience store and flats in plan view. Reuse walls, windows, doors, stairs and furniture placeholders with interaction points. Use each design's actual lot size. | Place, rotate, save and reload each design on straight and curved frontages. Follow two-way traffic from sidewalk to door to use point. Reject blocked entrances. |
| 2.7.2 · Floors and access | Connect floors, basements and roofs with stairs and a basic elevator. Carry signed heights through simulation, networking and replay. | Follow a visitor below ground and up to the roof. Account for the elevator wait. Separate people at the same X/Z on different floors. |
| 2.8 · Combined 2D review | Run 1,000 people through several simulated days of home → work → shop → home by foot, car and bus. Use simple trip schedules. | Compare arrivals, missed trips, waits, collisions, occupancy, replay, memory, server timing and client delivery across seeds, layouts and a deliberate overload. Explain stalls and review results before starting 3D. |
| 3.0 · Introduce 3D rendering | Add a second view of the same running simulation. Keep the 2D engineering view available. | Switch views mid-trip without restarting. Check identical positions, routes, occupancy, clocks and replay outcomes. Measure rendering cost separately. |

### What the 2D review should establish

Follow one person through the entire trip and account for the time spent walking, waiting, riding, parking and entering buildings. Compare per-person progress with total throughput. A moving queue is acceptable. A route that never reaches its goal because the geometry or ownership state is wrong needs a reproducible case. Preserve genuine gridlock for inspection. Never teleport, delete or silently rescue a traveller.

Keep the first 3D pass simple. Use the same server, geometry, simulation clock, selection, commands and replay. Detailed art, personality-driven behaviour, LLM decisions and a fuller economy can wait until these systems work together.

### After Stage 3.0

The longer-term goals remain. Agree on stage numbers and scope as the traffic and rendering tests establish what works.

- **A day in 24 lives.** Run the [first neighbourhood](#first-playable-neighbourhood) with routines, local knowledge, real food and object contents. Follow wake-up through bedtime with the resident inspector (N) and controlled scenarios. Replay the four incidents below. Trace a home meal from ingredients to washed dishes. Account for missed meals, sleep, shifts and unfinished journeys.
- **Reuse.** Add a second mixed-use layout with a rotated café, flats and an elevator using catalogue data and reusable parts. Connect daily plans to the existing cars, parking and buses. Check tall-floor trips, transfers and access.
- **City and week.** Scale named residents through 100, 500 and 1,000 with representative traffic. Establish full-detail costs, then add gradual simulation levels. Run seven civil days and probe 2,000 on the way to 5,000. Compare daily outcomes by person, worst waits, failed plans, outstanding queues, memory, delivery and rendering. Explain outliers with replay. Test overlapping and widely separated players. Report the largest population meeting the targets.

### Later work in smaller steps

After the city test, pick one topic per review. These are proposed dependencies for the longer-term choices in [the decision record](DECISIONS.md).

- **Presentation.** Start with one contemporary street at ground level and from altitude. Test interiors, light, shadows and reflections across presets before producing a catalogue. Add character variation and skeletal interactions against existing use positions. Replay the same access and movement cases at different quality settings. Report Thinker and integrated GPU performance separately.
- **Continuity and construction.** Prove a save and restart can continue the same day. Then develop physical player ownership, live renovations, safe demolition, road changes and autonomous building. Reuse the compiler for procedural plans, a separate building designer and more varied terrain.
- **Society.** Build from observations to memory, skill, relationships and gossip. Add households, life cycles, the economy and institutions as their resources and consequences become testable. Start AI leadership with one Boss before competing organizations.
- **Transport.** Extend the tested walking, car and bus trips with driver behaviour, congestion-aware replanning during a trip and crash response. Add the remaining modes from decision 31 individually. Verify that a trip accounts for its passenger, vehicle, elapsed time and cost at each transfer.

## First playable neighbourhood

Build two plain blocks with a crossing, a small house design, flats over a bakery, another café and a workplace. Repeat buildings to provide beds for 24 named residents. Give them different speeds, wake times, preferences and shifts. Start at home before the morning rush. Use functional doors, stairs, furniture and visible paths.

One clock test uses **24× civil time**. At 1.5 m/s a 300 m walk takes 200 physical seconds, or 80 island minutes at that setting. Include crossing and indoor delays in a departure estimate. Let a resident underestimate the trip, arrive late and learn. Change only civil time in the test and verify that nobody starts sprinting. Select normal play rates after measuring a day.

### Four incidents the neighbourhood must explain

| Situation | Expected behaviour | Evidence |
|---|---|---|
| Two hungry neighbours, one chair | Both may travel. Only a customer already inside can claim a reachable seat. One eats. The other leaves hungry, remembers the rejection and tries the café or home. | Trace entry, claim, consumption, release, departure and hunger. Reverse the arrivals. Delay a route response while holding its logical commit tick fixed. Worker timing must not change the winner. |
| The bakery closes | Customers can leave. Staff can finish and exit. Residents reach the flats without entering the kitchen or crossing a locked shop. | Check entry and exit by role before and after closing. |
| A nearby workplace lies across a long block | Walking distance and the available crossing affect departure. A delay remains visible. | Compare expected and actual duration, arrival, work time and the reason for any missed shift. Show how two residents can learn different things about the same place. |
| A bus and pedestrians block one another | Occupancy and right of way govern the outcome. A genuine jam may persist. | Trace the wait chain in V from Stage 2.6. Repeat with resident intentions in N when available. Compare replay with inspectors open and closed. |

Run a separate full-restaurant case with no reachable alternative. The resident must remain hungry and explain why. **No watchdogs.** A resident can decide to leave. A timeout alone must never grant food, clear a valid claim or move someone.

Repeat the chair case when adding distance-based simulation. Have two players approach from different directions, switch to a distant Sim's eyes during contention, then disconnect one observer. Check that the remaining player retains nearby detail and that no seat, meal or inventory item is duplicated or lost. Replay the recorded changes in observer regions.

## Measuring success

| Measure | What to record |
|---|---|
| Colossus simulation | At normal physical speed, target 60 Hz with 16.67 ms per step. Report achieved rate, mean, p95 and p99 step times, late ticks, cumulative delay, worker waits, queue sizes and memory growth. |
| LAN and Thinker | Start at 30 updates/s. Measure received updates, gaps, bytes per client and frame times. Target sustained 60 FPS at 1920 × 1080 with reasonable quality. Compare a busy crossing with the whole island. Include 3D views from Stage 3.0. |
| Minimum client | Test an older Intel integrated GPU such as the i5-9500T at reduced quality. Record resolution, settings, frame times and usability separately. No minimum frame rate has been established on that machine. |
| Behaviour | Count distinct arrivals in the final minutes, trips per traveller, crossings by direction, queue lengths and longest waits. Later add work, meals, sleep, cancellations, retries and unmet needs. Show worst cases alongside averages. Compare an adequately supplied neighbourhood with deliberately overloaded cases. |
| Reproduction | Record build, runtime, map, initial settings, seed and ordered inputs. Compare state digests at fixed ticks. Identify the first divergence. After an intentional rules change, compare incident outcomes. |
| Scale | At 24× civil time one week covers seven hours of physical simulation. Run headless without real-time pacing while retaining every physical step. Benchmark live delivery separately. Report distant simplifications and compare their outcomes to full detail. |

## First implementation brief

**Stage 0 passed its initial review.** The first LAN recording matched all 57 checkpoints through tick 3,248. See the [original measurements](STAGE-0.md). The acceptance criteria below cover the original one-shape experiment.

1. Document clean installation, start, test and headless replay commands. Serve the browser locally. Report the running build, runtime, scenario, seed and tick.
2. Start the four workers described in [runtime and ownership](ARCHITECTURE.md#runtime-and-ownership). Generate a bounded world with one obstacle. Send a destination from the browser, plan around the obstacle, advance in fixed steps and show the movement.
3. Record the accepted command and export a replay. Run it offline with no browser. Require matching state digests at the same ticks on the same build and runtime. Change the destination and require a detected difference.
4. Delay a navigation result and verify the same outcome with the wait visible in timing data. Report worker activity, step times, publication and receipt rates, displayed FPS and known limitations.

The [Stage 1 handoff](STAGE-1.md) describes how these checks scale to 1,000 shapes. The [first editor](STAGE-2.0.md) now uses those same shapes. Residents and detailed assets remain in later stages.
