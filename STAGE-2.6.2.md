# Stage 2.6.2 — Traffic signs and signals

Keep the simulation in plan view. Road widths remain 14 m and 22 m including the two 3 m sidewalks, and individual lanes have 4 m spacing. The existing lane graph and swept geometry handle two-/four-lane T-junctions, crossroads and straight width transitions.

## Thinker test

1. Start Colossus, hard-refresh Thinker, and check **Stage 2.6.2.2**.
2. Open **G → Travel → Mixed traffic → Controls lab**. Use 160 residents, 65 vehicles, seed 42, 40 km/h, Mixed fleet. Point-to-point driving is required; bus service is available. The expanded lab includes nine roads, 16 junctions, three junction signals, two stop signs, two yield signs and two pedestrian signals.
3. Press **J** to view an intersection. Watch the stop line, the signal heads and the vehicle inspector. **B** shows control stops, phase changes, requests, WALK phases and current holds. The normal clearance and contact diagnostics remain in place.
4. In **E → Signs & signals**, choose a control from the icon palette. Cyan guides mark inbound arms for signs; click near an arm or its stop line. Click the junction centre for traffic lights, or an existing marked crosswalk for pedestrian signals. Placing the same kind again toggles it off; selecting the other sign replaces it. A junction light replaces its individual signs. Erase the lights before placing a separate stop/yield sign there. Erase with the existing tool or undo.
5. Save your map, apply and restart. Under **G → Current island**, select the desired travel mode. The old top-bar Mixed traffic and Vehicles shortcuts are removed, not the modes themselves. Export the replay to retain the layout, control decisions/checkpoints, traffic metrics and performance.

## Behavior

- Stop signs: stop at the inbound line for one second, then yield to conflicting priority traffic and wait for a clear exit.
- Yield signs: no mandatory stop if there is room and no priority conflict.
- Junction signals: opposing approaches share green where their headings match. Fixed green 18 s, amber 3 s, all-red 2 s, then the next group, independent of vehicle commitments. Existing turn and exit rules continue to apply.
- Pedestrian-actuated signals: a Sim approaching the marked crossing presses the button automatically. The vehicle green lasts at least 8 s, followed by amber and all-red clearance. WALK lasts long enough for the crossing width at 1.2 m/s, plus 3 s. The timed WALK and clearance phases finish regardless of crossing occupancy. A Sim already on the roadway can finish, retreat or walk around a stationary vehicle; a green indication never overrides actual vehicle/pedestrian safety.
- Physical safety still takes precedence over permission. The controls do not wall off sidewalks or prohibit ordinary jaywalking outside the controlled crossing. Unmarked crossing behavior is unchanged.
- Control icons in pedestrian-only mode are static; live signals belong to a vehicle or mixed run. Junction lights are simple cyclic phases, not yet adaptive, coordinated or individually timed. No automatic controls are placed on newly drawn roads.

## Stage 2.6.2.1 — follow a diverging turn

The Signs & signals palette now uses four icon cards like the Roads pieces. Through drivers no longer hold the whole shared approach against a following right turn. The controller calculates a moving limit from the leading vehicle's remaining swept path and the turning vehicle's actual body and path; ordinary following, blocked exits, signal phase clearance, and physical collision checks still apply. A stationary leader can still hold the follower in the shared space. Conflicting cross traffic still uses normal movement priority.

Tests reproduce a queue of two straight-going cars and a right-turning third car on both road widths: the small turning car remains moving and passes its entry while the through drivers still have active commitments. All five models are checked for physical separation and early commitment on both widths. The stopped-leader case verifies that real obstruction still delays a turn.

## Stage 2.6.2.2 — independent intersection signal timing

The 8h31m seed-42 replay from Stage 2.6.2 revealed two fire engines blocking each other at the main junction after roughly 49 minutes. All-red was subsequently held indefinitely by the committed turn. The junction signal clock now advances every 23 seconds per approach group (18 green, 3 amber, 2 all-red), even if a vehicle remains committed. Vehicle movement priorities, driver following, collision checks, geometry and pedestrian-actuated signals are unchanged. This does not promise that the original physical blocking can never occur. No forced recovery or watchdog is added; possible future recovery services such as tow trucks are a separate feature.

## Stage 2.6.2.3 — shorter fire engine and expanded avenue lab

