/** The FIA Stewarding Department: shared data, agent roster and guidelines.
 *
 *  This module holds no simulation state. It is imported by `world.ts` for
 *  creation and by `stewarding.ts` for the investigation pipeline.
 */
import type {
  CareerRole,
  DeptOffence,
  DeptPenalty,
  EvidenceSource,
  StewardAgent,
  StewardDeptState,
} from './types';
import { uid } from './rng';

/* ------------------------------------------------------------------ */
/* Careers                                                             */
/* ------------------------------------------------------------------ */

export const CAREER_ROLES: CareerRole[] = [
  'FIA President',
  'FIA Steward',
  'Chief Steward',
  'Race Director',
  'FIA Technical Delegate',
];

/** In these roles the player makes the call. Agents only prepare the case. */
export const PLAYER_DECIDES_ROLES: CareerRole[] = ['FIA Steward', 'Chief Steward', 'Race Director'];

export function roleDecides(role: CareerRole): boolean {
  return PLAYER_DECIDES_ROLES.includes(role);
}

export const RANKS: Record<CareerRole, string[]> = {
  'FIA President': ['FIA President'],
  'FIA Steward': ['Trainee Steward', 'Steward', 'Senior Steward', 'Permanent Steward'],
  'Chief Steward': ['Deputy Chief Steward', 'Chief Steward'],
  'Race Director': ['Deputy Race Director', 'Race Director'],
  'FIA Technical Delegate': ['Technical Assistant', 'Technical Delegate'],
};

/** Ranks follow the number of decisions, not a random roll. */
export function rankFor(role: CareerRole, decided: number): string {
  const list = RANKS[role];
  if (role === 'FIA President') return list[0];
  const step = Math.min(list.length - 1, Math.floor(decided / 12));
  return list[step];
}

/* ------------------------------------------------------------------ */
/* Guidelines                                                          */
/* ------------------------------------------------------------------ */

export const PENALTY_TEXT: Record<DeptPenalty, string> = {
  nfa: 'No further action',
  warning: 'Warning',
  reprimand: 'Reprimand',
  '5s': '5-second penalty',
  '10s': '10-second penalty',
  'drive-through': 'Drive-through penalty',
  'stop-go': 'Stop-and-go penalty',
  'grid-drop': 'Grid penalty',
  points: 'Championship points deduction',
  dsq: 'Disqualification',
  suspension: 'Suspension from the next round',
};

export const PENALTY_SHORT_2: Record<DeptPenalty, string> = {
  nfa: 'No action',
  warning: 'Warning',
  reprimand: 'Reprimand',
  '5s': '+5s',
  '10s': '+10s',
  'drive-through': 'Drive-through',
  'stop-go': 'Stop-and-go',
  'grid-drop': 'Grid penalty',
  points: 'Points',
  dsq: 'DSQ',
  suspension: 'Suspended',
};

export const OFFENCE_LABEL: Record<DeptOffence, string> = {
  collision: 'Collision',
  'causing-collision': 'Causing a collision',
  'dangerous-driving': 'Dangerous driving',
  'forcing-off-track': 'Forcing another driver off track',
  'track-limits': 'Track-limit violation',
  'illegal-overtaking': 'Illegal overtaking',
  'unsafe-release': 'Unsafe release',
  'pit-lane': 'Pit-lane infringement',
  'safety-car': 'Safety car infringement',
  'yellow-flag': 'Yellow-flag infringement',
  'red-flag': 'Red-flag infringement',
  'false-start': 'False start',
  'team-violation': 'Team sporting violation',
};

export interface OffenceGuide {
  usual: DeptPenalty;
  severe: DeptPenalty;
  light: DeptPenalty;
  article: string;
  rule: string;
  hearing: boolean;
}

