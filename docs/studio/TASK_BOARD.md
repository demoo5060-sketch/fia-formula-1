# Task Board

Owner: AI Project Manager. Updated after every completed task.
Legend: `To do` · `In progress` · `In review` · `Blocked` · `Done`.
The board is the source of truth. If a task is not `Done`, the feature is not claimed as finished.

## Milestone 2 — Broadcast race weekend

| ID | Task | Owner | Depends on | Status | Notes |
| --- | --- | --- | --- | --- | --- |
| ST-001 | Generate 35 studio role cards and workspace docs | Project Manager | — | Done | `docs/studio/roles`, generator script |
| PLT-001 | Public preview deployment | Platform Engineer | build | Done | `fia-formula-1-nl7y8g-preview.freebuff.site` |
| QL-001 | Qualifying session engine: stages, clock, laps, eliminations, grid penalties | Simulation Programmer | — | Done | `src/engine/qualifying.ts`; 5 engine tests |
| QL-002 | Animated qualifying screen with FIA decisions | UI Programmer + Race Control Designer | QL-001 | Done | live clock, timing reorder, send out, delete lap, +3 grid, sweep, red flag |
| QL-003 | Qualifying flow wiring: HQ → quali → grid → race; instant fallback | Lead Gameplay Programmer | QL-002 | Done | resume, instant simulate, start GP |
| QL-004 | Qualifying QA: stage cuts, deleted laps, penalties, instant run | Gameplay Tester | QL-003 | Done | engine + browser tests at 390×844 |
| RC-101 | Safety-car bunching and wet-weather spins | Race Simulation Specialist | — | Done | bunching tested; wet spin risk added (no dedicated test) |
| RC-102 | Race model QA: SC gap compression, classification integrity | QA Director | RC-101 | Done | `tests/qualifying.test.ts` |
| FIN-101 | Finance ledger: entries for fees, budgets, fines, prize money | Economy Designer + Database Engineer | — | Done | ledger in `financeLog`; income, costs, prizes, fines and exits all booked |
| FIN-102 | Contracts and finance screen | Career Mode Designer + UI Programmer | FIN-101 | Done | Finance department screen: accounts, budget plan, agreements, contracts and audits |
| AUD-101 | Web Audio engine: UI clicks and race alerts | Sound Designer | — | Done | synthesized, no assets |
| AUD-102 | Sound controls and mute preference | UI Programmer | AUD-101 | Done | SFX button in topbar, Race Control and qualifying |
| SAVE-101 | Manual slot save/load test with mocked storage | Database Engineer | — | Done | unit + browser reload test |
| SAVE-102 | File import test, including malformed file | Database Engineer + Bug Hunter | — | Done | browser import of exported world + bad file |
| DOC-101 | Architecture, decisions, QA and deployment docs | Technical Director + QA Director | — | Done | see studio folder |
| PLT-002 | Production deploy of the green build | Platform Engineer | all above | Done | preview environment is the public URL |

## Milestone 3 — The referee (stewarding)

| ID | Task | Owner | Depends on | Status | Notes |
| --- | --- | --- | --- | --- | --- |
| STW-101 | Steward incident engine: contact, track limits, unsafe release, blocking, jump start, yellow and blue flags | Race Control Designer + Simulation Programmer | — | Done | `src/engine/stewards.ts`; one pending incident only |
| STW-102 | Live incident panel with who, what and an animated still replay; race pauses for the call | UI Programmer + Race Control Designer | STW-101 | Done | `steward-modal` in `raceview.ts`, mini replay canvas |
| STW-103 | Player calls: let it go, investigate, penalty menu (9 penalties) with instant effect on the timing tower | Lead Gameplay Programmer | STW-102 | Done | time, drive-through, stop-and-go, grid drop, points, DSQ |
| STW-104 | Fairness score, reputation cost, team complaints, appeals, pressure from teams and press | Systems Designer | STW-103 | Done | correct/wrong verdict, appeal upheld removes the penalty |
| STW-105 | Repeat offenders and consistency check in the season log | Data Analyst + Systems Designer | STW-104 | Done | `repeatOffenders`, `inaccurateCalls` |
| STW-106 | In-game rulebook page and stewards log screen | UI Programmer | STW-104 | Done | Stewards nav screen; rulebook linked from it |
| STW-107 | Steward state saved with the world and migrated | Database Engineer | STW-101 | Done | `World.steward`; 10 engine tests |
| STW-108 | Steward QA at 390×844 and sheet layout on iPhone | QA Director + Gameplay Tester | STW-103 | Done | bottom sheet, no horizontal overflow |

## Backlog (after Milestone 2)

