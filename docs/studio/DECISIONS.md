# Decisions

Owner: AI Game Director with the AI Technical Director.

| ID | Decision | Reason | Consequence |
| --- | --- | --- | --- |
| D-001 | Fictional teams and drivers; real circuit names only in the real-inspired preset | Avoid licensed content | No official logos or liveries |
| D-002 | Qualifying is a playable session controlled by the FIA President, not a driving game | The fantasy is governance, not steering | Player affects the grid through decisions, not lap driving |
| D-003 | Qualifying uses three stages with timed attempts and instant fallback | Broadcast drama with a short phone session | Full session about 30 s real time at 1× |
| D-004 | Red flag stops the qualifying clock | Safety decisions must have a cost | Player can freeze a session, but cannot skip time by doing it |
| D-005 | Grid penalties from investigations and qualifying combine once, when the grid is built | One source of truth | `World.gridPenalties` is cleared after use |
| D-006 | Audio is synthesized with Web Audio, no files | No assets, no network, works offline | Simplified sound palette |
| D-007 | Save verification uses a mocked `localStorage` plus a real browser run | Both logic and UI paths must be tested | Saves proven across a reload |
| D-008 | Public build is a static SPA behind a Worker | Simple, cheap, fast on phones | No server database; saves stay on the device |
