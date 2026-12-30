# Stage 2.6.2 — Traffic signs and signals

Keep the simulation in plan view. Road widths remain 14 m and 22 m including the two 3 m sidewalks, and individual lanes have 4 m spacing. The existing lane graph and swept geometry handle two-/four-lane T-junctions, crossroads and straight width transitions.

## Thinker test

1. Start Colossus, hard-refresh Thinker, and check **Stage 2.6.2.2**.
2. Open **G → Travel → Mixed traffic → Controls lab**. Use 160 walkers, 45 vehicles, seed 42, 45 km/h, Mixed fleet. Point-to-point driving is required. The lab contains two- and four-lane roads, a taper, a four-way signal, a stop-controlled side road, a yield-controlled side road and a midblock pedestrian signal.
3. Press **J** to view an intersection. Watch the stop line, the signal heads and the vehicle inspector. **B** shows control stops, phase changes, requests, WALK phases and current holds. The normal clearance and contact diagnostics remain in place.
4. In **E → Signs & signals**, choose a control from the icon palette. Cyan guides mark inbound arms for signs; click near an arm or its stop line. Click the junction centre for traffic lights, or an existing marked crosswalk for pedestrian signals. Placing the same kind again toggles it off; selecting the other sign replaces it. A junction light replaces its individual signs. Erase the lights before placing a separate stop/yield sign there. Erase with the existing tool or undo.
5. Save your map, apply and restart. Under **G → Current island**, select the desired travel mode. The old top-bar Mixed traffic and Vehicles shortcuts are removed, not the modes themselves. Export the replay to retain the layout, control decisions/checkpoints, traffic metrics and performance.

## Behavior

- Stop signs: stop at the inbound line for one second, then yield to conflicting priority traffic and wait for a clear exit.
- Yield signs: no mandatory stop if there is room and no priority conflict.
- Junction signals: opposing approaches share green where their headings match. Fixed green 18 s, amber 3 s, all-red 2 s, then the next group, independent of vehicle commitments. Existing turn and exit rules continue to apply.
- Pedestrian-actuated signals: a Sim approaching the marked crossing presses the button automatically. The vehicle green lasts at least 8 s, followed by amber and all-red clearance. WALK lasts long enough for the crossing width at 1.2 m/s, plus 3 s. Vehicles wait until the walking clearance is complete. A Sim already on the crossing can finish or retreat.
- Physical safety still takes precedence over permission. The controls do not wall off sidewalks or prohibit ordinary jaywalking outside the controlled crossing. Unmarked crossing behavior is unchanged.
- Control icons in pedestrian-only mode are static; live signals belong to a vehicle or mixed run. Junction lights are simple cyclic phases, not yet adaptive, coordinated or individually timed. No automatic controls are placed on newly drawn roads.

## Stage 2.6.2.1 — follow a diverging turn

The Signs & signals palette now uses four icon cards like the Roads pieces. Through drivers no longer hold the whole shared approach against a following right turn. The controller calculates a moving limit from the leading vehicle's remaining swept path and the turning vehicle's actual body and path; ordinary following, blocked exits, signal phase clearance, and physical collision checks still apply. A stationary leader can still hold the follower in the shared space. Conflicting cross traffic still uses normal movement priority.

Tests reproduce a queue of two straight-going cars and a right-turning third car on both road widths: the small turning car remains moving and passes its entry while the through drivers still have active commitments. All five models are checked for physical separation and early commitment on both widths. The stopped-leader case verifies that real obstruction still delays a turn.

## Stage 2.6.2.2 — independent intersection signal timing

The 8h31m seed-42 replay from Stage 2.6.2 revealed two fire engines blocking each other at the main junction after roughly 49 minutes. All-red was subsequently held indefinitely by the committed turn. The junction signal clock now advances every 23 seconds per approach group (18 green, 3 amber, 2 all-red), even if a vehicle remains committed. Vehicle movement priorities, driver following, collision checks, geometry and pedestrian-actuated signals are unchanged. This does not promise that the original physical blocking can never occur. No forced recovery or watchdog is added; possible future recovery services such as tow trucks are a separate feature.

## Automated checks

Run `npm test`, or `npm run build && node --test dist/test/controls.test.js`. The stage-specific tests cover mixed-width sweeps for all five vehicle models, placement and round-trip validation, signal clearance, pedestrian calls, actual mixed traffic progress, physical separation and deterministic replay.

Local Stage 2.6.2 verification: all 229 regression tests passed. Stage 2.6.2.1 adds two rolling-fork regressions, with all 231 tests passing. The headless browser also placed a junction signal, saved the map, exercised undo/redo, applied the map, started the Controls lab via Scenario and downloaded a replay with control statistics. Thinker LAN performance remains for the owner to confirm.