| ID | Task | Owner | Status |
| --- | --- | --- | --- |
| ENG-201 | Short-format weekends | Race Control Designer | Removed | No short-format session exists, so no points are claimed |
| ENG-202 | Full contract negotiation loop with AI teams and drivers | Career Mode Designer | To do | Teams and drivers still re-sign themselves; the FIA sets the limits |
| ENG-203 | Team cost-cap audit minigame and financial reports | Economy Designer | Partial | Audit and investigations are live; no deeper interactive audit |
| ENG-204 | Marshal sector system and local yellows | Safety Specialist | To do |
| ENG-205 | Practice sessions and setup work | Race Simulation Specialist | To do |
| ENG-206 | Driver injury, replacement and medical protocols | Safety Specialist | To do |
| PLT-201 | PWA manifest and offline shell | Platform Engineer | To do |
| PLT-202 | Controller navigation for all menus | UI Programmer | To do |
| PLT-203 | Native shell feasibility (Capacitor) | Platform Engineer | To do |

## Milestone 4 — Reviewer fixes

| ID | Task | Owner | Status | Notes |
| --- | --- | --- | --- | --- |
| FIX-101 | Single-column Departments and Cases at 390 px | UI Programmer | Done | `.dept-layout`, `.cases-layout`, `.stat-strip.four`; every screen 382 px wide at 390 |
| FIX-102 | Season review shows the current season | Career Mode Designer | Done | No fallback to an older archive |
| FIX-103 | Real steward penalties: points deduction and severe DSQ | Stewards Specialist | Done | `World.pointDeductions`; `harsh` calls allowed on high severity |
| FIX-104 | Remove the fake short race | Race Control Designer | Done | Points, flags, "Shootout" labels and the regulation are gone; saved worlds are migrated |
| FIX-105 | Automatic calls stay out of the fairness record | Systems Designer | Done | `autoResolveSteward` writes no decision and no score |

## Closed this pass

| ID | Task | Result |
| --- | --- | --- |
| BUG-014 | Qualifying grid penalty stayed in the session after the grid was set | Fixed; regression test added |
| BUG-015 | Results screen overflowed horizontally at 390 px | Fixed with wrapped winner badges; rechecked at 390 |
| BUG-016 | Instant race path duplicated race loops in the app | Replaced with `simulateActiveRaceHeadless` |
| BUG-017 | Dev preview hostname changed and returned 403 | Restarted dev server with the new allowed host |
| BUG-018 | Headless race stalled on a pending steward incident | `autoResolveSteward` runs in the headless loop and before publishing |
| BUG-019 | Departments and Cases broke at 390 px | Single-column classes; all screens 382 px wide at 390 |
| BUG-020 | Second season review showed the first season | Review uses the current year only |
| BUG-021 | Points deduction did not move the standings | `World.pointDeductions` in `computeStandings`; 26 → 24 checked |
| BUG-022 | DSQ and points always scored wrong | `harsh` calls fair on severe incidents |
| BUG-023 | Fake short-race points and labels | Short-format rules removed and saved worlds migrated |
| BUG-024 | Automatic calls counted on the fairness record | Auto calls record no decision |

## Milestone 5 — Money and contracts

| ID | Task | Owner | Status | Notes |
| --- | --- | --- | --- | --- |
| FIN-201 | FIA income: entry fees, broadcast share, sponsorship, fines | Economy Designer | Done | `src/engine/finance.ts`; broadcast follows reputation, sponsorship follows public opinion |
| FIN-202 | FIA costs: salaries, travel, development, prize money | Economy Designer + Simulation Programmer | Done | one round billed per weekend; prize money leaves the FIA at season end |
| FIN-203 | Season budget plan with limits and consequences | FIA Governance Designer | Done | staff, travel and development lines; short lines cost morale and reputation |
| FIN-204 | Team commercial agreements: entry fee, prize share, cap level | Economy Designer | Done | `World.finance.agreements`; cap level follows the Team Budget Cap regulation |
| FIN-205 | Cost cap audit with real penalties | Stewarding Specialist + Economy Designer | Done | audit opens a technical case; fine, points deduction or DSQ from the round |
| FIN-206 | Driver and staff contracts with performance and exit clauses | Career Mode Designer | Done | length, value, target and exit fee; compliance audit opens procedural cases |
| FIN-207 | Finance department screen | UI Programmer | Done | accounts, budget plan, agreements, contracts, cost cap; 382 px wide at 390 |
| FIN-208 | Finance and contracts in the in-game rulebook | UI Programmer | Done | "Money and contracts" section |
| FIN-209 | Finance tests and save migration | QA Director + Database Engineer | Done | 20 tests in `tests/finance.test.ts`; old saves get accounts |
| FIN-210 | Season review shows the points deduction marker | UI Programmer | Done | archive stores deductions; "24 −2" checked at 390 |
| QA-501 | Remove leftover short-format wording from studio docs | Project Manager | Done | generator updated and role cards regenerated |
| QA-502 | Phone text clipping in rule rows and department cards | UI Programmer | Done | badges wrap; range inputs use no side margin; no element overflows |

## Milestone 6 — Money rules from the reviewer

