# Dependencies

Owner: AI Technical Director. Agents read this before changing a shared system.

## Module map

```
src/engine/types.ts      data model only (no imports from game logic)
src/engine/rng.ts        seeded RNG, formatting helpers
src/engine/data.ts       teams, drivers, circuits, departments, regulations
src/engine/world.ts      world creation, governance, cases, season rollover, AI world
src/engine/race.ts       race tick, flags, penalties, classification
src/engine/qualifying.ts qualifying stages, grid construction, FIA quali decisions
src/engine/scenarios.ts  scripted worlds, custom championship
src/engine/save.ts       slots, export/import, migration

src/ui/app.ts            screens and navigation, imports engine only
src/ui/raceview.ts       live race canvas and controls
src/ui/qualifyingview.ts animated qualifying session and controls
src/ui/audio.ts          Web Audio synthesis and mute preference
src/ui/style.css         layout, visual tokens, motion
```

Rules:

- `engine` must not import `ui`.
- `ui` must not duplicate simulation formulas. It formats engine state.
- `race.ts` may import `world.ts` for lookups and records. `qualifying.ts` may import both. `world.ts` must not import `race.ts` or `qualifying.ts`.
- Any new saved field needs a default in `createWorld` and a migration line in `save.ts`.

## Cross-agent dependency notes

### Qualifying (QL-001…004)

- Depends on: `types.ts` (QualiState), `world.ts` (grid penalties, regulations, drivers), `race.ts` (`applyGridPenalties`).
- Produces: `world.quali`, `QualiResult[]` grid, cleared `world.gridPenalties`.
- Consumers: `app.ts` (screen flow), `race.ts` (`startRace({ grid })`), `save.ts` (session persistence), QA.
- Constraint: the session clock must not advance under a red flag. Cars must not set laps when eliminated.
- Constraint: `startRace` without a grid must keep working for tests and instant simulation.

### Race model (RC-101)

- Safety-car bunching changes `RaceState.cars[].distance`. Lap counting stays in the lap-completion loop.
- Wet spins subtract distance only at lap completion, so lap counts stay valid.
- Consumers: timing tower, canvas positions, final classification. QA must check no negative gaps and no duplicate positions.

### Finance (FIN-101)

- `World.financeLog` is append-only from gameplay events. Amounts are $M, positive income, negative expense.
- Agents must log through `logFinance` and never edit old entries.
- Consumers: finance screen, QA no-negative-funds checks, save migration.

### Audio (AUD-101)

- UI calls only. Audio must never block gameplay, must start after a user gesture, and must respect the stored mute flag.
- No external files. No network requests.

### Saves (SAVE-101/102)

- Any new `World` field needs: default at creation, migration fallback, and a round-trip test.
- Import must reject data that is not an FIA save.

## Ownership boundaries

| System | Owner | Reviewers |
| --- | --- | --- |
| Race tick and qualifying | Simulation Programmer | Race Simulation Specialist, Technical Director |
| App flow | Lead Gameplay Programmer | UI/UX Designer, QA |
| Screens and canvas | UI Programmer | 2D Art Director, UI/UX Designer |
| AI teams and drivers | AI Programmer | Team/Driver AI Specialists |
| Save format | Database Engineer | Bug Hunter, Technical Director |
| Deployment manifest | Platform Engineer | Technical Director |
