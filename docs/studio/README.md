# AI Development Studio — FIA: Formula 1

This repository is run as a coordinated AI development studio. Each agent has a fixed professional role, owns a small set of files and reports to a director. The game stays playable at every step.

## Leadership chain

1. **AI Executive Producer** — priorities, milestones, release approval.
2. **AI Game Director** — the FIA governance fantasy, gameplay and design decisions.
3. **AI Technical Director** — architecture, code quality, engineering decisions.
4. **AI Project Manager** — task board, assignments, blockers, honest status.

The full org has **35 roles** in [roles/](roles/). Every card states the job, the files the agent owns, who it reports to and what it may not touch.

## How work moves

1. The Executive Producer sets the milestone. The Project Manager splits it into tasks on [TASK_BOARD.md](TASK_BOARD.md).
2. The responsible director assigns a task to the owning agent.
3. The agent changes only its own files (or files named in the task), documents the change, and tests it.
4. Dependent agents are notified through [DEPENDENCIES.md](DEPENDENCIES.md).
5. QA tests the completed system independently. Bugs go to [BUGS.md](BUGS.md).
6. The Project Manager closes the task only when the build and tests are green.
7. The Technical Director settles technical conflicts. The Game Director settles design conflicts. The Executive Producer approves release.

## Shared workspace

| File | Owner | Purpose |
| --- | --- | --- |
| [TASK_BOARD.md](TASK_BOARD.md) | Project Manager | Live tasks, owners, status, blockers |
| [DEPENDENCIES.md](DEPENDENCIES.md) | Technical Director | System map and cross-agent dependencies |
| [DECISIONS.md](DECISIONS.md) | Game Director | Design and architecture decisions |
| [STATUS_REPORTS.md](STATUS_REPORTS.md) | Project Manager | Milestone reports, including unfinished work |
| [TEST_REPORT.md](TEST_REPORT.md) | QA Director | What was tested, how, and the result |
| [BUGS.md](BUGS.md) | Bug Hunter | Known defects and reproduction steps |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Technical Director | Module boundaries and data flow |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Platform Engineer | Build, hosting and public URL |
| [GAME_VISION.md](GAME_VISION.md) | Game Director | Non-negotiable product pillars |
| [QA_PLAN.md](QA_PLAN.md) | QA Director | Test strategy and release gates |

## Artifact rules

- The simulation engine (`src/engine/`) never imports from the UI (`src/ui/`).
- The UI may read engine state but must not re-implement simulation rules.
- Saves are versioned and migrated by the Database Engineer.
- Public builds are produced only by the Platform Engineer from a green build.
- No paid assets or services. Audio is synthesized with Web Audio.

## Current milestone

**Milestone 2 — Broadcast race weekend.** Playable qualifying, a stronger race model, finance and contracts, interface audio, and hardened saves. See the task board for the live state.
