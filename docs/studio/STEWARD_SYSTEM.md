# FIA Stewarding Department — architecture

Status: built in stages on top of the Finance milestone. No online play exists.
This system is local and single-player. The data model is plain JSON in `World`,
so a future online layer can share it, but there is no server and no multiplayer.

## 1. Modules

| File | Job |
| --- | --- |
| `src/engine/steward-dept.ts` | Pure data: agent roster, ranks, career roles, penalty labels, guideline table (`OFFENCE_GUIDE`), evidence labels. No simulation state. |
| `src/engine/stewarding.ts` | The pipeline: evidence record, recommendation, hearing, penalty effect, decision document, career update, race integration. |
| `src/engine/race.ts` | Calls `runStewardDepartment(world, race, result)` once per finished race. |
| `src/engine/world.ts` | Creates the department state, keeps `World.steward` (the referee), applies pending DSQ. |
| `src/engine/save.ts` | Migrates old saves: a missing `stewardDept` gets a full roster. |
| `src/ui/app.ts` | Stewards screen tabs: My calls, Incidents, Evidence, Hearings, Decisions, Agents, Career. |

The department never imports the race module, so there is no cycle.

## 2. Agent hierarchy

Ten agents. Each has an identity, a rank, an authority, a focus area, a skill,
a case count, a signed-document count and an activity history.

| Agent | Rank | Authority | Works on |
| --- | --- | --- | --- |
| Mira Okafor — Chief Steward | Head of Department | Leads every investigation, chairs hearings, signs every decision | Every case |
| Lars Berg — Steward 1 | Senior Steward | Driving incidents | collision, causing collision, dangerous driving, forcing off track |
| Sofia Marchetti — Steward 2 | Senior Steward | Overtaking and racing conduct | illegal overtaking, track limits |
| Daniel Whitfield — Steward 3 | Steward | Sporting regulations and penalties | false start, safety car, yellow flag, red flag, team violation |
| Aisha Rahman — Steward 4 | Steward | Technical and procedural | unsafe release, pit lane |
| Tomás Herrera — Steward Assistant | Assistant | Collects evidence, prepares the case report | Every case |
| Nia Coleman — Investigation Agent | Officer | Detects incidents, notifies Race Control, assigns the case | Every case |
| Viktor Ilyin — Evidence Agent | Officer | Pulls camera, telemetry, radio, positioning and timing records | Every case |
| Grace Mbeki — Hearing Agent | Officer | Summons drivers and teams, runs the hearing | Hearings |
| Hugo Laurent — Decision Agent | Officer | Writes and publishes the official document | Every decision |

Each agent in the pipeline has a working step: the Investigation Agent detects
and assigns, the Evidence Agent builds the evidence record, the Assistant
prepares the case, the matching Steward takes the case, the Hearing Agent holds
the hearing, the Chief Steward signs and the Decision Agent publishes.

## 3. Data structure

`World.stewardDept: StewardDeptState`

- `agents: StewardAgent[]` — identity, rank, authority, focus, skill, merit, cases, signed, history.
- `incidents: DeptIncident[]` — one per race incident:
  `year, round, grandPrix, session, lap, offence, severity, driverId, otherIds, teamId,
  description, detectedBy, reportedToRaceControl, assignedTo, evidence[], hearing,
  findings[], regulations[], recommended, status, penalty, decisionText, decidedBy, documentId`.
- `documents: DecisionDocument[]` — official decision records:
  `number, year, round, grandPrix, session, driver, team, incident, evidenceReviewed[],
  evidenceLimits[], regulations[], findings[], decision, penalty, decidedBy, at`.
- `stats` — incidents, investigated, hearings, published, no action, count by penalty.
- `career` — role, rank, reputation, reviews[], decided.

Evidence item: `source, label, available, detail`. Sources: onboard, external,
driver radio, team radio, telemetry, speed and braking, positioning, timing,
race control. Availability comes from race facts (car retired, damage, data
link). A source without a record is stored as `available: false` with the reason.
It is never filled with a made-up finding.

## 4. Pipeline

1. Detect — Investigation Agent reads `race.incidents` and opens one case per incident.
2. Notify Race Control — `reportedToRaceControl = true`, race log entry, news item.
3. Collect evidence — Evidence Agent builds the 9-source record from the race data.
4. Assign — the Steward with the matching focus takes the case.
5. Review — the Assistant writes the case report and the findings.
6. Recommend — `recommendPenalty()` reads `OFFENCE_GUIDE`, severity, evidence strength and the driver's repeat record. No dice roll.
7. Hearing — the Hearing Agent holds a hearing when the guideline requires it or the call is heavier than a warning.
8. Decision — Chief Steward signs; the call is applied to the championship.
9. Publish — the Decision Agent writes the FIA document, news and a resolved case record.

The pipeline is idempotent: running it twice for the same race adds nothing.

## 5. Penalty guide

`OFFENCE_GUIDE` maps every offence to an article, a rule, a usual call, a severe
call and a light call. It covers: collision, causing a collision, dangerous
driving, forcing another driver off track, track limits, illegal overtaking,
unsafe release, pit lane, safety car, yellow flag, red flag, false start, team
sporting violation.

Penalties: no further action, warning, reprimand, 5 s, 10 s, drive-through,
stop-and-go, grid penalty, points deduction, disqualification, suspension.

Effects on the championship:

| Call | Effect |
| --- | --- |
| Warning or reprimand | 1 penalty point, team morale −1 |
| 5 s / 10 s | Time added at the next race, 2 penalty points |
| Drive-through / stop-and-go | Converts to a 5-place grid drop for the next round |
| Grid penalty | 3 grid places, 1 penalty point |
| Points deduction | 2 championship points, standings recomputed |
| Disqualification | Result entry set to DSQ (or pending DSQ if no result exists), standings recomputed |
| Suspension | Pending DSQ: the car is not classified at the next round it enters |

Evidence strength below 50% caps the recommendation at a warning and records
the limitation in the document. Three or more prior non-warning penalties this
season move a warning or 5 s call up to 10 s; a third yellow-flag offence can
lead to a suspension.

## 6. Player career

Roles: FIA President, FIA Steward, Chief Steward, Race Director, FIA Technical
Delegate. In the Steward, Chief Steward and Race Director roles the player makes
the call on each prepared investigation (Incidents tab). In the other roles the
department decides on its own.

Ranks follow the number of decisions (`rankFor`). A review is recorded every 5
decisions with a score and a note. Reputation moves with each call.

## 7. Interface

The Stewards screen has seven tabs that open on tap, so the phone stays clean:
My calls (the existing referee view), Incidents (queue plus case detail and
player decision buttons), Evidence (the evidence room with available and missing
sources), Hearings, Decisions (collapsible FIA documents), Agents (roster with
activity history and review score), Career (role, rank, reviews, role switch).

## 8. Integration and limits

- Live race integration: `finalizeRace` in `race.ts` calls the department after a result is stored. The referee calls made during the race are documented by the Decision Agent.
- The race simulation produces collision, off-track and track-limit incidents. The other offence types exist in the guide and in the data model, ready for richer race events.
- The department does not create new infringements from nothing: it investigates incidents that the race simulation recorded.
- Online play: none. The state is serialisable JSON, and that is all.
