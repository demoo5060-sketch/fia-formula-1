# Status Reports

Owner: AI Project Manager.

## Milestone 2 — public build, 26 Dec 2026

**State:** Build green. 23 tests pass. Public preview deployed.

### Finished

- Playable qualifying: three stages (Q1/Q2/Q3), live clock, animated classification, send out, deleted laps, grid penalties, track-limit sweeps, red flag and resume, instant simulation, and the grid passes into Race Control.
- Race model: safety car and VSC now bunch the field; wet spins on slick tyres.
- Audio: synthesized UI and race sounds, on by default, mute control in the topbar, Race Control and qualifying.
- Saves: manual slot round trip and file import tested in the browser, including a malformed file.
- Studio: 35 role cards, task board, dependency notes, test report, bug log and decision log.
- Fixed results overflow at 390×844.

### Partial

- Finance ledger exists and records income and costs, but there is no contracts/finance screen (FIN-102).
- Wet-weather spins have no dedicated test.
- Contract negotiation is not interactive: teams and drivers re-sign themselves while the FIA sets and enforces the limits.
- Practice sessions, injuries and local yellows remain backlog.

### Not done

- Native app shell. The game runs in the phone browser and can be added to the home screen manually.

### Needs from the owner

- Open the public URL on the iPhone and confirm the layout and sound behave as expected on real hardware.
- Open the Finance department from Headquarters and check the accounts, budget plan and contracts.

## Milestone 5 — money and contracts, 28 Dec 2026

**State:** Build green. 59 tests pass. Finance and contracts are live.

### Finished

- Finance department screen: income (entry fees, broadcast share, sponsorship, fines), costs (salaries, travel, development), season balance and FIA funds.
- Season budget plan with limits and real effects: a short staff line costs morale and reputation, a short travel line costs reputation, the development line buys cost cap audits.
- Commercial agreements per team: entry fee, prize share and cost cap level. Prize money leaves the FIA at season end.
- Cost cap audit: a breach opens a real technical case. The panel can fine the team, deduct championship points or disqualify its cars from the round.
- Driver and staff contracts with length, value, performance target and exit clause. Renew or release staff contracts. A compliance audit opens procedural cases for contracts over the FIA limits.
- Finance and contracts explained in the in-game rulebook.

### Partial

- The AI teams still handle their own driver market inside the season rollover (ENG-202).

### Needs from the owner

- Play a season with the new budget plan and confirm the money feels right.