/** The guideline table. Every call points to an article and a usual penalty. */
export const OFFENCE_GUIDE: Record<DeptOffence, OffenceGuide> = {
  collision: {
    usual: '5s',
    severe: '10s',
    light: 'warning',
    article: 'F1 Sporting Regulations Art. 2.5.1 — contact between cars',
    rule: 'A driver who causes contact is penalised. The penalty grows when the other car retires.',
    hearing: true,
  },
  'causing-collision': {
    usual: '10s',
    severe: 'drive-through',
    light: '5s',
    article: 'F1 Sporting Regulations Art. 2.5.1 and ISC Appendix L, Ch. IV',
    rule: 'Causing a collision carries a time penalty. Serious cases go to the stewards for a heavier call.',
    hearing: true,
  },
  'dangerous-driving': {
    usual: '10s',
    severe: 'drive-through',
    light: 'warning',
    article: 'ISC Appendix L, Ch. IV, Art. 2 — driving conduct',
    rule: 'Driving that endangers others must be penalised. Evidence of the car position is required.',
    hearing: true,
  },
  'forcing-off-track': {
    usual: '5s',
    severe: '10s',
    light: 'warning',
    article: 'F1 Sporting Regulations Art. 2.5.2 — leaving the track and gaining an advantage',
    rule: 'A driver must leave a car width. Forcing another car off track is a penalty.',
    hearing: false,
  },
  'track-limits': {
    usual: 'warning',
    severe: '5s',
    light: 'nfa',
    article: 'F1 Sporting Regulations Art. 33.3 — track limits',
    rule: 'A driver must keep one wheel inside the white line. Repeated abuse gains a time penalty.',
    hearing: false,
  },
  'illegal-overtaking': {
    usual: '5s',
    severe: '10s',
    light: 'warning',
    article: 'F1 Sporting Regulations Art. 2.5.3 — overtaking',
    rule: 'An overtake outside the track or under yellow flags is illegal.',
    hearing: true,
  },
  'unsafe-release': {
    usual: '10s',
    severe: 'stop-go',
    light: '5s',
    article: 'F1 Sporting Regulations Art. 34.14 — unsafe release',
    rule: 'A car released into the path of another car is unsafe. The team is responsible.',
    hearing: true,
  },
  'pit-lane': {
    usual: '5s',
    severe: '10s',
    light: 'warning',
    article: 'F1 Sporting Regulations Art. 34 — pit lane conduct',
    rule: 'Speed, lines and mechanic safety in the pit lane are enforced.',
    hearing: false,
  },
  'safety-car': {
    usual: '10s',
    severe: 'drive-through',
    light: 'warning',
    article: 'F1 Sporting Regulations Art. 49 — safety car procedures',
    rule: 'Cars must hold the delta and must not overtake under the safety car.',
    hearing: true,
  },
  'yellow-flag': {
    usual: '10s',
    severe: 'points',
    light: '5s',
    article: 'ISC Appendix H, Art. 2.4 — yellow flags',
    rule: 'Under yellow flags a driver must slow down and must not overtake.',
    hearing: true,
  },
  'red-flag': {
    usual: 'drive-through',
    severe: 'dsq',
    light: '10s',
    article: 'ISC Appendix H, Art. 2.5 — red flags',
    rule: 'A red flag stops the session. Overtaking or speeding is a serious breach.',
    hearing: true,
  },
  'false-start': {
    usual: '5s',
    severe: 'drive-through',
    light: 'warning',
    article: 'F1 Sporting Regulations Art. 36.13 — start procedure',
    rule: 'A car that moves before the start signal receives a penalty.',
    hearing: false,
  },
  'team-violation': {
    usual: 'reprimand',
    severe: 'points',
    light: 'warning',
    article: 'F1 Sporting Regulations Art. 21 — team responsibilities',
    rule: 'A team is responsible for its personnel and its procedures.',
    hearing: true,
  },
};

export const EVIDENCE_LABEL: Record<EvidenceSource, string> = {
  onboard: 'Onboard camera footage',
  external: 'External camera footage',
  'driver-radio': 'Driver radio communications',
  'team-radio': 'Team radio communications',
  telemetry: 'Vehicle telemetry',
  speed: 'Speed and braking data',
  positioning: 'Positioning data',
  timing: 'Timing data',
  'race-control': 'Race Control communications',
};

export const REVIEW_STEPS = ['Detect', 'Notify Race Control', 'Collect evidence', 'Assign', 'Review', 'Hearing', 'Decision', 'Publish'];

/* ------------------------------------------------------------------ */
/* Roster                                                              */
/* ------------------------------------------------------------------ */

interface AgentSeed {
  id: string;
  name: string;
  role: string;
  rank: string;
  authority: string;
  focus: DeptOffence[];
  skill: number;
}

