/** FIA Stewarding Department: investigation, evidence, hearing, decision.
 *
 *  The department works from the race simulation data. It reads `race.incidents`
 *  and the referee calls in `world.steward.decisions`. It never rolls a dice to
 *  pick a penalty: every call follows `OFFENCE_GUIDE` and the evidence record.
 */
import type {
  CareerRole,
  DeptHearing,
  DeptIncident,
  DeptOffence,
  DeptPenalty,
  DecisionDocument,
  EvidenceItem,
  RaceIncident,
  RaceResult,
  RaceState,
  StewardAgent,
  World,
} from './types';
import { addNews, addRaceTimePenalty, awardPenaltyPoints, getDriver, getTeam, markResultDsq, recalculatePoints } from './world';
import { REPLAY_STRIDE } from './replay';
import {
  EVIDENCE_LABEL,
  OFFENCE_GUIDE,
  OFFENCE_LABEL,
  PENALTY_TEXT,
  agentById,
  agentForOffence,
  logAgent,
  newDocumentNumber,
  newIncidentId,
  rankFor,
  recordAgentCase,
  roleDecides,
} from './steward-dept';
import { clamp, round2, uid } from './rng';

/* ------------------------------------------------------------------ */
/* Incident types the race simulation can feed                         */
/* ------------------------------------------------------------------ */

/**
 * Race incident types that open a department investigation after the race.
 * A plain off-track moment, a barrier hit, a mechanical failure and a weather
 * spin do not open a case; Race Control handles those during the race.
 */
const RACE_TYPE_MAP: Partial<Record<RaceIncident['type'], DeptOffence>> = {
  collision: 'causing-collision',
  'track-limits': 'track-limits',
  'yellow-flag': 'yellow-flag',
  'unsafe-release': 'unsafe-release',
};

function severityOf(ri: RaceIncident, _offence: DeptOffence): DeptIncident['severity'] {
  return ri.severity;
}

/* ------------------------------------------------------------------ */
/* Evidence                                                            */
/* ------------------------------------------------------------------ */

/**
 * Build the evidence record from the race data that exists.
 * A source that has no record is marked unavailable with the reason.
 */
/** A time penalty needs at least this many independent records that exist in the game. */
export const MIN_EVIDENCE_SOURCES = 3;

function lapTimeText(ms: number | null): string {
  return ms ? `${(ms / 1000).toFixed(3)} s` : 'none';
}

/** Write the decision line with the penalty label only once. */
function decisionLine(label: string, detail: string): string {
  const text = detail.trim();
  if (text.toLowerCase().includes(label.toLowerCase())) return text;
  return `${label}. ${text}`;
}

/**
 * Build the evidence record from the race data that exists.
 * A source is available only when a real race field backs it. The game stores
 * no camera video, no radio audio and no throttle or brake trace, so those
 * sources are always listed as missing limitations.
 */