| ID | Task | Owner | Status | Notes |
| --- | --- | --- | --- | --- |
| FIX-201 | One surplus rule that includes prize money | Economy Designer | Done | `balance()` returns income, cost, prize and net; badge and debt check use `net` |
| FIX-202 | Fines are not billed again in later rounds | Economy Designer | Done | Round billing uses `recurringIncome()`; fines and sanctioning fees are one-off lines |
| FIX-203 | Race sanctioning fee appears in the accounts | Economy Designer | Done | $1.8M × completed rounds, shown as "Race sanctioning fees" |
| FIX-204 | Team Budget Cap change reaches agreements and audits | FIA Governance Designer | Done | `setRegulation('budgetCap')` rewrites every agreement `capLevel`; audit uses it |
| FIX-205 | A DSQ decided before the result applies at the next round | Stewards Specialist | Done | `World.pendingDsq`; `applyPendingDsq()` runs in `finalizeRace` |
| FIX-206 | Audit count never exceeds the allowance | UI Programmer | Done | Development line clamps `auditsLeft`; UI shows the clamped value |
| FIX-207 | No contract starts over the FIA limit | Career Mode Designer | Done | Default limits 4 seasons / $18M; old saves migrate to the new defaults |
| FIX-208 | Released and expired staff contracts leave the save | Database Engineer | Done | `syncContracts` keeps only active records; migration prunes too |

## Milestone 7 — AI Stewarding Department

| ID | Task | Owner | Status | Notes |
| --- | --- | --- | --- | --- |
| STW-101 | Architecture, hierarchy, data model and interface in docs/studio | Systems Designer | Done | `docs/studio/STEWARD_SYSTEM.md` |
| STW-102 | Ten agents with identity, rank, authority and activity history | Stewards Specialist | Done | `src/engine/steward-dept.ts`; all ten have a working pipeline step |
| STW-103 | Automatic incident detection and Race Control notification | Stewards Specialist | Done | Reads `race.incidents`; one case per incident; idempotent |
| STW-104 | Nine-source evidence record with honest limits | Evidence Designer | Done | `buildEvidence()` marks a source available only when a real race field backs it; camera, radio and telemetry sources are named as missing limitations |
| STW-105 | Guideline penalty system | Stewards Specialist | Done | `OFFENCE_GUIDE`; deterministic recommendation from severity, evidence and repeat record |
| STW-106 | Driver and team hearings | Stewards Specialist | Done | Hearing Agent, summons, statements, questions, record |
| STW-107 | Official FIA decision documents | UI Programmer | Done | number, Grand Prix, session, driver, team, incident, evidence, regulations, findings, decision, signer, timestamp |
| STW-108 | Live race integration and document for referee calls | Systems Designer | Done | `runStewardDepartment()` in `finalizeRace` |
| STW-109 | Player career roles and reviews | Career Mode Designer | Done | five roles; player decides in steward roles; review every 5 decisions |
| STW-110 | Phone UI with tap-to-open panels | UI Programmer | Done | seven tabs on the Stewards screen |
| STW-111 | Stewarding tests and save migration | QA Director | Done | 14 tests in `tests/stewarding.test.ts`; old saves get a department |
| STW-112 | Remaining race events (unsafe release, flags, false start) | Race Simulation Specialist | Partial | The guide and data model support them; the race loop does not yet produce them |
| STW-113 | Appeals and reviews of department decisions | Legal Designer | Partial | Race referee appeals exist; department decisions have no appeal flow yet |

## Milestone 8 — Live Race Intelligence

| ID | Task | Owner | Status | Notes |
| --- | --- | --- | --- | --- |
| RCI-101 | Intelligence architecture, agents and data model in docs/studio | Systems Designer | Done | `docs/studio/RACE_INTELLIGENCE.md` |
| RCI-102 | Ten live agents with identity, rank, job and a real feed step | Broadcast Systems Designer | Done | `src/engine/raceintel.ts`; deterministic feed, no invented events |
| RCI-103 | Track intelligence and corner explanations | Track Data Designer | Done | length, corners and DRS come from the circuit; surface, pit entry/exit, sector notes, braking zones and corner types are labelled as a generic guide, not track facts |
| RCI-104 | Car and live telemetry page | Telemetry Engineer | Done | speed from real lap time; gear/RPM/throttle/brake/DRS from a labelled model |
| RCI-105 | Tyre intelligence | Tyre Engineer | Done | real compound, wear and age; grip, temperature and remaining life modelled |
| RCI-106 | Pit stop records, crew view and strategy | Pit Strategy Designer | Done | real `RaceState.pitStops`, stationary and pit-lane time, eight crew roles, undercut note |
| RCI-107 | Weather and Race Control explanations | Race Control Designer | Done | real temperatures, wind, humidity, wetness; every flag explained |
| RCI-108 | Tap-to-open Race Intelligence panel and camera zoom/follow | UI Programmer | Done | seven tabs; timing row opens the car page; 2D map only |
| RCI-109 | Understand the Race learning mode | UX Writer | Done | every page gives a simple line and an advanced disclosure |
| RCI-110 | Race intelligence tests and save migration | QA Director | Done | 18 tests in `tests/raceintel.test.ts`; old races get the new fields |
| RCI-111 | Sprint races | Race Simulation Specialist | Not built | Removed earlier as fake; not rebuilt, so no sprint data is shown |
| RCI-112 | Practice sessions | Race Simulation Specialist | Not built | No practice session exists in this build |
| RCI-113 | 3D or native PC/console race view | Platform Engineer | Not built | The game is a 2D web build for phone and desktop browsers |