The engine is now 9.00 m long (5.15 m wheelbase, 1.10 m front overhang, 2.75 m rear overhang), still 2.50 m wide. Only the front overhang changed; steering, axle spacing, speed and collision rules remain unchanged. Fleet revisions now end in -engine9; replay verification selects the old 10.15 m geometry for recordings made before this change, while new live runs always use the shorter engine. Other historical rule changes may still require the original build. A regression sweeps the recorded opposing-engine turn at 1 mm station intervals against the original stationary 10.15 m engine, requiring 0.35 m separation in the conflict check and positive kerb clearance. The tight bend warnings are recalculated for the new envelope.

The Four-lane lab now spans a grid with seven roads (four avenues and three two-lane roads), nine junctions, a mixed-width transition, 50 varied-size lots with parking, 18 crosswalks, and 14 bus stops. Two bus routes share two stops and operate five minibuses. Several long four-lane links intentionally remain clear of frontage, crossings and bays for lane-change testing. The Controls lab is now a separate 4-by-4 road grid: nine roads, 16 junctions, 40 lots with parking, 24 crosswalks, 14 stops on two bus routes, three signalized junctions, two stop-controlled approaches, two yield-controlled approaches and two pedestrian-actuated crossings. The original smaller Controls lab is retained as a regression fixture for the exact standoff. Use **G → Mixed traffic → Four-lane lab**, seed 42, 160 walkers, 65 vehicles, 40 km/h, and enable driveways/parking, vehicle ownership and bus service. Both labs are available in the map editor and Scenario. The Controls lab also supports bus service. No new automatic signals, forced recovery or watchdogs are added.

## Automated checks

Run `npm test`, or `npm run build && node --test dist/test/controls.test.js`. The stage-specific tests cover mixed-width sweeps for all five vehicle models, placement and round-trip validation, signal clearance, pedestrian calls, actual mixed traffic progress, physical separation and deterministic replay.

Local Stage 2.6.2 verification: all 229 regression tests passed. Stage 2.6.2.1 adds two rolling-fork regressions, with all 231 tests passing. The headless browser also placed a junction signal, saved the map, exercised undo/redo, applied the map, started the Controls lab via Scenario and downloaded a replay with control statistics. Thinker LAN performance remains for the owner to confirm.

Stage 2.6.2.3 verification: all 236 regression tests passed, including connector sweeps for all five vehicle models in both expanded labs, original replay digests, and the recorded fire-engine standoff. Both labs completed six simulated minutes (21,600 ticks) at seed 42, 160 residents, 65 vehicles and 40 km/h, with parking, ownership and transit enabled, without impacts, overlaps or safety stops. The final Controls lab recorded 721 junction movements, 33 lane changes, 124 vehicle trips, 106 parking arrivals, 14 bus boardings, four alightings and 45 junction signal phase changes. No pedestrian-actuated requests occurred in that particular run; the dedicated control tests exercise those calls. Both lab presets were tested through the headless browser and replay export. This is not a guarantee against long-running congestion, nor a benchmark of Colossus/Thinker hardware.


## Stage 2.6.2.4 — independent pedestrian signal timing

Pedestrian signals remain button-actuated. Once called, the cycle is entirely clock-based: minimum 8 seconds vehicle green, 3 seconds amber, 2 seconds all-red, WALK for the road width at 1.2 m/s plus 3 seconds (rounded up to the tick), then 1 second clearance before vehicle green. A request made during clearance queues for the next cycle. A stranded vehicle cannot delay WALK, and a walker or vehicle still on the crossing cannot extend red. The existing swept-body checks, pedestrian yielding, stationary-car corner detours and amber commitments remain intact. A walker approaching the marked crossing still requests WALK even when an obstacle temporarily turns its local steering sideways. Cars can finish clearing only if safe; pedestrians already on the road may finish or retreat after WALK ends. No watchdog, forced movement or change to road geometry is introduced. Replay revisions for maps with pedestrian signals now include -pedclock; old recordings retain their archived occupancy-dependent timing.

Stage 2.6.2.4 verification: all 239 automated tests passed. The new tests check exact phase deadlines despite a stranded driver and an occupied crossing, both directions around two stationary fire engines across four lanes (no impacts or overlaps), and the archived Stage 2.6.2.3 replay digest.
