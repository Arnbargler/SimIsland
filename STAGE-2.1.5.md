# Stage 2.1.5 · Branching roads

**Save a draft before refreshing the browser.** Open **E → Roads** with **Snap** on. The six [road pieces](STAGE-2.1.4.md#drawing-a-road) use the following targets.

| Target | Action |
|---|---|
| Blue ring | Start at an open end or finish a piece there. |
| Gold ring | Add a branch to an existing corner, a connection between two pieces or an intersection. |
| Side of a circular curve | Start or end a road on the arc. Use **Angled** to approach at any bearing. |
| Open ground | Set a fresh start or end. Disable **Snap** for precise placement near another road. |

The preview identifies the junctions that change. A fork below 30° can fit when the approaches are long enough for both sidewalks to separate. If space runs out, widen the angle or lengthen the short arm. Duplicate roads and overlapping pavement beyond the join still fail validation.

## Rebuild the diagonal

Download [diagonal-blocks.json](examples/diagonal-blocks.json) on Thinker and select **E → Load map**. It is a reconstruction of the reported five-road layout. The diagonal and both curves are present. There are five junctions and zero crosswalks.

1. Select **Erase** and click halfway along the diagonal.
2. Choose **Roads → Angled**. Click near the leftmost gold ring and then the bottom gold ring. The preview should show **498.5 m · 38.2°**. Try drawing the other way too.
3. The two existing corners become three-way junctions. The count stays at five. **Undo** and **Redo** remove and restore the whole connection.
4. Place crossings with the **Crosswalk** tool. The roads enclose three separate areas. Connect the upper left block to the triangle, the triangle to the outside and the lower right block to the outside. The table below gives reproducible alternatives.
5. **Save map** at any time. **Apply & restart** requires pedestrian access to every enclosed area. If the server rejects a sealed block, the draft remains editable.

Drawing a road straight through an arc still requires an explicit join. Finish the first piece on the curve and start the next on the gold ring. The older cosine curves used by the presets still take branches only at their ends. **Turns** inspects standard perpendicular intersections. Vehicle movement and clearance at multi-road junctions remain open work.

## Pedestrian runs

Three runs used the same roads, seed 42, 1,000 walkers and five simulated minutes each. The following manual positions are measured in metres along each road from its midpoint, in drawing order. Roads 1 and 2 run east and south. Roads 3 and 4 are the upper and lower arcs. Road 5 is the diagonal.

| Road | 3 crossings | 7 crossings | 21 crossings |
|---|---|---|---|
| 1 | −224, 208 | −224, 208 | −300, −224, −80, 100, 208, 307 |
| 2 | — | −150, 150 | −244, −115, 110, 227 |
| 3 | — | 0 | −290, −113, 95, 270 |
| 4 | — | 0 | −270, −90, 90, 270 |
| 5 | 0 | 0 | −155, 0, 155 |

| Manual crossings | Trips | Walkers with an arrival | Peak wait | Replay checkpoints |
|---|---:|---:|---:|---:|
| 3 | 4,350 | 941 | 243.88 s | 301 matched |
| 7 | 6,177 | 1,000 | 149.18 s | 301 matched |
| 21 | 8,612 | 1,000 | 9.00 s | 301 matched |

All marked crossings carried walkers in both directions. With three openings, opposing streams jammed at the east corner near (370, −4). This run failed the all-walkers-arrive check. Replaying the jam independently reproduced it. The other two layouts passed the walking and replay checks. No crosswalks, timers or crowd interventions were added by the simulation.

## Verification

The [branching tests](test/branching.test.ts) reconstruct the layout in both drawing directions, compare the saved example, exercise a branch on a circular arc and check forks and junctions up to eight arms. A clean install with Node.js 22.22.1 passed 103 core tests and six Road lab vehicle tests. Chromium reproduced the original rejection, then accepted the diagonal, undo, redo, save, load and application. The downloaded browser replay matched.

[Roadmap](PLAN.md#build-sequence-and-acceptance-checks) · [LAN startup](README.md#start-on-colossus)