export function buildEvidence(world: World, race: RaceState, driverId: string, lap: number, _severity: DeptIncident['severity'], incidentId?: string | null): EvidenceItem[] {
  const car = race.cars.find((c) => c.driverId === driverId) ?? null;
  const driver = world.drivers.find((d) => d.id === driverId);
  const code = driver?.code ?? 'this car';
  // Never show a lap number above the race distance.
  const lapNo = clamp(Math.round(lap), 1, race.totalLaps);
  const lapMs = car?.bestLapMs ?? car?.lastLapMs ?? null;
  const lengthKm = (race.circuit.baseLap * 212) / 3600;
  const avgKph = car && lapMs ? Math.round((lengthKm / (lapMs / 1000)) * 3600) : null;
  const logCount = race.log?.length ?? 0;
  // The real incident record for this case: the linked one, or the first one on this lap for the driver.
  const ri: RaceIncident | null =
    (incidentId ? race.incidents.find((i) => i.id === incidentId) : null) ??
    race.incidents.find((i) => i.lap === lapNo && i.cars.includes(driverId)) ??
    null;
  const incidentLinked = !!ri;
  // The recorded replay sample nearest to the incident time (the replay stores real positions).
  let replayNote = '';
  if (ri && car && race.replay?.length) {
    const idx = race.cars.findIndex((c) => c.driverId === driverId);
    let best: { t: number; distance: number; lat: number } | null = null;
    let bestDt = Number.POSITIVE_INFINITY;
    for (const frame of race.replay) {
      const dt = Math.abs(frame.t - ri.t);
      if (dt >= bestDt) continue;
      const o = idx * REPLAY_STRIDE;
      if (idx < 0 || frame.c.length < o + REPLAY_STRIDE) continue;
      bestDt = dt;
      best = { t: frame.t, distance: frame.c[o] / 10000, lat: frame.c[o + 1] / 10 };
    }
    if (best) {
      const f = ((best.distance % 1) + 1) % 1;
      replayNote = ` The recorded replay sample at ${best.t.toFixed(1)} s places ${code} at lap fraction ${f.toFixed(3)} and lateral offset ${best.lat.toFixed(1)} m from the centre line.`;
    }
  }
  const incidentText = ri
    ? ` Incident ${ri.id} on lap ${ri.lap}: ${ri.description} Recorded lap fraction ${ri.frac.toFixed(3)}, lateral offset ${ri.lat.toFixed(1)} m, severity ${ri.severity}.${replayNote}`
    : '';
  const items: EvidenceItem[] = [];

  items.push({
    source: 'onboard',
    label: EVIDENCE_LABEL.onboard,
    available: false,
    detail: `The game does not record onboard video, so there is no onboard footage for ${code} on lap ${lapNo}.`,
  });
  items.push({
    source: 'external',
    label: EVIDENCE_LABEL.external,
    available: false,
    detail: 'The game does not record circuit camera video, so there is no external footage.',
  });
  items.push({
    source: 'driver-radio',
    label: EVIDENCE_LABEL['driver-radio'],
    available: false,
    detail: `The game does not record driver radio, so there is no radio audio for ${code} on lap ${lapNo}.`,
  });
  items.push({
    source: 'team-radio',
    label: EVIDENCE_LABEL['team-radio'],
    available: false,
    detail: 'The game does not record team radio, so there is no radio audio for this lap.',
  });
  items.push({
    source: 'telemetry',
    label: EVIDENCE_LABEL.telemetry,
    available: false,
    detail: 'The game stores no throttle, brake or steering trace. Telemetry in this game is a model estimate, so it is not evidence.',
  });
  items.push({
    source: 'speed',
    label: EVIDENCE_LABEL.speed,
    available: !!car && !!lapMs,
    detail: car && lapMs && avgKph !== null
      ? `The recorded best lap for ${code} (${lapTimeText(lapMs)}) gives an average speed of about ${avgKph} km/h. No corner speed or braking data is stored.`
      : `The race has no completed lap time for ${code}, so there is no speed record.`,
  });
  items.push({
    source: 'positioning',
    label: EVIDENCE_LABEL.positioning,
    available: !!car,
    detail: car
      ? `Race data places ${code} on lap ${Math.min(car.lap, race.totalLaps)} of ${race.totalLaps} in position ${car.position}, with ${car.stops} pit stop(s).${incidentText}`
      : 'The race has no car record for this driver.',
  });
  items.push({
    source: 'timing',
    label: EVIDENCE_LABEL.timing,
    available: !!car,
    detail: car
      ? `Official timing for ${code}: ${Math.max(0, Math.min(race.totalLaps, car.lap - 1))} of ${race.totalLaps} laps completed, last lap ${lapTimeText(car.lastLapMs)}, best lap ${lapTimeText(car.bestLapMs)}, ${car.stops} pit stop(s).`
      : 'The race has no timing record for this driver.',
  });
  items.push({
    source: 'race-control',
    label: EVIDENCE_LABEL['race-control'],
    available: logCount > 0,
    detail: logCount > 0
      ? `The Race Control log holds ${logCount} entries for this session. At the time of the record the flag was ${race.flag}${race.flagCause ? ` (${race.flagCause})` : ''}. ${incidentLinked ? `An incident on lap ${lapNo} lists ${code}.` : `No incident record links ${code} to lap ${lapNo}.`}`
      : 'The Race Control log is empty for this session.',
  });
  return items;
}

