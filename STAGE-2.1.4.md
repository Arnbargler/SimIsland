# Stage 2.1.4 · Roads and manual crosswalks

Open **E → Roads** on Thinker. Use **Clear map** for an empty island. The preset still shows its existing crossings. Edits stay in the browser until **Apply & restart**.

## Drawing a road

| Icon | How to place it |
|---|---|
| Straight | Click two points. The road follows the nearest horizontal or vertical axis. Continue from an open end to lengthen a straight. |
| Angled | Click two points for a straight road at any bearing. |
| 45° | Click a start and move diagonally. The preview keeps equal horizontal and vertical travel. |
| Curve | Click the start, then a point **on the curve**, then the end. The preview passes through all three points. The middle click can be off-centre. |
| 90° left | Start at an open end and move out and to the left relative to the road direction. Click when the radius looks right. |
| 90° right | Start at an open end and move out and to the right. The same radius control applies. |

A soft bend follows the incoming heading, even on an angled road. On empty ground the pointer quadrant and the chosen turn determine its orientation. For a longer sweep, put several bends end to end. **Esc** or right-click steps back one point. **Undo** removes a finished edit, including any extension. **Snap** attracts the pointer to nearby endpoints and straight sections. Zoom in for finer placement.

The curve readout gives length, radius, sweep and the lane-centre clearance check for all five vehicle bodies. A yellow warning names vehicles that need more room. You can keep that bend to investigate it. The check covers the arc itself. **Turns** still inspects standard perpendicular junctions between axis-aligned roads. Angled junction clearance needs a separate review before vehicle movement.

## Choosing where pedestrians can cross

- New roads, corners, T-junctions and four-way intersections all start with zero crosswalks. A short solid stop bar on an approach is a vehicle marking.
- Select **Crosswalk** and click a road. Click the stripes again to remove just that crossing. **Erase** also picks a stripe before the underlying road. Undo and redo work on both actions.
- Place several crossings along the same road, including on curves. Each opening is 12 m along the centreline. Leave at least 10 m between openings and keep driveways clear. Near a standard junction the preview can snap to the approach, 19 m from the junction centre.
- **Collision** shows where a walker can pass. Pedestrians can go around open ends. A closed block needs a way out before the server can run it. You can save the unfinished map. If applying it fails, add a crossing or open a path and try again. The live run stays intact.
- Older maps retain the markings visible when loaded. Removing a crossing is permanent when you save the edited map. The replay reader still understands the original single-offset format.

## Working limits

There is no road count setting. The island is still 1 km², with room for 32 lots. Map imports accept up to 1 MiB. Geometry and clearance checks still apply. Standalone axis-aligned straights use the existing 40–800 m range. Free paths need at least 12 m of centreline. Arcs need a radius of at least 14 m and can sweep up to 180°. Connect curves at their ends. For branches and through intersections, use straight sections. Keep at least 30° between arms at angled joins.

## Local checks

Tested with Node.js 22.22.1 and headless Chromium. See the [run commands](README.md#repeatable-checks-on-colossus).

- A clean install passed 99 core tests, including applying a 240-road map with 1,000 walkers over the server connection, exporting it and verifying replay. This checks capacity and data transfer. It does not estimate Thinker's frame rate.
- The six vehicle tests checked all 40 Road lab movements for the small car, sedan, pickup, 6 m minibus and fire engine at 5 cm lateral increments. Both original bends were sampled at 88,860 poses.
- Chromium drew all six piece types, saved ten roads with zero crossings, added five, removed one, tested undo, redo and Erase, and reloaded the map. The four remaining crossings included a curve, a diagonal and a junction approach. The applied map matched the downloaded file and replay verified. The editor fit 1440, 1024 and 390 pixel viewport widths.

| Seed 42 with 1,000 walkers | Simulated minutes | Trips | Peak wait | Crosswalks used both ways | Replay checkpoints |
|---|---:|---:|---:|---:|---:|
| Ten roads from the new tools | 5 | 9,562 | 19.60 s | 4 / 4 | 301 |
| Previous loop with explicit markings | 10 | 25,474 | 3.95 s | 17 / 17 | 601 |
| Road lab | 25 | 81,989 | 19.05 s | 21 / 21 | 1,501 |

The [editor test](test/roadEditor.ts) reproduces the new layout using the browser's saved positions. All walkers finished trips. The dispersed map recorded 1,634, 1,991, 1,952, 1,979 and 2,006 trips in successive minutes. It fell below the compact maps' 2,000 trips per minute requirement. The new test checks those exact counts and the same step, arrival, separation and replay invariants. The older districts keep their original throughput requirement. No movement rules or wait timers were adjusted to raise throughput.

[Return to the roadmap](PLAN.md#build-sequence-and-acceptance-checks)
