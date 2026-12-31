# FIA: Formula 1

A 2D Formula 1 governance simulator. You are the FIA President. You do not run a team or drive a car: you run the governing body. Direct races from Race Control, read the live Race Intelligence feed, manage ten FIA departments, write regulations, run the steward department, investigate incidents, sanction teams and drivers, and carry the championship through multiple seasons.

Built with TypeScript, Vite and HTML5 Canvas. The simulation engine has no DOM dependency and is separated from the display layer. The game is a web build for phone and desktop browsers. Graphics are 2D and top-down.

**Play it live:** https://fia-formula-1-nl7y8g-preview.freebuff.site

## Install and run

```bash
npm install
npm run dev
```

Open the URL that Vite prints (http://localhost:3000). On an iPhone, open the same address on your network and use "Add to Home Screen". The layout is built for a 390×844 screen with no sideways scroll.

## Build and test

```bash
npm run build   # type-check + production build
npm test        # run all engine tests (vitest)
```

## What you can do

- **Main menu**: Career, Sandbox, four Scenarios and Custom Championship, plus Continue from the autosave.
- **FIA headquarters**: reputation, public opinion, funds, open cases and the next event. Ten interactive departments with staff skill, morale, budgets and performance.
- **Departments**: hire from a shortlist, promote, dismiss and allocate budgets. Performance affects how the FIA operates.
- **Race Control**: live top-down circuit with a detailed F1 car per driver (wings, halo, tyres, race number), white track-limit lines, kerbs, run-off, gravel and pit lane. Seven camera modes (overview, follow car, battle, leader, incident, sector, manual) with zoom, follow distance, smoothing, pan and auto-switch. Cars have a real lateral position: they attack, defend, touch, run wide, hit the barrier and are checked wheel by wheel against the white line. Live timing shows position, number, gap, interval, tyre, stops, last and best; finished cars show real time gaps. Yellow and double-yellow are sector flags: only cars in the flagged sector slow down. The Safety Car, double yellow or local yellow follows from a real event (a car stopped on the racing line, a car stopped on the surface, a spin, a car off the surface), not from a dice roll. Race Control has a sector selector, a pit-lane open/closed control, VSC, safety car, red flag, restart and early termination. With AUTO on, Race Control sets flags only from real incidents. Each active flag shows its recorded cause.
- **Replay**: the race records its own frames every 2 seconds. Use the replay bar (start, −5 s, play/pause, +5 s, speed 0.25–4×, previous/next incident, slider) to watch it again. The replay never re-simulates the race. The steward incident view uses the same recorded frames with Before, Contact, After and Play buttons.
- **Track limits**: a car is off track only when all four wheels are outside the white line. A kerb is legal. An incident records the real location (lap fraction, turn, lateral point). Track-limits cases open for an advantage gained or repeated offences (limit 2, 3 or 4 from the track-limits regulation).
- **Race Intelligence**: a live feed from ten AI agents with a simple and an advanced explanation. Track, corner, car, telemetry, tyre, pit crew, weather and flag pages open from the timing tower. Model values are labelled as model estimates; the game does not record data it does not have.
- **Steward department**: ten agents handle detection, evidence, hearings, decisions and official FIA documents. A player in a steward role makes the call; the evidence room lists only the sources the race really records. Department investigations open for collisions, track-limit offences, yellow-flag infringements and unsafe releases. Guidelines cite our Game rulebook (model), never invented FIA article numbers. A 5s or 10s penalty after the race goes onto that round's classification; a drive-through or stop-go that cannot be served converts to 20 s or 30 s (model).
- **Race decisions**: issue warnings, 5s, 10s, drive-through, stop-go or disqualification from Race Control. A drive-through (about 18 s lost, our model) and a stop-go (about 22 s) are served on track while the car runs; a car that is not running converts them to 20 s and 30 s. A warning carries no penalty points. Time penalties change the final classification. Decisions are recorded in the FIA database. Disqualified cars go to the bottom of the classification with zero points.
- **Referee calls from real incidents**: the referee has no incident generator. A collision, a track-limit offence, a yellow-flag infringement or an unsafe release from the pit lane goes to the referee with its real description, lap fraction, lateral offset, turn and cars. The game does not produce blocking, jump-start or blue-flag calls; the rulebook says so. A referee call is not opened again by the steward department, so one event gets one penalty.
- **Evidence from the race record**: the evidence room lists nine sources. It states the real incident record (description, lap fraction, lateral offset, severity) and the nearest recorded replay sample for the car. Onboard video, external video, radio and telemetry are not recorded by the game and are listed as missing.
- **Regulations**: technical, sporting, qualifying, financial, safety and penalty rules. The championship points system is a regulation: 25-18-15-12-10-8-6-4-2-1 with a fastest-lap point for the top ten (2010–2026 scale), 10-8-6-5-4-3-2-1 (2003–2009 scale) or 10-6-4-3-2-1 (1992–2002 scale). A change re-scores every result of the season at once. Every change costs political capital and changes the simulation, team morale and the competitive order.
- **Investigations**: evidence, official reports, involved parties, assigned officials and seven possible outcomes. Severe decisions can be appealed by AI teams.
- **Finance and contracts**: FIA income and costs, budget plan with limits, team commercial agreements, driver and staff contracts, cost cap audits and real penalties. Every amount is booked in the ledger.
- **Championship and history**: drivers' and constructors' standings, calendar results, season archives, career records, regulation history and the decisions database.
- **FIA roles and departments**: fifteen roles on the Roles screen — FIA President, Race Director, Chief Steward, Steward, Technical Delegate, Sporting Delegate, Safety Delegate, Medical Delegate, Clerk of the Course, Marshal, Scrutineer, Pit Lane Official, Timing Official, Championship Administrator and FIA Communications Officer. Each has its own dashboard (responsibilities, permissions, pending decisions, active tasks, notifications, race information for the role, department status, AI agent history, recent actions) and its own work. A permission system refuses any action outside the role: a marshal can report a recorded incident and show a local yellow for it but cannot issue a penalty; a timing official cannot change a steward decision; the FIA President approves or rejects major penalties and cannot rule on cases or set flags directly. Every action and every refusal is written to the action log.
- **Two role modes**: Individual Role Mode lets you work in one role while the other departments are run by their AI agents. FIA Management Mode shows the whole organisation and lets you switch into any role. A role switch never bypasses a permission and never erases earlier decisions, messages or the log.
- **Stewarding authority and approvals**: a Steward may issue no further action, a warning, a reprimand or a 5 s penalty; the Chief Steward may rule up to a grid penalty; a points deduction, disqualification or suspension needs the FIA President's approval. A rejected request returns the case to the Chief Steward.
- **Department messages**: incident reports (Marshal, Clerk, Pit Lane Official), technical reports (Scrutineer, Technical Delegate), safety reports (Safety and Medical Delegates, Clerk), race-control messages (Race Director, Marshal, Clerk), stewarding decisions, official instructions, requests for investigation and urgent notices are delivered to the named role's inbox with an unread counter.
- **Role agents**: one AI agent per role. At the end of each race round the agents do their routine work through the same permission check as the player, from the recorded race, replay, steward, technical, timing and result data. They keep an activity history and never issue penalties, set flags, approve major penalties or change a steward decision.
- **AI world**: teams develop cars, replace principals, negotiate seats; drivers age, retire, become rookies; departments drift; media and public opinion react; teams protest and appeal. Pit strategy uses driver consistency and aggression and team reliability; cars react to the Safety Car and can undercut. Tyre wear depends on driver consistency. In the wet, consistency and racecraft set the time a driver loses. A driver in a yellow sector can ignore the flag; that creates a real yellow-flag incident from the car's position.
- **Persistence**: autosave plus three manual slots, JSON export and import. A save includes the live race, so you can leave and resume. Import checks the file before it is used and gives a clear message for a damaged or foreign file. Old saves get defaults for new fields and a new regulation; old pending reviews without a real race incident are dropped.

## Controls

- **Race Control keyboard**: `G` green, `Y` yellow, `U` double yellow, `V` VSC, `S` safety car, `R` red, `Space` pause, `E` end session.
- **Race map**: `C` cycles the camera mode, `L` opens the replay, arrow keys or drag pan in manual mode, pinch or wheel zooms. In replay, `Space` plays and pauses.
- **Touch**: all controls are buttons sized for phones. Use landscape for the largest circuit map.
- **Gamepad (basic)**: A pause, X yellow, Y VSC, B red, Start increases speed.
- **Speed**: 1×, 2× and 4×. A 30-lap race takes roughly 90 seconds at 1×.
- **Quick simulate**: from HQ you can let Race Control run the race instantly and jump to the result.
- **Sound**: synthesized Web Audio clicks and race alerts. The SFX button in the topbar mutes them.

## Project structure

```
src/engine/     pure simulation (no DOM)
  types.ts        data model
  data.ts         teams, circuits, departments, regulations, track generation
  world.ts        world creation, departments, regulations, cases, season rollover, standings, DSQ handling
  race.ts         live race tick, lateral movement, contacts, track limits, timing, flags, penalties, classification
  track.ts        track centre line, corners, DRS, pit lane, kerb/run-off/gravel/barrier bands, track-limit check
  camera.ts       seven camera modes, battle finder, auto-switch, smoothing
  replay.ts       recorded replay frames, interpolation, markers
  raceintel.ts    live Race Intelligence model (track, car, telemetry, tyres, pits, weather, flags)
  stewards.ts     race referee: live incidents, calls, penalties, fairness record
  stewarding.ts   steward department: evidence, hearings, decisions, FIA documents
  steward-dept.ts steward agents, guidelines, labels
  finance.ts      FIA accounts, budget plan, agreements, contracts, cost cap
  qualifying.ts   qualifying stages, clock, eliminations, grid penalties
  scenarios.ts    scripted scenarios and custom championships
  save.ts         localStorage slots, export/import, migration
src/ui/         display layer
  app.ts          menu, HQ, departments, rules, cases, standings, history, finance, saves
  raceview.ts     race canvas, camera panel, replay bar, live timing, race-control UI, Race Intelligence panel
  carrender.ts    top-down F1 car drawing
  trackrender.ts  track drawing (road, kerb, run-off, gravel, barrier, DRS, sectors, pit lane)
  qualifyingview.ts qualifying screen and FIA decisions
  audio.ts        synthesized Web Audio
  style.css       responsive motorsport interface
tests/          engine tests (vitest)
docs/studio/    design, architecture, QA, steward, race intelligence and task board docs
```

## Notes and limits

- This is an **independent fan project with no licence**. Teams, drivers and many circuits are fictional placeholders. The "real-inspired" preset keeps fictional team and driver identities and uses real circuit names only.
- The race simulation is a gameplay model, not a physics engine. It models lap pace, lateral position, passing, contacts, track limits, tyre wear, pit strategy, weather, incidents and race-control effects. It is deterministic per seed.
- Track length is an estimate from the reference lap time at a nominal 212 km/h average. Track and run-off widths are model values (track 12 m, kerb 1 m, run-off 10 m, gravel 8 m, barrier 25 m from the centre line). For the phone screen the drawn road is wider than the true scale (12 m drawn as 9–24 px); positions along the lap are accurate.
- On dry tyres a car runs wide at a corner, onto the kerb or the run-off. A very big mistake can reach the gravel or the barrier. A wheel on the kerb is legal. Penalties for track limits are decided from the regulation threshold and an advantage check, not from real FIA clause text.
- Telemetry (gear, RPM, throttle, brake, DRS), tyre grip and temperature, and the corner guide are model values. They are labelled as estimates. The game does not record cameras, radio or a real telemetry trace. Fuel is not simulated.
- There is no practice session and no sprint race in this build, so the game shows no practice or sprint data.
- The rulebook and penalty guide are our own game rules and are labelled "Game rulebook (model)". They are not FIA regulations and do not quote real article numbers. Penalty points (2 for a time penalty, drive-through or stop-go, 3 for a disqualification, 1 for a grid drop, 0 for a warning) are model values. The release window for an unsafe release is a model window based on team reliability. Blocking, jump-start, blue-flag and red-flag infringements are not produced by the current simulation.
- Role rules are our model and are marked so in the text. The technical check uses the recorded team reliability index (below 60 is reported) and car numbers only: the game records no component parts, car weights or power-unit counts. The safety recommendation uses wetness of 60 % or more, or a high-severity barrier or off-track event in the last 3 laps. The medical role reports recorded incident exposure only: the game simulates no injuries, fitness records or medical car. Role agents act at the end of each race round; an AI marshal does not show flags during a live session, and the player or an AI cannot assign one role's agent to another role.
- Saves are stored in browser `localStorage`, which is limited to a few MB. Export a save file for a permanent copy. Do not clear browser data without exporting.
- Platform builds for PlayStation, Xbox and native iOS/Android are not produced here. The web build works on mobile browsers. There is no online play and no 3D race view. The 2D camera system works with touch, mouse and keyboard; there is no controller navigation for the menus.
- Race replays are recorded into the save (about 180 bytes per car per frame, roughly 300–450 KB for a full race). A save holds up to 2200 replay frames (about 73 minutes of race time). Hardware tests on a real iPhone were not done.