export function evidenceStrength(evidence: EvidenceItem[]): number {
  if (!evidence.length) return 0;
  return evidence.filter((e) => e.available).length / evidence.length;
}

/** Number of records that really exist in the game for this case. */
export function evidenceCount(evidence: EvidenceItem[]): number {
  return evidence.filter((e) => e.available).length;
}

/* ------------------------------------------------------------------ */
/* Recommendation                                                      */
/* ------------------------------------------------------------------ */

/** Prior department penalties for this driver this season. */
function priorPenalties(world: World, driverId: string): DeptPenalty[] {
  return world.stewardDept.incidents
    .filter((i) => i.year === world.year && i.driverId === driverId && i.status === 'decided' && i.penalty && i.penalty !== 'nfa' && i.penalty !== 'warning' && i.penalty !== 'reprimand')
    .map((i) => i.penalty as DeptPenalty);
}

/** Deterministic call from the guide, severity, evidence and repeat record. */
export function recommendPenalty(world: World, offence: DeptOffence, severity: DeptIncident['severity'], evidence: EvidenceItem[], driverId: string): DeptPenalty {
  const guide = OFFENCE_GUIDE[offence];
  if (evidenceCount(evidence) < MIN_EVIDENCE_SOURCES) return 'warning';
  let call: DeptPenalty = severity === 'high' ? guide.severe : severity === 'low' ? guide.light : guide.usual;
  const prior = priorPenalties(world, driverId).length;
  if (prior >= 2 && (call === 'warning' || call === 'reprimand' || call === '5s')) call = '10s';
  if (prior >= 3 && offence === 'yellow-flag') call = 'suspension';
  return call;
}

/* ------------------------------------------------------------------ */
/* Hearing                                                             */
/* ------------------------------------------------------------------ */

function prepareHearing(world: World, incident: DeptIncident, penalty: DeptPenalty): DeptHearing | null {
  const guide = OFFENCE_GUIDE[incident.offence];
  const heavy = !['nfa', 'warning', 'reprimand'].includes(penalty);
  if (!guide.hearing && !heavy) return null;
  const driver = getDriver(world, incident.driverId);
  const team = getTeam(world, driver.teamId);
  const other = incident.otherIds[0] ? world.drivers.find((d) => d.id === incident.otherIds[0]) : null;
  return {
    summoned: true,
    attendees: [driver.name, team.principal, other ? `${other.name} (witness)` : 'No second driver', 'Chief Steward', 'Hearing Agent'],
    driverStatement: other
      ? `${driver.name} states that the car of ${other.name} left space that closed before the turn-in point.`
      : `${driver.name} states that the car was under control and the incident was a racing matter.`,
    teamStatement: `${team.name} states that the data shows no avoidable loss of control and asks for a proportional call.`,
    questions: [
      `Steward: Did you see the other car before the point of contact?`,
      `Steward: Did your team give you a warning on the radio before lap ${incident.lap}?`,
    ],
    heldAt: Date.now(),
  };
}

/* ------------------------------------------------------------------ */
/* Penalty effect on the championship                                  */
/* ------------------------------------------------------------------ */

/** Penalty points (model) go through the world helper so the limit sanction always applies. */
function givePoints(world: World, driverId: string, points: number): string {
  const driver = getDriver(world, driverId);
  const res = awardPenaltyPoints(world, driver, points);
  if (res.sanction) return ` Penalty point limit reached: back of grid at the next race.`;
  return '';
}

