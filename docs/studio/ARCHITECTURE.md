# Architecture

Owner: AI Technical Director.

## Stack

- TypeScript, Vite, HTML5 Canvas. No runtime dependencies.
- `src/engine/` is pure logic with no DOM access.
- `src/ui/` renders screens and sends player actions to the engine.
- Saves are JSON in `localStorage` plus file export/import.

## Data flow

```
createWorld / createScenario
        │
        ▼
World ──► prepareWeekend ──► startQualifying ──► QualiState
  │                                │                  │
  │                                │ player actions   │ stepQualifying
  │                                ▼                  ▼
  │                             grid (QualiResult[])
  │                                │
  ▼                                ▼
startRace({ grid }) ──► RaceState ──► stepRace ──► finalizeRace
                                             │
                                             ▼
                                     results, points, money
```

## Modules

| Module | Responsibility | Key rule |
| --- | --- | --- |
| `types.ts` | Data model for World, qualifying, race, cases | No game logic |
| `world.ts` | Creation, governance, departments, AI world, season rollover | Must not import race or qualifying |
| `race.ts` | Race tick, lateral movement, contacts, track limits, flags, timing, penalties, classification | Deterministic RNG from World; position-based incidents |
| `track.ts` | Track centre line, corners, DRS, pit lane, kerb/run-off/gravel/barrier bands, per-wheel track-limit check | Length and widths are labelled model values |
| `camera.ts` | Seven camera modes, battle finder, auto-switch, smoothing, zoom and setting limits | Pure; no DOM. Live cars or replay cars |
| `replay.ts` | Recorded replay frames, interpolation, markers, window, size | Never re-simulates; pure reads |
| `qualifying.ts` | Stage plan, lap attempts, eliminations, grid | Accepts a grid into `startRace` |
| `save.ts` | Slots, import/export, migration | New fields need defaults |
| `ui/app.ts` | Screen navigation and management screens | Engine state only |
| `ui/raceview.ts` | Live race canvas, camera panel, replay bar, timing, Race Intelligence panel | Formats engine data |
| `ui/carrender.ts` | Top-down F1 car drawing | Same shape at every size; never a circle body |
| `ui/trackrender.ts` | Track drawing: road, kerb, run-off, gravel, barrier, DRS, sectors, pit lane | Visual lateral scale widened for phone; distances along the lap accurate |
| `ui/qualifyingview.ts` | Live qualifying session and FIA actions | Formats engine data |
| `ui/audio.ts` | Synthesized sound | Never blocks gameplay |

## Saved state additions

`World.quali` holds the live or finished qualifying session so a reload resumes it. `World.financeLog` holds the money ledger. `World.camera` holds the camera preferences (mode, zoom, smoothing, follow distance, pan speed, toggles, target, sector). `RaceState.replay` holds the recorded replay frames (flat integer arrays). `RaceCar.lat`, `yaw`, `offTrack`, `wheelsOutside`, `trackLimitStrikes`, `offSinceT`, `offAheadId`, `offLat` and `contactCooldown` hold the track state. `save.ts` fills all of them for older saves.

## Replay and camera data flow

```
stepRace ──► recordReplayFrame (every 2 s, flat ints) ──► RaceState.replay
                                          │
                   replayStatesAt(t) ◄────┘  (interpolated, pure)
                          │
     resolveCamera(prefs, race, cars) ──► CameraView (focus, zoom, targets)
                          │
        raceview.ts draw() smooths focus/zoom, draws track, cars, markers
```

Replay playback only reads recorded frames. It never calls `stepRace` or the RNG.