## Milestone 9 — Review 2 fixes

| ID | Task | Owner | Status | Notes |
| --- | --- | --- | --- | --- |
| REV2-901 | Keep the Race Intelligence panel live without closing player-opened parts | UI Programmer | Done | Feed notes update in place; the feed and car Advanced disclosures keep their open state; the car select stays in place |
| REV2-902 | Make the evidence room honest | Evidence Designer | Done | `buildEvidence()` and `documentRefereeCalls()` use only real race fields; cameras, radios and telemetry are always missing limitations; a time penalty needs 3 real records |
| REV2-903 | Label the corner and track guide as generic | Track Data Designer | Done | `TRACK_GUIDE`; surface, pit entry/exit, sector notes, braking zones, elevation and corner types are labelled as guide or estimate in data, feed and UI |
| REV2-904 | Green flag affected cars and crew animation time | Race Control Designer | Done | Green flag affects no car (lapped cars removed); crew working window and animation duration follow the recorded `stationaryMs` |
| REV2-905 | Cap case round, car selector and agent merit | Systems Designer | Done | Cost cap case uses the Finance round; car select keeps all 20 cars including DNF; agent reviews and merit change every fifth case |

## Milestone 10 — Review 3 fixes and public source

| ID | Task | Owner | Status | Notes |
| --- | --- | --- | --- | --- |
| REV3-1001 | Clamp telemetry and every displayed percentage to its real range | Telemetry Engineer | Done | Brake and throttle are clamped 0–100 %; gear, RPM, lap fraction, tyre wear/grip and weather wetness/humidity are clamped; weather UI and accuracy use the same limit |
| REV3-1002 | Evidence never shows more laps than the race distance | Evidence Designer | Done | Timing uses `car.lap - 1` limited to `totalLaps` (for example 30 of 30); lap numbers in evidence text are limited to the race distance |
| REV3-1003 | Write a no-further-action decision line once | Stewards Specialist | Done | `decisionLine()` writes the penalty label only when the detail does not already contain it; used by department and referee documents and the decision message |
| REV3-1004 | DSQ cars at the bottom of the classification and saved as DSQ | Database Engineer + Stewards Specialist | Done | `markResultDsq()` and `reorderClassification()` move DSQ cars below every classified car, renumber positions and points, set the saved race car to `dsq`, and migration applies the same rule to old saves |
| REV3-1005 | Publish the source on GitHub | Platform Engineer | Done | Full source, tests and docs pushed to `demoo5060-sketch/fia-formula-1` `main`; README has install, run, test and live link; no secrets, `node_modules` or build output |

## Milestone 11 — Master brief: Phase 1 (race rendering, camera, track, replay) and Phase 2 (car movement, contacts, timing, drivers, pits, tyres)

Source: master development brief, Parts 1–13. All items below are for the 2D web phone build (390×844). The brief asks for 3D, console and controller work in other parts; those parts are not built and are named in the limits below.

