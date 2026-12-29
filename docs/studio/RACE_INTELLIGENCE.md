# FIA Formula 1 Live Race Intelligence — architecture

Status: built in stages on top of the Stewarding Department milestone.
This is a 2D top-down web game. There is no 3D race view, no console build and
no online play. The race view is a broadcast-style 2D map with camera controls.

## 1. Modules

| File | Job |
| --- | --- |
| `src/engine/raceintel.ts` | Pure intelligence: track and corner facts, telemetry model, tyre model, pit status, weather, flags, agent feed, learning explanations. Reads `World` and `RaceState` only. |
| `src/engine/race.ts` | Records real pit stops (`RaceState.pitStops`), tyre age (`RaceCar.tyreAge`) and the full weather state. |
| `src/ui/raceview.ts` | Race screen and the new Race Intelligence panel with tap-to-open tabs, zoom and follow. |
| `src/engine/save.ts` | Adds the new race fields to older saves. |

## 2. Agents

Ten agents, each with an identity, a rank, a job and a real step in the feed.
They share one live race context; the Broadcast agent reads the notes of the
other agents, so the agents pass information between them.

| Agent | Role | Rank | Real job |
| --- | --- | --- | --- |
| Iris Vale | Race Analyst AI | Lead Analyst | Order, gaps, battles, fastest lap |
| Mateo Ríos | Track Analyst AI | Circuit Specialist | Circuit facts, corners, DRS, overtaking |
| Priya Nair | Vehicle Engineer AI | Race Engineer | Damage and penalties |
| Jonas Weber | Tyre Engineer AI | Tyre Specialist | Compound, age, wear, grip, remaining life |
| Amara Diallo | Pit Strategy AI | Strategy Lead | Why the stop happens, undercut, next window |
| Finn O'Connell | Pit Crew Coordinator AI | Crew Chief | Stop phase, stationary time, crew roles |
| Lena Hoff | Weather Analyst AI | Meteorologist | Air and track temperature, rain, wind, grip |
| Ravi Menon | Race Control AI | Race Director Support | Every flag, Safety Car and restart |
| Chloé Martin | Telemetry Analyst AI | Data Engineer | Speed, gear, RPM, throttle, brake |
| Sam Okoro | Broadcast Commentary AI | Commentator | Clear summary that links the other notes |

`buildIntelFeed(world, race)` returns one note per fact. A note is only created
when the fact exists in the race state. The feed is deterministic: the same race
state gives the same notes.

## 3. Data sources and models

| Field | Source |
| --- | --- |
| Circuit name, country, corners, DRS zones, lap time | `Circuit` (real game data) |
| Circuit length, straights, elevation, surface | `trackInfo` model from the circuit values (labelled an estimate) |
| Speed | Real lap time and circuit length |
| Gear, RPM, throttle, brake, DRS state | `carTelemetry` model (labelled an estimate) |
| Tyre compound, wear, age | Real race values |
| Tyre temperature, grip, remaining laps | `tyreInfo` model (labelled an estimate) |
| Pit entry, stationary time, pit-lane time, tyre change, reason | Real `RaceState.pitStops` records |
| Weather condition, wetness, air and track temperature, humidity, wind | Real `RaceState.weather` values |
| Flags, Safety Car, incidents | Real `RaceState` values |
| Fuel | Not simulated. The game never shows a fuel number. |

RPM, gear, throttle and brake are not physics values in this simulation. They
come from a simple model that follows the car's real speed. The UI says this in
plain words next to the values.

## 4. Interface

The Race Intelligence panel sits under the 2D map. Seven tabs open on tap:

1. Live feed — agent notes, with an Advanced line for each note.
2. Track — circuit facts, sectors, corner list, selected corner explanation, zoom and follow.
3. Car — car selector, live telemetry, gaps, sectors, tyre, advanced report.
4. Tyres — every car sorted by wear, with grip and remaining life.
5. Pit — cars in the pit lane, crew roles, recent stops with real timings, strategy.
6. Control — active flag, affected cars, Safety Car, restart, full flag guide.
7. Weather — condition, temperatures, wind, grip, wet sections, effect on strategy.

Camera: `−`, `+` and `FOLLOW` on the map. FOLLOW keeps the selected car in the
centre. Tap a row in the timing tower to open that car. Tap a corner number to
read the corner. Any text with a disclosure opens on tap.

## 5. Limits of this build

- 2D only. A 3D live race view is not possible in this build and is not claimed.
- No sprint races. They were removed earlier and are not rebuilt here, so no sprint data is shown.
- No practice sessions. They are not built.
- Web only. The game runs in phone and desktop browsers. No console or PC native build.
- Telemetry is partly modelled and labelled. Fuel is not simulated.
- The pit crew view is an animated list of the eight crew roles, not a 3D garage.
- Black and black-and-white flags are explained but not applied by the simulation.