function applyPenalty(world: World, incident: DeptIncident, penalty: DeptPenalty, result: RaceResult | null): string {
  const driver = getDriver(world, incident.driverId);
  const team = getTeam(world, driver.teamId);
  const label = PENALTY_TEXT[penalty];
  if (penalty === 'nfa') return 'No further action. The incident is closed.';
  if (penalty === 'warning' || penalty === 'reprimand') {
    // A warning or reprimand carries no penalty points (model).
    team.morale = clamp(team.morale - 1, 0, 100);
    return `${driver.name} receives a ${label.toLowerCase()}. A warning carries no penalty points.`;
  }
  if (penalty === '5s' || penalty === '10s') {
    const secs = penalty === '5s' ? 5 : 10;
    // The time goes onto this round's classification when the car has a race time.
    // If there is no classification time, it carries to the next race.
    const applied = addRaceTimePenalty(world, driver.id, secs, result);
    const pts = givePoints(world, driver.id, 2);
    driver.morale = clamp(driver.morale - 5, 0, 100);
    team.morale = clamp(team.morale - 3, 0, 100);
    return `${secs} seconds added for ${driver.name}: ${applied.text} Two penalty points.${pts}`;
  }
  if (penalty === 'drive-through' || penalty === 'stop-go') {
    // The race is over, so the car cannot serve the penalty on track. Our model: a drive-through
    // becomes a 20-second time penalty and a stop-go becomes a 30-second time penalty, added to
    // this round's classification (or to the next race when there is no classification time).
    const secs = penalty === 'drive-through' ? 20 : 30;
    const applied = addRaceTimePenalty(world, driver.id, secs, result);
    const pts = givePoints(world, driver.id, 2);
    driver.morale = clamp(driver.morale - 7, 0, 100);
    team.morale = clamp(team.morale - 5, 0, 100);
    return `The race is over, so the ${label.toLowerCase()} cannot be served on track. It converts to a ${secs}-second time penalty (model): ${applied.text} Two penalty points.${pts}`;
  }
  if (penalty === 'grid-drop') {
    world.gridPenalties[driver.id] = (world.gridPenalties[driver.id] ?? 0) + 3;
    const pts = givePoints(world, driver.id, 1);
    driver.morale = clamp(driver.morale - 6, 0, 100);
    return `Three grid places lost at the next round for ${driver.name}.${pts}`;
  }
  if (penalty === 'points') {
    world.pointDeductions[driver.id] = (world.pointDeductions[driver.id] ?? 0) + 2;
    driver.morale = clamp(driver.morale - 8, 0, 100);
    team.morale = clamp(team.morale - 6, 0, 100);
    recalculatePoints(world);
    return `${driver.name} loses two championship points. The standings have changed.`;
  }
  if (penalty === 'dsq' || penalty === 'suspension') {
    const pts = givePoints(world, driver.id, 3);
    driver.morale = clamp(driver.morale - 12, 0, 100);
    team.morale = clamp(team.morale - 8, 0, 100);
    const entry = result?.classification.find((e) => e.driverId === driver.id) ?? null;
    if (penalty === 'suspension') {
      world.pendingDsq.push({ driverId: driver.id, teamId: driver.teamId, caseId: incident.id, year: incident.year, round: incident.round });
      return `${driver.name} is suspended from the next round. The car will not be classified there.${pts}`;
    }
    if (entry && result) {
      markResultDsq(world, result, driver.id);
      result.penalties.push(`${driver.name} disqualified after stewards' investigation`);
      recalculatePoints(world);
      return `${driver.name} is disqualified from the round. The classification has been amended.${pts}`;
    }
    world.pendingDsq.push({ driverId: driver.id, teamId: driver.teamId, caseId: incident.id, year: incident.year, round: incident.round });
    return `${driver.name} is disqualified. The decision applies at the next round the car enters.${pts}`;
  }
  return `${label} recorded.`;
}

/* ------------------------------------------------------------------ */
/* Decision and document                                               */
/* ------------------------------------------------------------------ */