const AGENT_SEEDS: AgentSeed[] = [
  {
    id: 'chief',
    name: 'Mira Okafor',
    role: 'Chief Steward',
    rank: 'Head of Department',
    authority: 'Leads every investigation, chairs hearings and signs every decision.',
    focus: [],
    skill: 94,
  },
  {
    id: 'steward1',
    name: 'Lars Berg',
    role: 'Steward 1 — Driving incidents',
    rank: 'Senior Steward',
    authority: 'Rules on collisions, contact, dangerous driving and forcing cars off track.',
    focus: ['collision', 'causing-collision', 'dangerous-driving', 'forcing-off-track'],
    skill: 88,
  },
  {
    id: 'steward2',
    name: 'Sofia Marchetti',
    role: 'Steward 2 — Overtaking and racing conduct',
    rank: 'Senior Steward',
    authority: 'Rules on overtaking, track limits and racing conduct.',
    focus: ['illegal-overtaking', 'track-limits'],
    skill: 86,
  },
  {
    id: 'steward3',
    name: 'Daniel Whitfield',
    role: 'Steward 3 — Sporting regulations and penalties',
    rank: 'Steward',
    authority: 'Rules on starts, flags, the safety car and team sporting duties.',
    focus: ['false-start', 'safety-car', 'yellow-flag', 'red-flag', 'team-violation'],
    skill: 90,
  },
  {
    id: 'steward4',
    name: 'Aisha Rahman',
    role: 'Steward 4 — Technical and procedural',
    rank: 'Steward',
    authority: 'Rules on pit lane procedure, unsafe releases and technical procedure.',
    focus: ['unsafe-release', 'pit-lane'],
    skill: 87,
  },
  {
    id: 'assistant',
    name: 'Tomás Herrera',
    role: 'Steward Assistant',
    rank: 'Assistant',
    authority: 'Collects evidence and prepares the case report for the panel.',
    focus: [],
    skill: 81,
  },
  {
    id: 'investigation',
    name: 'Nia Coleman',
    role: 'Investigation Agent',
    rank: 'Officer',
    authority: 'Watches the race feed and flags every incident that needs investigation.',
    focus: [],
    skill: 89,
  },
  {
    id: 'evidence',
    name: 'Viktor Ilyin',
    role: 'Evidence Agent',
    rank: 'Officer',
    authority: 'Pulls camera, telemetry, radio and timing records for each case.',
    focus: [],
    skill: 85,
  },
  {
    id: 'hearing',
    name: 'Grace Mbeki',
    role: 'Hearing Agent',
    rank: 'Officer',
    authority: 'Summons drivers and teams and organises the hearing.',
    focus: [],
    skill: 83,
  },
  {
    id: 'decision',
    name: 'Hugo Laurent',
    role: 'Decision Agent',
    rank: 'Officer',
    authority: 'Writes and publishes the official decision document.',
    focus: [],
    skill: 88,
  },
];

export function createAgents(): StewardAgent[] {
  return AGENT_SEEDS.map((seed) => ({
    id: seed.id,
    name: seed.name,
    role: seed.role,
    rank: seed.rank,
    authority: seed.authority,
    focus: [...seed.focus],
    skill: seed.skill,
    merit: 70,
    cases: 0,
    reviews: 0,
    signed: 0,
    history: [],
  }));
}

export function createStewardDept(): StewardDeptState {
  return {
    agents: createAgents(),
    incidents: [],
    documents: [],
    stats: { incidents: 0, investigated: 0, hearings: 0, published: 0, noAction: 0, byPenalty: {} },
    career: { role: 'FIA President', rank: 'FIA President', reputation: 62, reviews: [], decided: 0 },
  };
}

export function agentById(dept: StewardDeptState, id: string): StewardAgent | undefined {
  return dept.agents.find((a) => a.id === id);
}

/** The steward with the matching focus area. Never a decorative agent. */
export function agentForOffence(dept: StewardDeptState, offence: DeptOffence): StewardAgent {
  return dept.agents.find((a) => a.focus.includes(offence)) ?? dept.agents.find((a) => a.id === 'chief')!;
}

export function logAgent(agent: StewardAgent | undefined, year: number, round: number, text: string): void {
  if (!agent) return;
  agent.history.unshift({ at: Date.now(), year, round, text });
  if (agent.history.length > 20) agent.history.length = 20;
}

/** A simple, honest performance review from the record of the agent. */
export function agentReview(agent: StewardAgent): number {
  if (!agent.cases) return agent.merit;
  return Math.round(Math.min(99, agent.merit + Math.min(20, agent.cases * 0.5 + agent.skill * 0.05)));
}

/** Count one case for an agent. Every fifth case records a review and updates merit. */
export function recordAgentCase(agent: StewardAgent | undefined): void {
  if (!agent) return;
  agent.cases += 1;
  if (agent.cases % 5 === 0) {
    agent.merit = agentReview(agent);
    agent.reviews += 1;
  }
}

export function newDocumentNumber(year: number, round: number, seq: number): string {
  return `FIA-${year}-R${String(round).padStart(2, '0')}-${String(seq).padStart(3, '0')}`;
}

export function newIncidentId(): string {
  return uid('dinc');
}
