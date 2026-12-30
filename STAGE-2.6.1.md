# Stage 2.6.1 — Four-lane roads

## First LAN test

On Colossus: pull main, install dependencies if needed, restart with `npm run start:lan`. On Thinker hard-refresh and check Stage 2.6.1.

- **G → Mixed traffic → Four-lane lab**, 100 pedestrians, 35 vehicles, seed 42, mixed fleet, 45 km/h. The two service buses count toward the 35.
- Follow lane changes in a zoomed view, including turns from the inner/outer lanes, the tapered narrowing on the east road, transit stops and crosswalks. **B** shows completed lane changes and traffic-driven replans; export includes the map, performance, replay checks and transit state.
- **E → Roads → Road type** chooses 2 or 4 lanes before placing any of the six road pieces. A same-profile straight extension retains its profile. Joining different profiles creates a seam rather than widening the original road. Only authored crossings appear.
- For a driveway test, enable parking and optionally vehicle ownership with the lab or a suitable custom map.

## Geometry and behavior

| Profile | Vehicle lanes | Sidewalks | Overall width |
| --- | --- | --- | --- |
| Default | 2 × 4 m | 2 × 3 m | 14 m |
| Avenue | 4 × 4 m | 2 × 3 m | 22 m |

Right-hand traffic. The outer through lane is 6 m off the avenue centre and the inner lane 2 m off it. White lane markings distinguish the same-direction lanes. Preserve seeded lateral positions. Right turns and curb access use the outer lane; left turns use the inner lane. Both directions are routed separately. At narrowing, vehicles merge through a 56 m taper; conflicting paths yield rather than overlapping. Existing two-lane map files remain valid; four-lane roads require point-to-point routing.

On long clear straight segments, a 36 m virtual lane-change connector joins the physical lanes with continuous heading. The initial graph and traffic-driven decisions can select these connectors. Replanning retains the current axle/heading/speed and destination. Check nearby forward and rear traffic, the exit, intersecting movements and each proposed body sweep. Never snap or teleport a vehicle to another lane.

This initial implementation does not weave at arbitrary points or on bends. If the road is too short or crowded with driveways, crossings or bus bays, the available route may not permit a lane change before a turn. Drivers stay on a reachable lane rather than forcing a maneuver. No signs/signals, emergency privileges or jam watchdogs in this stage.

## Automated review

- Validate all six editor pieces and the 2/4-lane seam; measure surfaces, stripes, lots, parking and bus geometry.
- Sweep legal movements for all five vehicle shapes, including the fire engine.
- Seed 42, 35 vehicles including two minibuses, 100 pedestrians, 18,000 ticks: 78 completed changes, 21 traffic-driven replans, 51 destinations reached, 161 actual junction movements, four bus arrivals and departures, 18 boardings and two alightings. Zero impacts, overlaps or vehicle safety stops; minimum measured kerb clearance 0.149 m. Verify the full simulation replay.
- Controlled slow-leader test: same original destination, actual pass in the inner lane followed by a return to the outer lane. Check continuous position, no safety stop.
- Browser check the editor, lane selector, preset, statistics and export.

Next: Stage 2.6.2 traffic controls, followed by emergency priority, travel mode choice and the combined 2D review.