/** Publish a decision for one investigation. Used by the department and by the role actions. */
export function publishDecision(world: World, incidentId: string, penalty: DeptPenalty, decidedByRole: string | null, result: RaceResult | null): { ok: boolean; message: string } {
  const dept = world.stewardDept;
  const inc = dept.incidents.find((i) => i.id === incidentId);
  if (!inc) return { ok: false, message: 'Investigation not found.' };
  if (inc.status === 'decided') return { ok: false, message: 'This investigation is already decided.' };
  const guide = OFFENCE_GUIDE[inc.offence];
  const hearingAgent = agentById(dept, 'hearing');
  const decisionAgent = agentById(dept, 'decision');
  const chief = agentById(dept, 'chief');
  const incidentAgent = agentForOffence(dept, inc.offence);

  // Hearing is held before a penalty above a warning is published.
  if (!inc.hearing) inc.hearing = prepareHearing(world, inc, penalty);
  if (inc.hearing) {
    dept.stats.hearings += 1;
    logAgent(hearingAgent, world.year, inc.round, `Hearing held for ${getDriver(world, inc.driverId).name} (${OFFENCE_LABEL[inc.offence]}).`);
    recordAgentCase(hearingAgent);
  }

  const decidedBy = decidedByRole ?? `Chief Steward — ${chief?.name ?? 'panel'}`;
  inc.penalty = penalty;
  inc.status = 'decided';
  inc.decidedBy = decidedBy;
  const effect = applyPenalty(world, inc, penalty, result);
  inc.decisionText = effect;
  if (penalty === 'nfa') dept.stats.noAction += 1;
  dept.stats.byPenalty[penalty] = (dept.stats.byPenalty[penalty] ?? 0) + 1;

  const driver = getDriver(world, inc.driverId);
  const team = getTeam(world, driver.teamId);
  const number = newDocumentNumber(inc.year, inc.round, dept.documents.length + 1);
const reviewed = inc.evidence.filter((e) => e.available).map((e) => `${EVIDENCE_LABEL[e.source]}: ${e.detail}`);
  const limits = inc.evidence.filter((e) => !e.available).map((e) => `${EVIDENCE_LABEL[e.source]}: ${e.detail}`);
  const doc: DecisionDocument = {
    id: uid('doc'),
    number,
    year: inc.year,
    round: inc.round,
    grandPrix: inc.grandPrix,
    session: inc.session,
    driver: driver.name,
    team: team.name,
    incident: `${OFFENCE_LABEL[inc.offence]} on lap ${inc.lap}. ${inc.description}`,
    evidenceReviewed: reviewed,
    evidenceLimits: limits,
    regulations: inc.regulations,
    findings: [
      ...inc.findings,
      `The panel applies the guideline for ${OFFENCE_LABEL[inc.offence].toLowerCase()}: ${guide.rule}`,
    ],
    decision: decisionLine(PENALTY_TEXT[penalty], effect),
    penalty: PENALTY_TEXT[penalty],
    decidedBy,
    at: Date.now(),
    incidentId: inc.id,
  };
  inc.documentId = doc.id;
  dept.documents.unshift(doc);
  if (dept.documents.length > 150) dept.documents.length = 150;
  dept.stats.published += 1;

  if (decisionAgent) {
    decisionAgent.signed += 1;
    recordAgentCase(decisionAgent);
    logAgent(decisionAgent, world.year, inc.round, `Published ${number}: ${driver.name}, ${PENALTY_TEXT[penalty]}.`);
  }
  if (chief) {
    recordAgentCase(chief);
    chief.signed += 1;
    logAgent(chief, world.year, inc.round, `Signed ${number} after the ${OFFENCE_LABEL[inc.offence].toLowerCase()} investigation.`);
  }
  recordAgentCase(incidentAgent);

  // Career progression for the player.
  const career = dept.career;
  career.decided += 1;
  career.rank = rankFor(career.role, career.decided);
  career.reputation = clamp(round2(career.reputation + (penalty === 'nfa' ? -0.2 : 0.2)), 0, 100);
  if (career.decided % 5 === 0) {
    const score = Math.round(clamp(60 + career.reputation * 0.3 + (penalty === 'nfa' ? -10 : 8), 0, 100));
    career.reviews.unshift({
      year: world.year,
      round: inc.round,
      score,
      note: `${career.decided} decisions as ${career.role}. Standing: ${career.rank}.`,
      role: career.role,
    });
    if (career.reviews.length > 12) career.reviews.length = 12;
  }
  if (career.role !== 'FIA President') {
    world.reputation = clamp(round2(world.reputation + 0.05), 0, 100);
  }

  addNews(world, `${number}: ${driver.name} — ${PENALTY_TEXT[penalty]}`, effect, penalty === 'nfa' ? 'info' : 'critical');
  world.updated = Date.now();
  // The case record keeps a permanent trace.
  world.cases.unshift({
    id: uid('case'),
    title: `${OFFENCE_LABEL[inc.offence]} — ${inc.grandPrix}`,
    type: inc.offence === 'track-limits' ? 'track-limits' : inc.offence === 'unsafe-release' || inc.offence === 'pit-lane' || inc.offence === 'false-start' ? 'procedural' : 'collision',
    year: inc.year,
    round: inc.round,
    circuit: inc.grandPrix,
    driverIds: [inc.driverId],
    teamIds: [inc.teamId],
    description: inc.description,
    evidence: reviewed,
    reports: inc.findings,
    assignedTo: decidedBy,
    status: 'resolved',
    createdBy: 'race',
    decision: doc.decision,
    outcome: PENALTY_TEXT[penalty],
    appeal: false,
  });
  if (world.cases.length > 200) world.cases.length = 200;
  return { ok: true, message: `${driver.name}: ${decisionLine(PENALTY_TEXT[penalty], effect)}` };
}