| ID | Task | Owner | Status | Notes |
| --- | --- | --- | --- | --- |
| M11-1101 | Real track geometry model | Track Data Designer | Done | `src/engine/track.ts`: centre line, corner detection and numbers, DRS zones, pit lane, kerb, run-off, gravel and barrier bands. Length is a labelled estimate (212 km/h reference speed); widths are model values. |
| M11-1102 | Detailed top-down F1 car renderer | UI Programmer | Done | `src/ui/carrender.ts`: floor, front and rear wing, endplates, nose, sidepods, engine cover, halo, cockpit, helmet, four tyres with compound colour, race number, off-track ring, leader highlight, pit marker. Scale is linear at every size; the body is never a circle. |
| M11-1103 | Track renderer with white track-limit lines, kerbs, run-off and gravel | UI Programmer | Done | `src/ui/trackrender.ts`: road, kerb blocks, run-off, gravel, barrier, DRS lines, sector lines, pit lane and boxes, start line, turn numbers. The visual road width is widened for the phone screen (12 m drawn as 9–24 px); positions along the track are accurate. |
| M11-1104 | Seven camera modes with smoothing and saved preferences | UI Programmer | Done | `src/engine/camera.ts` and camera panel in `src/ui/raceview.ts`: overview, follow car, battle, leader, incident, sector, manual. Zoom 0.7–4.5×, follow distance, smoothing, pan speed, auto-switch, labels, info, pause and reset. Drag, pinch, wheel and arrow keys pan. |
| M11-1105 | Cars have a real lateral position, spin angle and track-limit state | Simulation Programmer | Done | `RaceCar.lat`, `yaw`, `offTrack`, `wheelsOutside`, `trackLimitStrikes`, `offSinceT`, `offAheadId`, `offLat`, `contactCooldown`. Wheels are checked one by one: all four wheels outside the white line is off track; a wheel on the kerb is legal. |
| M11-1106 | Off-track and barrier incidents come from simulated positions | Race Simulation Specialist | Done | `updateTrackLimits`, `finishOffTrackEpisode`, `barrierHit` in `race.ts`. An incident records the real lap fraction, lateral point, turn number and wheel state. Only mechanical failures stay random. |
| M11-1107 | Contacts, passing and hold rule | Race Simulation Specialist | Done | `updateLateral`, `detectContacts`, `handleContact`: attack to a side with clear space, hold the side, defend, hold gap (6.2 m) and no overlap without a contact. Contacts set a cool-down. |
| M11-1108 | Driver behaviour differences | Simulation Programmer | Done | Racing line to the inside of the next corner, attack side, defence, awareness of a car alongside, mistakes from consistency, wetness and damage, wet spins on dry tyres. |
| M11-1109 | Exact finish times, gaps and intervals | Timing Engineer | Done | Finish times remove the overshoot past the line; timing tower shows lap-based gap and interval, real time gaps for finished cars, and applies time penalties to the provisional order. |
| M11-1110 | Recorded replay (never re-simulated) | Simulation Programmer | Done | `src/engine/replay.ts`: frames every 2 s (distance, lateral, spin, status for all 20 cars), cap 2200 frames, interpolated playback, speed 0.25–4×, jump markers, incident window. Replay function is pure: a test confirms it does not change race state. |
| M11-1111 | Replay bar and steward incident replay from recorded frames | UI Programmer | Done | Replay bar: start, −5 s, play/pause, +5 s, speed, previous and next incident, slider. Steward modal: Before, Contact, After and Play buttons, drawn from recorded frames. |
| M11-1112 | Timing table, car page and weather box | UI Programmer | Done | Timing table: P, driver, gap, interval, tyre, stops, last, best. Car page adds lap, damage (labelled model), penalties, side, track limits and recent incidents. The old weather box formula is removed; the box shows real race weather fields. |
| M11-1113 | Steward department auto-cases for new incident types | Stewards Specialist | Done | Track-limits cases open only when an advantage is gained or a driver reaches the strike limit (2, 3 or 4 depending on the track-limits regulation). Plain off-track runs, barrier hits, mechanical failures and weather spins create no department case. Phase 3 update: department cases open for collisions, track-limits, yellow-flag infringements and unsafe releases only. |
| M11-1114 | Save migration for the new fields | Database Engineer | Done | `save.ts` fills camera preferences, car lateral state, replay, incident location and driver numbers for old saves. Export/import keeps all of them. |
| M11-1115 | Tests for Phase 1 and Phase 2 | QA Director | Done | 54 new tests in `tests/trackcamera.test.ts`, `tests/roadsim.test.ts` and `tests/carrender.test.ts`; 161 tests pass in 10 files. |
| M11-1116 | Phone layout check at 390×844 | Gameplay Tester | Done | Race screen, camera panel, replay bar and steward modal open at 390 px with no sideways page scroll (page width 382 px). Camera panel scrolls inside its box. |
| M11-1117 | 3D race view, console builds and controller navigation | Platform Engineer | Not built | The game is a 2D web build. The camera system works with touch, mouse and keyboard only. |
| M11-1118 | Weather that changes the track model, fuel load, practice and sprint | Race Simulation Specialist | Not built | Weather changes grip, mistakes and tyre choice. Fuel is not simulated. No practice or sprint session exists. |

## Milestone 12 — Master brief: Phase 3 (race control, flags, steward investigations, evidence, regulations, penalties) and Phase 4 (championship, season, tyres and pits, AI, weather, save system)

Source: master development brief, Part 21 Phase 3 and Phase 4, building on Parts 8, 9, 10, 11, 12, 13, 14 and 15. Phase 1 and Phase 2 work from Milestone 11 is unchanged.

