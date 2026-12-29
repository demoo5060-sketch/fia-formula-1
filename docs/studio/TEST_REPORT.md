# Test Report — Milestone 8

Owner: QA Director. Only checked behaviour is recorded here.

## Automated checks

Command: `npm test` — **94 tests passed** across seven files.

| File | Tests | Covers |
| --- | --- | --- |
| `tests/engine.test.ts` | 14 | race weekend, flags, penalties, governance, season rollover, scenarios, export/import |
| `tests/qualifying.test.ts` | 5 | full session grid, red-flag clock stop, send out / delete lap / grid penalty, race grid handoff, safety-car bunching |
| `tests/save.test.ts` | 4 | manual slot round trip, autosave replacement, export/import and malformed files, slot delete |
| `tests/stewards.test.ts` | 16 | rulebook, incident pause, verdicts, points deduction, severe calls, auto calls, second season |
| `tests/finance.test.ts` | 28 | income and costs, budget limits, round billing, prize money, one surplus rule, fines not re-billed, cap change, pending DSQ, audit allowance, contracts, migration |
| `tests/stewarding.test.ts` | 12 | agent roster, evidence limits, investigation, guideline calls, penalty effects, player decisions, agent activity, career reviews, referee documents, save migration |
| `tests/raceintel.test.ts` | 15 | track and corner facts, telemetry model, tyre state, weather, flags, real pit records, agent feed, learning explanations, race save migration |

Build: `npm run build` — TypeScript check and Vite production build passed.

## Browser checks (dev server, 390×844 viewport)

| Check | Result |
| --- | --- |
| Menu loads, no horizontal overflow | Pass |
| Career start → HQ → Race Control opens qualifying | Pass |
| Live clock counts down, timing table has 20 rows and reorders | Pass |
| Send out adds a green-light note for the selected driver | Pass |
| Delete lap removes the best time and logs it | Pass |
| Red flag freezes the clock (04:12 → 04:12 after 1.5 s) | Pass |
| Resume restarts the clock (04:12 → 03:36) | Pass |
| +3 grid penalty logged and driver drops in the final grid | Pass |
| Track limits sweep runs and is limited to 3 uses | Pass |
| Simulate to end sets the grid and enables Start Grand Prix | Pass |
| Start Grand Prix opens Race Control with the qualifying order | Pass |
| Sound toggles ON/OFF in qualifying and Race Control | Pass |
| No console errors during the flow | Pass |
| Quick simulate completes a race and opens results | Pass |
| Results screen at 390 px has no horizontal overflow | Pass (after fix) |
| Manual slot 1 save, page reload, load | Pass; toast "Save loaded.", Adam · 2027 |
| Import an exported save file | Pass; toast "World imported." |
| Import a malformed file | Pass; toast "Import failed: This file is not an FIA: Formula 1 save." |

## Stewarding pass (Milestone 3)

`npm test` → 34 passed (11 steward tests). `npm run build` passes. Public preview serves `index-Bl5dyWaf.js`.

| Check | Result |
| --- | --- |
| Incident panel shows who, what, rulebook line and an animated replay | Pass; bottom sheet at 390 |
| Race pauses on the incident and resumes after the call | Pass; clock 03:24 → 03:24 → 05:08 → 05:58 |
| Penalty menu lists 9 calls in two groups, thumb reachable | Pass; no horizontal overflow (382/382) |
| Correct call adds the penalty and shows `+5s` on the timing tower | Pass |
| Wrong call costs reputation, team complains, appeal can remove the penalty | Pass; "WRONG CALL … appeal is upheld" |
| Three wrong calls in a row raise pressure and a press news item | Pass; pressure 66/100, "The paddock is unhappy" |
| Inconsistent penalty for the same offence is flagged in the log | Pass |
| Steward state survives reload (autosave) | Pass; 4 rows after reload |
| Rulebook screen lists 7 offences with the usual penalty | Pass |
| Headless and quick races resolve a pending incident and finish | Pass (unit test) |
| No console errors during the flow | Pass |

## Reviewer fixes (Milestone 4)

`npm test` → 39 passed (16 steward tests). `npm run build` passes. Dev server checks at 390×844.

| Check | Result |
| --- | --- |
| Departments screen at 390 px | Pass; one column, each 358 px, scroll width 382 |
| Cases screen at 390 px, with a case open | Pass; one column, 358 px, scroll width 382 |
| HQ, Rules, Stewards, Standings, History, Saves, Help at 390 px | Pass; scroll width 382 on every screen |
| Qualifying and Race Control at 390 px | Pass; scroll width 382 |
| Season review after a season | Pass; 2027 champion from the live standings, not the injected 2026 archive |
| Start the next season | Pass; 2028, 12 rounds, all standings 0, `pointDeductions` empty |
| Short-format rules gone | Pass; no short-race wording on the Rules screen, format has 2 options |
| Points deduction in the standings | Pass; leader 26 → 24 with a −2 badge after the deduction |
| Steward log after one race | Pass; 3 calls, 3 correct, 0 wrong — only the player's calls |