/** The player rules on an investigation that is waiting for a call. */
export function decideIncident(world: World, incidentId: string, penalty: DeptPenalty): { ok: boolean; message: string } {
  const dept = world.stewardDept;
  const inc = dept.incidents.find((i) => i.id === incidentId);
  if (!inc) return { ok: false, message: 'Investigation not found.' };
  if (inc.status === 'decided') return { ok: false, message: 'This investigation is already decided.' };
  if (roleDecides(dept.career.role) && inc.status !== 'awaiting-player') {
    return { ok: false, message: 'The department is still preparing this case.' };
  }
  const result = world.results.find((r) => r.year === inc.year && r.round === inc.round) ?? null;
  const res = publishDecision(world, incidentId, penalty, roleDecides(dept.career.role) ? dept.career.role : null, result);
  return res;
}

/* ------------------------------------------------------------------ */
/* Race pipeline                                                       */
/* ------------------------------------------------------------------ */

/** Turn the referee decisions made during the race into official documents. */
function documentRefereeCalls(world: World, race: RaceState): number {
  const dept = world.stewardDept;
  const chief = agentById(dept, 'chief');
  const decisionAgent = agentById(dept, 'decision');
  let count = 0;
  for (const d of world.steward.decisions) {
    if (d.year !== world.year || d.round !== race.round) continue;
    if (dept.documents.some((doc) => doc.incidentId === d.id)) continue;
    if (d.call === 'investigate') continue; // the case stays open for the panel
    const driver = getDriver(world, d.culpritId);
    const team = getTeam(world, driver.teamId);
    const number = newDocumentNumber(world.year, race.round, dept.documents.length + 1);
    const penalty = d.call === 'penalty' ? PENALTY_TEXT_REFEREE[d.penalty ?? 'nfa'] ?? 'Penalty' : 'No further action';
    const refEvidence = buildEvidence(world, race, d.culpritId, d.lap, 'medium');
    const refReviewed = refEvidence.filter((e) => e.available).map((e) => `${EVIDENCE_LABEL[e.source]}: ${e.detail}`);
    const refLimits = refEvidence.filter((e) => !e.available).map((e) => `${EVIDENCE_LABEL[e.source]}: ${e.detail}`);
    const doc: DecisionDocument = {
      id: uid('doc'),
      number,
      year: world.year,
      round: race.round,
      grandPrix: race.circuit.name,
      session: 'Race',
      driver: driver.name,
      team: team.name,
      incident: `${d.offence.replace('-', ' ')} on lap ${d.lap}. ${d.result}`,
      evidenceReviewed: refReviewed,
      evidenceLimits: refLimits,
      // Our own rule label. The game does not quote or invent FIA article numbers.
      regulations: ['Game rulebook (model) — on-track conduct'],
      findings: [d.note],
      decision: decisionLine(penalty, d.result),
      penalty,
      decidedBy: `Chief Steward (${chief?.name ?? 'panel'}) for the race referee`,
      at: d.at,
      incidentId: d.id,
    };
    dept.documents.unshift(doc);
    dept.stats.published += 1;
    if (decisionAgent) {
      decisionAgent.signed += 1;
      recordAgentCase(decisionAgent);
      logAgent(decisionAgent, world.year, race.round, `Published ${number}: ${driver.name}, ${penalty}.`);
    }
    count += 1;
  }
  if (dept.documents.length > 150) dept.documents.length = 150;
  return count;
}