| ID | Task | Owner | Status | Notes |
| --- | --- | --- | --- | --- |
| M12-1201 | Referee reviews come from real race incidents | Stewards Specialist | Done | `reviewRaceIncident` and `queueRefereeReview` in `src/engine/stewards.ts` replace the random incident generator (`createStewardIncident`, `maybeSpawnStewardIncident` removed). Collision → contact, track-limits → track-limits, yellow-flag → yellow-flag, unsafe-release → unsafe-release. Description, lap, fraction, lateral offset, turn, cars and severity come from the `RaceIncident`. One pending review at a time; `reviewedIds` stops repeats. No live pause for off-track, barrier, mechanical or weather events. |
| M12-1202 | Rulebook honesty | Stewards Specialist | Done | Each rulebook entry has `live` and `liveNote`. Contact, track limits, unsafe release and yellow flags are live. Blocking, jump start and blue flags are marked "Not produced by the current simulation". The Rules screen shows the model note. `flagMeanings` marks the blue flag "Not used in this build". |
| M12-1203 | Deterministic flag rules | Race Simulation Specialist | Done | `neutraliseFor` replaces `maybeNeutralise` (random dice removed). A car stopped on the racing line: Safety Car when `safetyCarThreshold` is 50 % or more, else sector double yellow. A car that spins, or stops on the surface away from the racing line: sector double yellow. A car off the racing surface (barrier, run-off): sector yellow. No flag when both cars drive on. Each flag stores `flagCause`, `flagSource`, `flagFrac`, `flagSector` and `flagSinceLap`. |
| M12-1204 | Local sector flags | Race Simulation Specialist + UI Programmer | Done | Yellow and double yellow slow only cars in `flagSector` (1.0 outside the sector, 0.86 yellow, 0.62 double yellow). Lateral racing and the queue rule apply inside the flagged sector only. Race Control has a sector selector (All, S1, S2, S3) for player flags and shows the recorded flag cause. |
| M12-1205 | Real yellow-flag violations | Race Simulation Specialist | Done | Once per car per flag period, a driver in a flagged sector either slows or keeps racing speed. The chance is our model from consistency and aggression (higher in the wet). An ignoring car keeps speed factor 1 and creates a real `yellow-flag` incident with its lap fraction, lateral offset, sector and turn. |
| M12-1206 | Unsafe release from real pit timers | Race Simulation Specialist | Done | When a car's `pitTimer` reaches zero while another pitting car leaves its own box within the model release window (`releaseWindowMs`, 400–800 ms from team reliability), a real `unsafe-release` incident is recorded with both cars and the gap in ms. Crew stationary time now follows team reliability. |
| M12-1207 | Pit lane open/closed control | Race Simulation Specialist + UI Programmer | Done | `setPitLaneClosed` sets `RaceState.pitClosed`. A closed pit lane blocks every planned stop and logs the change. Race Control has a Pit lane OPEN/CLOSED button. |
| M12-1208 | No invented FIA clauses | Stewards Specialist + Technical Writer | Done | All 13 `OFFENCE_GUIDE` entries cite "Game rulebook (model) — …". Referee documents cite "Game rulebook (model) — on-track conduct". `tests/stewarding.test.ts` checks the model label. |
| M12-1209 | Evidence from real data | Evidence Designer | Done | `buildEvidence` links the real `RaceIncident` (description, lap fraction, lateral offset, severity) and the nearest recorded replay sample (lap fraction, lateral offset) into the positioning record. Race Control evidence names the flag and its cause. Onboard, external, radio and telemetry stay honestly unavailable. |
| M12-1210 | Penalty calculations | Stewards Specialist | Done | Warning carries 0 penalty points. 5s/10s add time and 2 points. Drive-through and stop-go: running car loses 18 s / 22 s on track (model); a car that is not running converts to 20 s / 30 s. Referee warnings, quick Race Control penalties (now including drive-through and stop-go) and department decisions share `awardPenaltyPoints`; reaching the `penaltyPoints` regulation gives an automatic back-of-grid penalty. |
| M12-1211 | Classification amendments | Timing Engineer | Done | `addRaceTimePenalty` adds seconds to the round result when the car has a classification time, reorders the result and re-scores it. A DNF or a car without a result carries the seconds to the next race. Department 5s, 10s, 20s and 30s penalties after the race now amend that round instead of the next race. |
| M12-1212 | No double jeopardy | Stewards Specialist | Done | The steward department skips any incident the race referee already called (decision `raceIncidentId`) and any incident auto-resolved in an AI-only race (`handled` set). Before this, one collision could get a referee penalty and a department penalty. |
| M12-1213 | Championship points system regulation | Championship Administrator | Done | New regulation `pointsSystem`: 0 = 25-18-15-12-10-8-6-4-2-1 with fastest-lap point for the top ten, 1 = 10-8-6-5-4-3-2-1, 2 = 10-6-4-3-2-1. `pointsFor`, `fastestLapBonus`, `pointsSystemOf` and `reorderClassification(result, world)` use it. A change re-scores every result of the season (`rescoreResults`). |
| M12-1214 | Save system hardening | Database Engineer | Done | `saveShapeProblem` validates teams, drivers, calendar, results, regulations, race index and year for import and load. `importWorld` throws clear messages; `loadGameResult` returns a reason without throwing and does not change a damaged slot. Migration adds the `pointsSystem` regulation, flag, pit-lane and discipline fields, `reviewedIds`, and drops an old pending review that has no real race incident behind it. |
| M12-1215 | Tyres, pit strategy and driver AI (Phase 4) | Race Simulation Specialist | Done | Tyre wear uses driver consistency (tyre management). `shouldPit` uses driver consistency and aggression and team reliability instead of the hashed driver id and the random undercut; it reacts to the Safety Car and allows an undercut by aggressive drivers. Wet pace uses wet skill from consistency and racecraft. |
| M12-1216 | Race director radio, flag meanings and control page text | UI Programmer | Done | `controlInfo` returns the flag cause and sector, names the affected sector and links the incident at the flag fraction. |
| M12-1217 | Tests for Phase 3 and Phase 4 items | QA Director | Done | 25 new tests in `tests/phase3.test.ts`; 186 tests pass in 11 files. Updated tests: `tests/stewards.test.ts` (real incident fixture, `reviewRaceIncident`), `tests/stewarding.test.ts` (model rule label, penalties amend the round classification), `tests/engine.test.ts` (real referee calls can add to a Race Control penalty). |
| M12-1218 | Phone layout and live control check at 390×844 | Gameplay Tester | Done | Dev server in the browser at 390×844: page width 382 px, no sideways scroll. Rulebook shows the model note and the live/not-produced labels. Race Control sector 2 yellow showed its cause, pit lane toggled OPEN/CLOSED, green cleared the flag, and the referee modal showed a real contact with recorded incident data and the recorded replay. |
| M12-1219 | Season management expansion | Championship Administrator | Not done this turn | Season archives, rollover, calendar and regulation history were already in place. No new season-management features were added. |
| M12-1220 | Full tyre temperature, fuel and wet crossover model | Race Simulation Specialist | Not done this turn | Tyres have compound, wear and grip effect only; no tyre temperature. Rain crossover uses a fixed wetness threshold, not a tyre-by-tyre model. Fuel is still not simulated. |

