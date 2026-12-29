# Stage 2.1.3 · Drawing streets

The editor now has separate **Straight** and **Curved** controls, a **Snap** switch and a live bend clearance check. This stage is for building and reviewing roads. [Vehicle movement stays on hold](PLAN.md#build-sequence-and-acceptance-checks) until the road pieces pass review on Thinker.

## Build a block

Follow [Start on Colossus](README.md#start-on-colossus), refresh Thinker with **Ctrl+Shift+R** and press **E**. Choose **Clear map** for a blank draft or **Street** to add to the current one.

| Action | How to draw it |
|---|---|
| Straight road | Choose **Straight**. Click the start and then the end. The larger movement picks east–west or north–south. |
| Curved road | Choose **Curved**. Click both endpoints. Move to either side of the dashed line and click a third time. The gold dot shows the midpoint. |
| Exact bend | After setting the ends, type a signed bend in metres. **Flip** reverses it. Press **Enter** or **Place curve**. Positive is south or east. |
| Corner | Start or finish near an open circle and draw perpendicular to the street. |
| T-junction | Aim at the side of a straight street. The preview shows the snapped centreline and approach crossings. |
| Four-way | Draw across a straight street or extend an existing straight arm through a T. |
| Continuous road | Draw outward from a tip. Use opposite bends back to back to make an S. The pieces meet with straight tangents. |
| Undo a connection | **Undo** restores the entire previous draft, including any automatic extension. **Redo** reapplies it. |

Right-click or press **Esc** to back out one drawing step. Drag to pan and scroll to zoom. **Save map** downloads the draft. **Apply & restart** replaces the shared run for all browsers. Cancel leaves the live map alone.

## What snaps

- Snap starts enabled. Open circles mark free ends. A larger ring shows the selected target. Mint previews are valid. A red preview explains the placement conflict below the map.
- Near a tip, the editor favours a corner. Farther along a straight road it looks for a legal T. It can bring an undershoot or small overshoot onto the centreline. A longer overshoot can extend to the minimum legal through arm. The preview shows the proposed result before placement.
- If two tips almost line up, the editor can lengthen a free straight end to close the gap. The status line shows which street changes and by how much. Existing lots keep their positions. The authored crossing stays at its world coordinate. A junction can temporarily replace a nearby mid-block crossing with its own stripes.
- Aligned ends can join straight to curved or curved to curved. The lanes and both sidewalks continue across the joint. There is no turning choice or extra stop line there. Walkers use crossings or go around actual open ends.
- Turn **Snap** off for independent grid placement. The same spacing, overlap, access and boundary tests still apply. Loading a saved file never snaps its contents.

## What the preview tests

The [bend check](src/turns.ts) samples both directions at most 25 cm apart along the street axis between the stop positions. It checks each centred vehicle body against the opposing lane and the sidewalk. At 200 m between ends, try a 20 m bend and then a 30 m bend. The tighter bend produces a fire engine warning. An amber vehicle warning lets you keep experimenting. A red placement error blocks the edit.

Use **Turns** to inspect the junctions and try other lane positions. These checks cover static geometry. Speed, steering rates, simultaneous vehicles and yielding remain open work.

## Current limits

The lab supports eight street pieces and 32 lots on one square kilometre. New straights need 40–800 m between ends. A curve needs at least 89 m for a nonzero bend, normally 90 m on the 2 m grid. Longer spans allow larger bends. Joined ends can put a street centre or a crossing offset on a half metre.

Street ends align with the map axes. Curves join at their ends. Diagonal roads, branches partway along a bend and intersections directly on an end-to-end joint remain unsupported. Leave 35 m beyond a junction for a through arm and 60 m between junction centres on the same street. The [street dimensions](STAGE-2.1.2.md#street-dimensions) still apply.

## Checks

Tested [code revision e4ea97a21988](https://github.com/Arnbargler/SimIsland/commit/e4ea97a219881ce9b8df2da538dcc31c2cb913d2) locally with Node.js 22.22.1. The clean install passed 78 core tests and six vehicle tests. Chromium covered the drawing tools, an automatic 10 m extension, reversing and restoring an edit, switching snap off, rejecting an invalid gap, pressing Esc repeatedly, loading a saved loop and applying it to the server.

| Seed 42 with 1,000 pedestrians | [Editor loop](test/roadEditor.ts) | [Road lab](test/engineering.ts) |
|---|---:|---:|
| Simulated time | 10 min | 25 min |
| Street pieces | 7 | 5 |
| Junctions | 5 | 6 |
| Crossings used both ways | 17 of 17 | 21 of 21 |
| Centred vehicle movements clear | 70 of 70 | 200 of 200 |
| Completed trips | 25,474 | 81,989 |
| Peak wait | 3.95 s | 19.05 s |
| Walkers arriving in final five minutes | 1,000 | 1,000 |
| Replay checkpoints matched | 601 | 1,501 |

The loop test rebuilds the map from approximate clicks, checks the two continuous joins, saves and reloads the placements, then checks every walking step. The original Road lab reproduced its previous trip count and peak wait.

```bash
npm ci
npm test
npm run test:vehicles
npm run test:editor
npm run test:engineering
```