const PENALTY_TEXT_REFEREE: Record<string, string> = {
  nfa: 'No further action',
  warning: 'Warning',
  '5s': '5-second penalty',
  '10s': '10-second penalty',
  'drive-through': 'Drive-through penalty',
  'stop-go': 'Stop-and-go penalty',
  'grid-drop': 'Grid penalty',
  points: 'Championship points deduction',
  dsq: 'Disqualification',
};

/**
 * Run the department for one finished race. Creates an investigation for
 * every unhandled race incident, prepares the evidence and either publishes
 * the decision or leaves it for the player when the player holds a
 * steward role. Safe to call twice for the same race.
 */
export function runStewardDepartment(world: World, race: RaceState, result: RaceResult): { created: number; published: number; awaiting: number } {
  const dept = world.stewardDept;
  const investigation = agentById(dept, 'investigation');
  const evidenceAgent = agentById(dept, 'evidence');
  const assistant = agentById(dept, 'assistant');
  const playerDecides = roleDecides(dept.career.role);
  let created = 0;
  let published = 0;
  let awaiting = 0;

  for (const ri of race.incidents) {
    const offence = RACE_TYPE_MAP[ri.type];
    if (!offence) continue;
    if (ri.handled || ri.caseId) continue;
    if (dept.incidents.some((i) => i.year === world.year && i.round === race.round && i.description === ri.description)) continue;
    // No double jeopardy: an incident the race referee already called (or sent to a full
    // investigation) is not opened again here.
    if (world.steward.decisions.some((d) => d.year === world.year && d.round === race.round && d.raceIncidentId === ri.id)) continue;
    const driverId = ri.cars[0];
    if (!driverId || !world.drivers.some((d) => d.id === driverId)) continue;
    const driver = getDriver(world, driverId);
    const team = getTeam(world, driver.teamId);
    const otherIds = ri.cars.slice(1).filter((id) => world.drivers.some((d) => d.id === id));
    const severity = severityOf(ri, offence);
    const guide = OFFENCE_GUIDE[offence];
    const incidentAgent = agentForOffence(dept, offence);
    const evidence = buildEvidence(world, race, driverId, ri.lap, severity, ri.id);
    const evidenceAvailable = evidence.filter((e) => e.available).length;
    const recommended = recommendPenalty(world, offence, severity, evidence, driverId);
    const findings = [
      `The ${OFFENCE_LABEL[offence].toLowerCase()} occurred on lap ${ri.lap} at the ${race.circuit.name}.`,
      `${evidenceAvailable} of ${evidence.length} evidence sources are available.`,
      `Severity is rated ${severity}. The guideline usual call is ${PENALTY_TEXT[guide.usual]}.`,
    ];
    if (priorPenalties(world, driverId).length >= 2) findings.push('The driver is a repeat offender this season. The call is raised under the guideline.');
    if (evidenceAvailable < MIN_EVIDENCE_SOURCES) findings.push(`Evidence is limited: fewer than ${MIN_EVIDENCE_SOURCES} records exist for this case, so the panel recommends a warning.`);
    const incident: DeptIncident = {
      id: newIncidentId(),
      year: world.year,
      round: race.round,
      grandPrix: race.circuit.name,
      session: 'Race',
      lap: ri.lap,
      offence,
      severity,
      driverId,
      otherIds,
      teamId: team.id,
      description: ri.description,
      raceIncidentId: ri.id,
      detectedBy: investigation?.name ?? 'Investigation Agent',
      reportedToRaceControl: true,
      assignedTo: incidentAgent.name,
      evidence,
      hearing: null,
      findings,
      regulations: [guide.article],
      recommended,
      status: 'awaiting-player',
      penalty: null,
      decisionText: '',
      decidedBy: null,
      documentId: null,
    };
    dept.incidents.unshift(incident);
    created += 1;
    dept.stats.incidents += 1;
    dept.stats.investigated += 1;
    if (investigation) {
      recordAgentCase(investigation);
      logAgent(investigation, world.year, race.round, `Detected ${OFFENCE_LABEL[offence].toLowerCase()} involving ${driver.name} on lap ${ri.lap}. Race Control notified.`);
    }
    if (evidenceAgent) {
      recordAgentCase(evidenceAgent);
      logAgent(evidenceAgent, world.year, race.round, `Collected ${evidence.length} evidence sources for ${driver.name}; ${evidence.length - evidenceAvailable} unavailable.`);
    }
    if (assistant) {
      recordAgentCase(assistant);
      logAgent(assistant, world.year, race.round, `Prepared the case report for ${driver.name}: ${OFFENCE_LABEL[offence].toLowerCase()}.`);
    }
    logAgent(incidentAgent, world.year, race.round, `Assigned to the ${OFFENCE_LABEL[offence].toLowerCase()} inquiry for ${driver.name}.`);
    race.log.unshift({
      t: race.elapsed,
      lap: ri.lap,
      text: `STEWARDS: ${OFFENCE_LABEL[offence]} involving ${driver.name}. ${investigation?.name ?? 'Investigation Agent'} has opened an inquiry.`,
      kind: 'incident',
    });

    if (playerDecides) {
      awaiting += 1;
    } else {
      const res = publishDecision(world, incident.id, recommended, null, result);
      if (res.ok) published += 1;
    }
  }

  // Referee calls from the race become official documents.
  const docs = documentRefereeCalls(world, race);
  if (dept.incidents.length > 200) dept.incidents.length = 200;
  if (created || docs) {
    addNews(
      world,
      `Stewards publish ${docs + published} decision(s) from the ${race.circuit.name}`,
      created
        ? `${created} incident(s) entered the department pipeline. ${published} decided by the panel, ${awaiting} waiting for the race referee.`
        : `The panel documented the referee calls made during the race.`,
      'info',
    );
  }
  world.updated = Date.now();
  return { created, published, awaiting };
}

/* ------------------------------------------------------------------ */
/* Career                                                              */
/* ------------------------------------------------------------------ */

export function setCareerRole(world: World, role: CareerRole): { ok: boolean; message: string } {
  const career = world.stewardDept.career;
  if (career.role === role) return { ok: true, message: `You are already ${role}.` };
  career.role = role;
  career.rank = rankFor(role, career.decided);
  career.reputation = clamp(career.reputation, 0, 100);
  addNews(world, `${world.presidentName} takes the role of ${role}`, `The FIA confirms the appointment. Rank: ${career.rank}. ${roleDecides(role) ? 'The referee now makes the call, and the department prepares the case.' : 'The department runs the races on its own.'}`, 'info');
  world.updated = Date.now();
  return { ok: true, message: `Role set to ${role}.` };
}

export function pendingForPlayer(world: World): DeptIncident[] {
  return world.stewardDept.incidents.filter((i) => i.status === 'awaiting-player');
}

/** A small health check used by the UI and tests. */
export function deptAgentSummary(agent: StewardAgent): string {
  return `${agent.role} · ${agent.rank}`;
}
