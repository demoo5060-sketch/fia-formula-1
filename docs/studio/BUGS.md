# Bugs

Owner: Bug Hunter. Statuses: `Open`, `Fixed`, `Won't fix`.

| ID | Severity | Description | Status | Proof |
| --- | --- | --- | --- | --- |
| BUG-014 | High | Qualifying kept `pendingPenalties` after the grid was built, so a finished session still showed penalties that were already applied. | Fixed | `tests/qualifying.test.ts` asserts penalties are empty after the grid is set |
| BUG-015 | Medium | Results page was wider than 390 px on a phone because the winner badge row did not wrap. | Fixed | Rechecked at 390×844: scroll width equals client width |
| BUG-016 | Medium | The instant race path had its own copy of the headless race loop, which could drift from the engine loop. | Fixed | App now calls `simulateActiveRaceHeadless` |
| BUG-017 | Low | The dev preview hostname changed and the old allowed host returned 403. | Fixed | Restarted Vite with `VITE_ALLOWED_HOSTS` set to the current host |
| BUG-019 | High | Departments and Cases screens had their column widths in inline styles, so the phone media query could not collapse them. At 390 px the main column was 4 px wide and Cases scrolled sideways. | Fixed | Moved both to `.dept-layout` and `.cases-layout` classes; at 390 px each column is 358 px and scroll width is 382 px |
| BUG-020 | High | The season review fell back to `archive[0]`, so a second season showed the first season's champion and standings. | Fixed | Review uses only an archive of the current year, else the live standings; checked in the browser at 2027 and 2028 |
| BUG-021 | High | A steward points deduction changed only `Driver.points`, which is recomputed from race results. Standings did not move. | Fixed | `World.pointDeductions` is subtracted in `computeStandings`; leader went 26 → 24 with a −2 badge |
| BUG-022 | Medium | Points deduction and disqualification were always scored wrong, even for a severe incident. | Fixed | Rulebook has `harsh` calls that are fair only when severity is high; 2 new tests |
| BUG-023 | High | No short-format session existed, but random short-race points were awarded, rounds were shortened and qualifying stages were renamed "Shootout". | Fixed | Short-format rules removed: points, flags, labels, regulation and old-save fields |
| BUG-024 | High | Automatic steward calls in quick-sim and scenarios changed the player's fairness record, pressure and reputation. | Fixed | `autoResolveSteward` applies the usual call to the race only; it records no decision and no score |
| BUG-025 | Low | Studio docs and the role-card generator still named the deleted short-format rules. | Fixed | Generator corrected and role cards regenerated |
| BUG-026 | Low | On a phone, long rule badges and two range inputs pushed their row 4 px wider than the panel, so text clipped. | Fixed | Badges wrap and range inputs use no side margin; no screen is wider than 382 px |

| BUG-027 | High | The season badge ignored the prize pot, so income minus costs never matched the surplus shown. | Fixed | `balance()` includes prize money; one rule for badge, debt check and season close |
| BUG-028 | High | Fines were counted in each later round bill, and the $1.8M sanctioning fee was in no income line. | Fixed | Round billing uses recurring income only; fee is a one-off income line |
| BUG-029 | High | A lower Team Budget Cap showed on the finance screen but agreements stayed at the old level and audits found no breach. | Fixed | The regulation rewrites agreement cap levels at once; audit test sees the breaches |
| BUG-030 | High | A DSQ decided before the round had a result changed nothing. | Fixed | `World.pendingDsq`; the DSQ lands in the next result that contains the car |
| BUG-031 | Medium | Audits left could show "3 of 2" after the Development line changed mid-season. | Fixed | Development change clamps `auditsLeft`; UI shows the clamped value |
| BUG-032 | Medium | 9 of 20 driver contracts began over the FIA limit of $12M, and released staff contracts stayed in the save. | Fixed | Default limits 4 seasons / $18M (old saves migrate); only active contracts are kept |

## Open

None known at the time of writing. STW-112 and STW-113 are planned features, not bugs.