## Milestone 13 — Master brief: Part 23 (complete FIA roles and department system)

Source: master development brief, Part 23. Phase 1 to 3 work and Milestone 12 stay as they are. New engine modules: `src/engine/role-defs.ts` (role, permission and message data) and `src/engine/roles.ts` (permission gate, action handlers, messages, dashboards, AI agents). The state lives in `world.roles` and is saved, exported, imported and migrated with the world.

| ID | Task | Owner | Status | Notes |
| --- | --- | --- | --- | --- |
| M13-1301 | 15 FIA roles with real, different work | Technical Director | Done | FIA President, Race Director, Chief Steward, Steward, Technical Delegate, Sporting Delegate, Safety Delegate, Medical Delegate, Clerk of the Course, Marshal, Scrutineer, Pit Lane Official, Timing Official, Championship Administrator, FIA Communications Officer. Each has its own responsibilities, permissions and action handlers. No two roles share the same permission set, and every role has at least one permission that no other role has (tested). |
| M13-1302 | Permission system and action log | Technical Director | Done | `can(role, action)` is checked on every action. An action outside the role is refused, changes nothing, and goes into the log with `REFUSED` (role, actor, action, round, year). Every allowed action is logged too. The log is capped at 300 entries and survives role switches and saves. Steward penalties have a separate authority list: Steward = no further action, warning, reprimand, 5 s; Chief Steward = up to a grid penalty; points deduction, disqualification and suspension need the FIA President. |
| M13-1303 | Role dashboards | UI Programmer | Done | `roleDashboard(world, role)` builds the role's view: responsibilities, permissions, pending decisions, active tasks, notifications with unread count, race information for that role, department status (head, staff, morale, performance, budget), AI agent with activity history, and recent actions. Each of the 15 dashboards shows different race information (tested). The Roles screen renders it at 390×844 with no sideways scroll. |
| M13-1304 | One AI agent per role | Technical Director | Done | Each role has a named agent with a stated authority. At the end of each race round `runRoleAgents` runs the agents once through the same permission gate as the player (`doRoleAction` with actor `ai`). Agents work from the recorded race, steward, replay, technical, timing and result data. They never issue penalties, approve or reject major penalties, set flags, change a steward decision or reply to themselves; those wait for the role holder (tested). Each agent keeps an activity history and counters. |
| M13-1305 | Department communication | Technical Director | Done | Eight message kinds: incident report, technical report, safety report, race-control message, stewarding decision, official instruction, request for investigation, urgent notice. Messages are addressed to a role; the inbox and unread counter are per role. Routing is fixed per handler (for example marshal reports go to the Race Director and the Chief Steward; investigation requests go to the Chief Steward; the safety and medical suspension notices go to the Race Director). |
| M13-1306 | Two ways to play and role switching | UI Programmer | Done | Individual Role Mode: work in the selected role; other departments run by their AI agents; switch role at any time. FIA Management Mode: organisation overview of all 15 roles (unread, open items, last action) and switch into any role to act. A switch never bypasses a permission: each action is checked against the role that holds it when it runs. Earlier decisions, messages and the log are kept (tested). |
| M13-1307 | Race Director actions | Race Simulation Specialist | Done | Flags (yellow or double yellow on the whole track or one sector, Safety Car, VSC, red, green, restart), pit lane open/closed, race-control penalties (warning, 5s, 10s, drive-through, stop-go, DSQ) and the race-control brief. All of them call the existing Phase 3 race functions, so sector flags, the real penalty model and recorded causes stay as they are. Refused when the session is not running or already finished. |
| M13-1308 | Clerk of the Course and Marshal | Race Simulation Specialist | Done | Clerk: reports track and weather conditions from the session record; assigns the marshal post to the sector with the most recorded incidents (stored in `roles.marshalSector`) and sends an official instruction to the Marshal. Marshal: reports a recorded incident in the assigned sector (once per incident), shows a local yellow flag for a recorded incident only while the track is green, and reports sector conditions. A marshal cannot issue a penalty or change an active flag. |
| M13-1309 | Steward, Chief Steward and President workflow | Stewards Specialist | Done | Steward: investigate a case, review the recorded replay samples (real replay frame nearest the incident time), recommend a call to the Chief Steward (one recommendation per case), and issue standard penalties only. Chief Steward: assign a case, consistency review against earlier decided calls of the same offence this season, and rule up to a grid penalty. A major penalty creates an approval request and an urgent notice to the FIA President; the case stays open until the President approves or rejects. Approve publishes the decision through the existing steward document pipeline; reject returns the case to the Chief Steward with a message. The President cannot rule on a case directly (tested). |
| M13-1310 | Technical Delegate and Scrutineer | Stewards Specialist | Done | Game scrutineering model (our model, labelled in the text): a recorded team reliability index under 60 and duplicate car numbers are the only technical checks the recorded data supports; the game records no component parts, car weights or power-unit counts and the reports say so. Scrutineer inspects the recorded cars (tyres, stops, damage, team index) and reports suspected violations to the Technical Delegate. The Technical Delegate sends a technical report and, when a recorded value breaks the model, a request for investigation to the Chief Steward. Neither can issue a penalty or open a steward case. |
| M13-1311 | Sporting, Safety and Medical Delegates | Stewards Specialist | Done | Sporting: real compliance snapshot (penalty-point limit, drivers near the limit, pending grid and time penalties, pending disqualifications, open cases); a real pending disqualification sends an urgent notice to the Race Director. Safety: safety assessment from recorded wetness and barrier/off-track events; recommends suspension to the Race Director at wetness 60 % or more, or after a high-severity barrier or off-track event in the last 3 laps (model thresholds), but cannot stop the session; safety review of the circuit and session. Medical: reviews recorded incident exposure and states clearly that the game does not simulate injuries, medical records or a medical car; urgent notice only for real high-severity incidents. |
| M13-1312 | Pit Lane Official, Timing Official, Championship Administrator, Communications Officer | Technical Director | Done | Pit Lane Official: real pit-stop summary (fastest and slowest stationary time), unsafe-release incidents reported to the Chief Steward once each, and an honest note that no pit-lane speed trace is recorded. Timing Official: validates positions, finish times, lap counts and the fastest lap against the race record; real irregularities send an urgent notice; timing summary from the classification. Championship Administrator: recomputes points from the recorded results and corrects a mismatch; publishes the standings. Communications Officer: publishes only the next unannounced decision document or race result as an official news item; reports when nothing is new. |
| M13-1313 | Save, export and migration for roles | Database Engineer | Done | `world.roles` is created with the world, saved, exported and imported. Old saves get the default roles state (15 agents, President, Management Mode). A damaged roles record is repaired, not trusted. Import rejects a non-object roles record with a clear message. |
| M13-1314 | Tests for the role system | QA Director | Done | `tests/roles.test.ts`: 27 tests. Covers role and permission definitions, refusal log, role switching and mode switching, all 15 dashboards, per-role pending decisions, unread counters, every role action handler with real data, the escalation and approval workflow, no double authority, message routing and all eight message kinds, AI agent behaviour and limits, and save migration. Full suite: 213 tests pass in 12 files. |
| M13-1315 | Phone layout and role screen check at 390×844 | Gameplay Tester | Done | Dev server in the browser at 390×844: page width 382 px, no sideways scroll, no console errors. Role chips show unread (red) and open-item (yellow) badges. Switching to Race Director showed its flag, pit-lane and penalty controls and no steward decision buttons; Marshal showed sector tasks and no flag or penalty controls; Steward showed no race controls. The race-control brief action, the role agents run (17 actions for the round) and role switching all reported from recorded data. A pending case with its decision buttons was not produced in the browser session; those buttons are covered by the engine tests. |
| M13-1316 | Live-session AI actions for the Marshal role | Race Simulation Specialist | Not done | AI agents run at the end of each race round. The live marshal flag action exists for the role holder and is tested, but an AI marshal does not show flags on its own during a running session. |
| M13-1317 | Real component, weight and power-unit data for technical checks | Technical Director | Not done | The game records team technical indices, tyres, stops, damage and car numbers only. Technical compliance is therefore a narrow model check. No physical car parts, weights or power-unit counts are simulated. |
| M13-1318 | Separate career progression for the 15 roles | UI Programmer | Not done | The earlier five-role steward career (rank, reviews) is kept unchanged. The 15 roles share one player identity; there is no separate rank ladder per role yet. |
| M13-1319 | Role task roster and shift planning | UI Programmer | Not done | AI agents are fixed per role; the player cannot reassign an agent from one role to another. |

## Blockers

No open blockers. Next: live-session AI marshal flags (M13-1316), separate rank ladders per role (M13-1318), practice sessions (RCI-112), real sprint format (RCI-111), blocking/jump-start/blue-flag events for the rulebook, tyre temperature and wet crossover model (M12-1220), 3D view and console work (M11-1117), fuel model (M11-1118).
