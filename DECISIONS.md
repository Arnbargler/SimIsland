# SimIsland design decisions

These are the 55 choices behind the [architecture](ARCHITECTURE.md) and [build sequence](PLAN.md#build-sequence-and-acceptance-checks). The numbers and letters match the design interview. A plus combines choices. An arrow separates the initial choice from a later one. Some choices describe the finished world and will take several stages to reach.

## Roadmap revision · 29 December 2026

**Keep the simulation in 2D until both pedestrian and vehicle traffic pass review.** This changes the order of development while preserving the interview choices below. The [revised plan](PLAN.md#build-sequence-and-acceptance-checks) supersedes the earlier proposal to tackle buildings immediately after the two-street test.

- [Stage 2.1](STAGE-2.1.md) connects streets, sidewalks and crossings. Stages 2.2–2.6.1 cover vehicles, mixed traffic, right of way, independent trips, parking, occupants, buses and lane controls. Test real footprints, turns and braking in metres. Let genuine jams persist for inspection and replay. No watchdogs.
- [Stage 2.1.1](STAGE-2.1.1.md) narrows decision 28 to two street types. Test two lanes now and add four lanes later. Both have a sidewalk on each side. Preserve lateral room for individual drivers. Keep lane position smooth and repeatable from the recording.
- [Stage 2.1.2](STAGE-2.1.2.md) sets 3 m sidewalks on both street types and keeps the test lanes 4 m wide. Corner radius is independent of sidewalk width. The first bus is a nine-passenger minibus, 6 m long and 2.1 m wide with a 3.5 m wheelbase. Keep the full-size fire engine as a clearance test.
- [Stage 2.1.3](STAGE-2.1.3.md) keeps the editor and road pieces ahead of moving vehicles. Snap proposals in the editor, show any adjustment and use the same physical validation for edited and loaded maps. A straight continuation carries both sidewalks and lanes across the joint without another intersection.
- [Stage 2.1.4](STAGE-2.1.4.md) removes the road count cap. **Roads** offers visual pieces and curves drawn in start, apex, end order. The user decides where each crosswalk goes. New roads and intersections begin without stripes. Keep the existing markings when opening an older layout.
- [Stage 2.1.5](STAGE-2.1.5.md) treats all roads meeting at the same point as one junction. Allow another branch wherever the pavement fits. Keep independent spacing checks for separate intersections. A branch may end on a circular arc.
- Each building design supplies its own lot dimensions. Test whether the lot fits beside the actual street and clear the full approach to the building. The generator and editor extend the walkway to the sidewalk and any driveway to the kerb. Allow buildings on curves.
- [Stage 2.4.3](STAGE-2.4.3.md) separates choosing a destination from parking. Drivers reach the appropriate side of a road under their own power. Keep the old circuits as reproducible comparison cases. Stage 2.5 takes vehicles into driveways and spaces. Stage 2.5.1 connects people to persistent vehicles.
- Prove the minibus passenger journey in Stage 2.6. Compare four-lane roads, merges and junction controls in Stage 2.6.1 before committing to detailed road assets.
- Introduce modular footprints, interiors and doors in 2D at Stage 2.7. Verify signed elevation, basements, roofs, stairs and elevators at Stage 2.7.1 for decisions 7, 8 and 34.
- Review the mixed traffic stress test in Stage 2.8 before introducing 3D rendering at Stage 3.0. Keep the 2D engineering view permanently. Both renderers will share one simulation and replay system. The ground-level views and visual goals in decisions 6 and 41–46 remain longer-term work.

## Island, players and time

| # | Choice | Decision |
|---|---|---|
| 1 | C | Start with a 1 × 1 km island. Allow growth to 5 × 5 km. |
| 2 | B | Design for 5,000 individual residents eventually. Measure progress at 1,000 and 2,000. |
| 3 | B + C | Simplify distant travel and use statistical activity models far away. Preserve each person's identity, intentions, needs and consequences. |
| 4 | A → C | Start fresh on launch. Later keep the world running continuously with automatic saves. Offline catch-up remains undecided. |
| 5 | B | Support two to four human players sharing one world on the LAN. |
| 6 | A → B | Start as an invisible observer who can walk or fly. Later allow a physical resident player with collision, housing and possessions. |
| 7 | D | Allow mountains, rivers, lakes and cliffs, with bridges and tunnels. |
| 8 | Custom | Alongside ordinary floors, support accessible basements and rooftops for now. |
| 9 | E | Eventually allow live furnishing and renovation, player construction and demolition, autonomous development by Sims and businesses, and road changes while the world runs. |
| 10 | D | Configure the rate of the civil clock and the speed of physical simulation independently. |
| 11 | A | The browser is the only game client. Headless testing remains available on the server. |
| 12 | E | Build toward a full society. Include needs and routines, social lives, earning and spending, changing jobs and homes, marriage, children, aging, death, businesses, supply chains, bankruptcy, government, crime and AI leadership. |

## Residents and society

| # | Choice | Decision |
|---|---|---|
| 13 | C | Residents plan actions around goals. Use a language model occasionally for higher-level decisions. |
| 14 | C | Experience can change preferences, habits, fears and personality. |
| 15 | D | Give memories short and long lifetimes. Emotional significance affects retention. Allow forgetting, mistaken recall and exaggeration. |
| 16 | D | Learn through local discovery and information from others. A confident neighbour can be wrong. |
| 17 | D | Combine inherited and learned traits with moods and values. |
| 18 | D | Skills improve through practice, education and instruction. Unused skills decay. |
| 19 | D | Track friendship, trust, attraction, respect, jealousy, resentment, loyalty, fear and dependency in each direction. Gossip and third parties can influence relationships. |
| 20 | D | Simulate exchanges of information and emotion internally. When observed, a language model can put the exchange into words. |
| 21 | C | Let residents make bad decisions and live with the consequences. |
| 22 | B | Population changes through births and deaths. Exclude migration. |
| 23 | D | Start with aging disabled. Later give it its own configurable rate. |
| 24 | B → D | Begin AI leadership with one autonomous Boss who can direct scripted subordinates. Leave room for multiple autonomous residents forming organizations, businesses, political parties and competing power structures. |
| 25 | D | Allow open-ended development under physical, legal and economic rules. Model the consequences of breaking laws. |

## Transport, buildings and objects

| # | Choice | Decision |
|---|---|---|
| 26 | C | Every vehicle trip has a purpose and destination. Track the vehicle's owner, location, condition and history between trips. |
| 27 | D | Drivers steer, accelerate, brake, avoid obstacles, reverse, park, overtake and change lanes. Personalities, errors, speeding and accidents matter. |
| 28 | J, start A | Two lanes with sidewalks first. Four lanes with sidewalks later. Reuse the same geometry components across both profiles. |
| 29 | D | Configure right of way, stops, yields, timed and demand-driven signals, pedestrian buttons, turning lanes and phases. Drivers can break the rules. |
| 30 | D | Drivers search for parking and physically manoeuvre into spaces, including on the street. Allow illegal parking and enforcement. |
| 31 | A–L eventually | Include walking, bicycles, motorcycles, private cars, public buses, taxis, delivery and commercial trucks, emergency vehicles, trains and streetcars, boats and ferries, helicopters and fixed-wing aircraft. |
| 32 | D | Plan trips across modes and transfers. Weigh time, price, personality, fitness and availability. Apply the cosmetic weather limit in #40. |
| 33 | D | Model crashes, physical injuries, vehicle and property damage, emergency response, insurance, investigations and legal consequences. |
| 34 | C | Make every floor and room physically accessible, furnished and functional, subject to permissions. |
| 35 | D, start B | Start with hand-authored floor plans assembled from modular parts. Later support procedural layouts and a separate building design tool. |
| 36 | A | Limit the map editor to roads and whole buildings. |
| 37 | D | Allow buying, moving, cleaning, wearing out, repairing and replacing furniture. Give objects individual inventories and finite physical contents. |
| 38 | C → optional D | In the first domestic cooking system, use real ingredients, prepare food, eat and clean the dishes. Detailed animation of object handling can come later. |
| 39 | H | Defer infrastructure and utility simulation. Leave room to add it later. |
| 40 | A | Weather affects appearance only. It has no effect on travel decisions or physics. |

## Presentation, performance and development

| # | Choice | Decision |
|---|---|---|
| 41 | D, adjustable | Aim for as much visual realism as the hardware allows. Let players turn quality down. Apply this after the functional tests. |
| 42 | B | Use a contemporary setting. |
| 43 | A + B + G | Offer free flight, ground-level first person and the view through any Sim's eyes. The Sim keeps control. |
| 44 | A | From several kilometres overhead, draw only terrain and simplified buildings. |
| 45 | D | Aim beyond AIsland's lighting, with realistic interiors, windows, street lighting, headlights, reflections and shadows as practical. |
| 46 | D | Vary faces, hair, bodies and clothing. Include expression, blinking, head tracking, gestures, skeletal animation, inverse kinematics and detailed interaction with objects. |
| 47 | C | Target an older Intel integrated GPU such as the i5-9500T EliteDesk at reduced settings as the minimum supported class. |
| 48 | B | Prioritize consistent 60 FPS at reasonable quality over maximum detail. Measure on Thinker at 1920 × 1080. |
| 49 | B + D | Expose bottlenecks and optimize first. If needed, measure and disclose further reductions to distant detail. Preserve full nearby simulation and consequential state. |
| 50 | C | Start with dedicated workers for simulation, navigation, world generation and networking. |
| 51 | C | Use TypeScript throughout the project, including the browser, server, workers, shared code, tests and tools. |
| 52 | B | Use established libraries where they offer a clear benefit. Evaluate the fit and pin versions. |
| 53 | A | Build a full developer mode with decision history, navigation and collision overlays, vehicle dependency chains, pause and single-step, time controls, object inspection, performance graphs, replay capture and playback, edits to needs, personality and destinations, and a controlled scenario creator. |
| 54 | B | Change simulation detail gradually through intermediate levels as players approach. |
| 55 | B | Agree on each phase's objectives first. Work independently within those bounds, then review the results before starting the next phase. |

See [how the choices fit together](ARCHITECTURE.md#how-the-choices-fit-together) for the boundaries between observation, simulation, editing and development tools.