## Money and contracts (Milestone 5)

`npm test` → 59 passed (20 finance tests). `npm run build` passes. Browser checks at 390×844 on the dev server.

| Check | Result |
| --- | --- |
| Finance screen at 390 px | Pass; scroll width 382 on every panel, no element wider than its box |
| Season accounts | Pass; income $101.6M, costs $84.4M, surplus $39.2M from the live world |
| Apply a budget plan | Pass; travel set to $12.0M, toast "Season budget plan applied." |
| Run a cost cap audit | Pass; "3 cost cap breach(es) found. Cases opened." and 3 cases on the Cases screen |
| Points deduction from a cost cap case | Pass; leader 25 → 0, −25 badge on the team's cars, Enzo Becker now leads |
| Rules screen with the new rulebook section | Pass; scroll width 382, long "Severe cases only" badge wraps |
| Season review deduction marker | Pass; injected archive shows "24 −2" |
| HQ department cards | Pass; no element clips on any card |

## Reviewer money rules (Milestone 6)

`npm test` → 67 passed (8 new finance tests). `npm run build` passes. Browser checks at 390×844 on the dev server.

| Check | Result |
| --- | --- |
| Season accounts agree with the badge | Pass; income $113.4M − total costs $89.2M = SURPLUS $24.2M, prize money inside the costs |
| Sanctioning fees and fines in the accounts | Pass; "Race sanctioning fees $7.2M" after 4 rounds; fines are a one-off line |
| Audits after lowering Development | Pass; "Audits left this season: 1 of 1" |
| Finance screen width | Pass; scroll width 382 |

## Stewarding department (Milestone 7)

`npm test` → 79 passed (12 steward tests). `npm run build` passes. Browser checks at 390×844 on the dev server.

| Check | Result |
| --- | --- |
| Seven tabs open on tap | Pass; My calls, Incidents, Evidence, Hearings, Decisions, Agents, Career |
| Incidents queue and case detail | Pass; YOUR CALL badge, assigned steward, Race Control notified, recommended call, findings |
| Evidence room | Pass; available and missing sources with the reason |
| Decision documents | Pass; FIA-2028-R03-007 shows Grand Prix, session, driver, team, incident, evidence, regulations, findings, decision |
| Hearings | Pass; statements, attendees and questions; no sideways scroll |
| Agents | Pass; 10 agents with rank, authority, cases and activity |
| Career | Pass; switched to Chief Steward, rank Deputy Chief Steward, player decides |
| Player call on a prepared case | Pass; 2 waiting → 1 waiting, documents 7 → 8 after the 5-second call |
| Every tab at 390 px | Pass; scroll width 382 on incidents, evidence, hearings, decisions, agents, career |

## Live Race Intelligence (Milestone 8)

`npm test` → 94 passed (15 race intelligence tests). `npm run build` passes. Browser checks at 390×844 on the dev server, with the real `RaceView` mounted against a fresh race.

| Check | Result |
| --- | --- |
| Seven intelligence tabs open on tap | Pass; Live feed, Track, Car, Tyres, Pit, Control, Weather |
| Every tab at 390 px | Pass; scroll width 382 on all seven tabs |
| Live feed facts | Pass; leader, 0.4 s battle, fastest lap, weather, flag and broadcast summary from the real race |
| Track tab and corner select | Pass; length, corners, DRS, elevation, sectors and the Turn 5 explanation |
| Car tab and car select | Pass; 20-car selector, speed, gear, RPM, DRS, gaps, sectors, model note |
| Tyre tab | Pass; every car sorted by wear with age, grip, temperature and remaining laps |
| Pit tab with a stop | Pass; in-pit phase, eight crew roles, 2.5 s stationary time, reason and next-stop note |
| Pit feed note | Pass; "Pit crew completed a stop" appears after a stop record |
| Camera zoom and follow | Pass; three controls present, page stays 382 px wide |
| Advanced explanations | Pass; every note and page has a simple line and an advanced disclosure |

Note: the app's own "Enter Race Control" click stalled the cloud browser, and the older public bundle did the same. That flow was not verified again. The race panel check used the real `RaceView` and engine modules directly in the browser.

## Not tested

- Real iPhone Safari hardware. The layout was checked only in a Chromium browser at 390×844.
- The replay view was checked as a still picture; the animation is short and was not watched frame by frame.
- Wet-weather spin behaviour has no dedicated assertion.
- Audio output was toggled, but sound quality was not heard by QA.
- Long multi-season runs after the finance ledger change.
- Real iPhone Safari hardware for the new tabs.
- Online play. There is no online play: the game is local and single-player.
- Sprint races and practice sessions. Neither exists in this build, so nothing was tested.
- The normal HQ → Enter Race Control → qualifying click path in this cloud browser (stalled, see note above).
- A real iPhone. Only Chromium at 390×844 was checked.
