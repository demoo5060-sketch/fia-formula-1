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
| `race.ts` | Race tick, flags, timing, penalties, classification | Deterministic RNG from World |
| `qualifying.ts` | Stage plan, lap attempts, eliminations, grid | Accepts a grid into `startRace` |
| `save.ts` | Slots, import/export, migration | New fields need defaults |
| `ui/app.ts` | Screen navigation and management screens | Engine state only |
| `ui/raceview.ts` | Live race canvas and controls | Formats engine data |
| `ui/qualifyingview.ts` | Live qualifying session and FIA actions | Formats engine data |
| `ui/audio.ts` | Synthesized sound | Never blocks gameplay |

## Saved state additions

`World.quali` holds the live or finished qualifying session so a reload resumes it. `World.financeLog` holds the money ledger. `save.ts` fills both for older saves.
