# QA Plan

Owner: QA Director. QA is independent of the programmers.

## Release gates

A build ships only when all of these pass:

1. `npm run build` succeeds (includes TypeScript check).
2. `npm test` is green.
3. A full race weekend works in a browser: qualifying → grid → race → result.
4. No console errors during that flow.
5. 390×844 layout has no horizontal overflow on menu, qualifying, race and results.
6. Save, reload and import keep the world intact.
7. The deployed URL serves the same build.

## Coverage map

| Area | Automated | Manual |
| --- | --- | --- |
| Race tick and classification | Yes | Yes |
| Flags, SC bunching, penalties | Yes | Yes |
| Qualifying stages and grid | Yes | Yes |
| Season rollover and AI | Yes | Light |
| Governance and cases | Yes | Light |
| Saves and import | Yes (mocked storage) | Yes (browser) |
| Mobile layout | No | Yes at 390×844 |
| Audio | No | Toggle only |
| Real iPhone | No | Needs owner |

## Severity

- **High:** broken build, lost save, impossible result, unusable screen.
- **Medium:** wrong number, overlap, dead button.
- **Low:** copy, spacing, minor polish.
