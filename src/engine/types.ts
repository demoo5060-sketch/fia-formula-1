/** Core data model for the FIA: Formula 1 governance simulation.
 *  This module is pure data + types. It must never import from the UI layer. */

export type Mode = 'career' | 'sandbox' | 'scenario' | 'custom';
export type WorldPreset = 'fictional' | 'real-inspired';

export type Flag = 'green' | 'yellow' | 'double-yellow' | 'vsc' | 'sc' | 'red';
export type Tyre = 'soft' | 'medium' | 'hard' | 'inter' | 'wet';
export type RaceStatus = 'running' | 'suspended' | 'finished';

export type CameraMode = 'overview' | 'follow' | 'battle' | 'leader' | 'incident' | 'sector' | 'manual';

/** Camera behaviour the player sets. Saved with the world. */
export interface CameraPrefs {
  mode: CameraMode;
  /** User zoom multiplier on top of the mode zoom. */
  zoom: number;
  /** Focus smoothing per frame at 60 fps, 0.02-0.6. Higher is faster. */
  smoothing: number;
  /** Camera movement speed for manual pan, 0.2-2. */
  moveSpeed: number;
  /** Follow distance: 0.5 is close, 2 is wide. */
  followDistance: number;
  /** Switch to the incident camera when a new incident happens. */
  autoSwitch: boolean;
  showLabels: boolean;
  showInfo: boolean;
  /** Pause camera movement, not the race. */
  paused: boolean;
  /** Follow target for the follow camera. */
  targetId: string | null;
  sector: 1 | 2 | 3;
}

/** One recorded replay sample. `c` is a flat list: [distance, lat, yaw, status] per car. */
export interface ReplayFrame {
  t: number;
  c: number[];
}

export type DeptId =
  | 'presidency'
  | 'sporting'
  | 'racecontrol'
  | 'stewards'
  | 'technical'
  | 'safety'
  | 'medical'
  | 'legal'
  | 'finance'
  | 'comms';

export interface Staff {
  id: string;
  name: string;
  role: string;
  skill: number; // 0-100
  salary: number; // $M / season
  morale: number; // 0-100
  since: number; // year joined
}

export interface Department {
  id: DeptId;
  name: string;
  short: string;
  head: string;
  responsibilities: string[];
  staff: Staff[];
  budget: number; // $M allocated this season
  baseBudget: number;
  performance: number; // 0-100
  report: string;
}

export interface Driver {
  id: string;
  name: string;
  code: string;
  /** Race number shown on the car. */
  number: number;
  teamId: string;
  age: number;
  country: string;
  pace: number;
  racecraft: number;
  consistency: number;
  fitness: number;
  aggression: number;
  reputation: number;
  morale: number;
  salary: number;
  contractYears: number;
  points: number;
  careerStarts: number;
  careerWins: number;
  careerPodiums: number;
  championships: number;
  penaltyPoints: number;
  rivalId: string | null;
  retired: boolean;
  rookie: boolean;
}

export interface Team {
  id: string;
  name: string;
  short: string;
  color: string;
  principal: string;
  budget: number; // $M / season
  aero: number;
  chassis: number;
  power: number;
  reliability: number;
  morale: number;
  points: number;
  driverIds: string[];
  championships: number;
  wins: number;
}

export interface Circuit {
  id: string;
  name: string;
  country: string;
  city: string;
  laps: number;
  baseLap: number; // seconds for a reference car
  corners: number;
  drsZones: number;
  difficulty: number; // 0-100
  layout: [number, number][];
}

export interface CalendarRound {
  round: number;
  circuit: Circuit;
}

export type RegCategory =
  | 'Technical'
  | 'Sporting'
  | 'Financial'
  | 'Safety'
  | 'Qualifying'
  | 'Penalty';

export interface Regulation {
  id: string;
  category: RegCategory;
  name: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  description: string;
  effect: string;
  labels?: string[];
}

export interface RegChange {
  year: number;
  round: number;
  regulationId: string;
  name: string;
  from: number;
  to: number;
  note: string;
}

export type CaseType =
  | 'collision'
  | 'dangerous-driving'
  | 'track-limits'
  | 'technical'
  | 'illegal-component'
  | 'procedural'
  | 'misconduct'
  | 'protest'
  | 'appeal';

export type CaseStatus = 'open' | 'resolved';

export interface Investigation {
  id: string;
  title: string;
  type: CaseType;
  year: number;
  round: number;
  circuit: string;
  driverIds: string[];
  teamIds: string[];
  description: string;
  evidence: string[];
  reports: string[];
  assignedTo: string;
  status: CaseStatus;
  createdBy: 'player' | 'ai' | 'race';
  decision: string | null;
  outcome: string | null;
  appeal: boolean;
}

export interface DecisionRecord {
  id: string;
  year: number;
  round: number;
  title: string;
  caseId: string;
  outcome: string;
  detail: string;
}

export interface NewsItem {
  id: string;
  year: number;
  round: number;
  title: string;
  body: string;
  tone: 'info' | 'good' | 'bad' | 'critical';
}

export interface WeatherState {
  condition: string;
  wetness: number;
  forecast: string;
  airTemp: number; // °C
  trackTemp: number; // °C
  humidity: number; // %
  windKph: number;
  windDir: string;
}

/** A real pit stop recorded by the race simulation. */
export interface PitStop {
  driverId: string;
  lap: number;
  tyreFrom: Tyre;
  tyreTo: Tyre;
  stationaryMs: number;
  totalMs: number;
  planned: boolean;
  reason: string;
  position: number;
}

export interface RaceCar {
  driverId: string;
  teamId: string;
  grid: number;
  distance: number; // laps completed, float
  lap: number;
  lapMs: number;
  lastLapMs: number | null;
  bestLapMs: number | null;
  sectors: [number, number, number] | null;
  tyre: Tyre;
  tyreWear: number; // 0-100
  /** Laps driven on the current set. Reset by a pit stop. */
  tyreAge: number;
  lastPitLap: number | null;
  stops: number;
  pitTimer: number; // sim ms remaining in pit lane
  status: 'running' | 'retired' | 'finished' | 'dsq';
  damage: number; // 0-100
  penaltySeconds: number;
  penaltyNotes: string[];
  finishTime: number | null;
  noise: number;
  lapStart: number;
  position: number;
  /** Lateral offset from the track centre line in metres. Positive = right. */
  lat: number;
  /** Extra rotation from a spin, radians. Decays to zero. */
  yaw: number;
  /** All four wheels are completely outside the white line. */
  offTrack: boolean;
  /** 0-4 wheels completely outside the white line. */
  wheelsOutside: number;
  /** Completed four-wheel-off episodes in this race. */
  trackLimitStrikes: number;
  /** Sim time when the current four-wheel-off episode started, else null. */
  offSinceT: number | null;
  /** Driver directly ahead when the episode started, for the advantage check. */
  offAheadId: string | null;
  /** True while the car ignores an active yellow flag (model). */
  ignoringFlag: boolean;
  /** Lateral offset at the deepest point of the current off-track episode, metres. */
  offLat: number;
  /** Sim seconds until this car can take part in a new contact. */
  contactCooldown: number;
}

export type IncidentType =
  | 'mechanical'
  | 'collision'
  | 'off-track'
  | 'track-limits'
  | 'weather'
  | 'barrier'
  | 'yellow-flag'
  | 'unsafe-release';

export interface RaceIncident {
  id: string;
  t: number;
  lap: number;
  type: IncidentType;
  cars: string[];
  /** Where on the lap the incident happened (0-1). */
  frac: number;
  /** Lateral offset from the track centre line in metres. */
  lat: number;
  description: string;
  severity: 'low' | 'medium' | 'high';
  recommended: string;
  handled: boolean;
  caseId: string | null;
  /** Real wheel state at the event, when it is known (0-4). */
  wheelsOutside?: number;
  /** True when the event was an advantage gained or a repeated offence. */
  advantage?: boolean;
  /** Extra recorded fact for the evidence room (for example the gap in seconds). */
  detail?: string;
}

export interface RaceLogEntry {
  t: number;
  lap: number;
  text: string;
  kind: 'info' | 'flag' | 'incident' | 'penalty' | 'weather' | 'pit';
}

export interface QualiResult {
  driverId: string;
  lapMs: number;
  position: number;
}

export interface RaceState {
  round: number;
  year: number;
  circuit: Circuit;
  totalLaps: number;
  cars: RaceCar[];
  flag: Flag;
  status: RaceStatus;
  elapsed: number; // sim seconds
  lap: number;
  incidents: RaceIncident[];
  log: RaceLogEntry[];
  weather: WeatherState;
  /** Every pit stop of the session, newest last. */
  pitStops: PitStop[];
  quali: QualiResult[];
  fastestLap: { driverId: string; lapMs: number } | null;
  autoControl: boolean;
  speed: number; // 1, 2, 3
  safetyCarUntilLap: number;
  finalized: boolean;
  redFlagCause: string | null;
  penaltiesIssued: string[];
  /** Recorded race samples for the replay and the incident replay. */
  replay: ReplayFrame[];
  /** Sector (1-3) under a local yellow or double yellow, else null. */
  flagSector: 1 | 2 | 3 | null;
  /** Lap fraction of the event that caused the active flag, else null. */
  flagFrac: number | null;
  /** Plain-language reason for the active flag. */
  flagCause: string | null;
  /** Who set the active flag. */
  flagSource: 'incident' | 'race-control' | 'player' | null;
  /** Lap on which the active flag period started. */
  flagSinceLap: number | null;
  /** Driver ids already checked for yellow-flag discipline in this flag period. */
  flagEvaluated: string[];
  /** Driver ids that ignore the active yellow flag in this flag period. */
  flagIgnorers: string[];
  /** True while Race Control has closed the pit lane. */
  pitClosed: boolean;
}

export interface QualiCar {
  driverId: string;
  teamId: string;
  bestMs: number | null;
  lastMs: number | null;
  lapCount: number;
  nextLapAt: number;
  out: boolean;
  note: string | null;
  position: number;
}

export interface QualiLogEntry {
  t: number;
  text: string;
  kind: 'info' | 'lap' | 'flag' | 'penalty';
}

export interface QualiState {
  round: number;
  year: number;
  circuit: Circuit;
  stageIndex: number;
  stageName: string;
  clock: number;
  stageClock: number;
  elapsed: number;
  cars: QualiCar[];
  log: QualiLogEntry[];
  flag: 'green' | 'red';
  speed: number;
  finished: boolean;
  pendingPenalties: Record<string, number>;
  sweeps: number;
  grid: QualiResult[] | null;
}

export type StewardOffence =
  | 'contact'
  | 'track-limits'
  | 'unsafe-release'
  | 'blocking'
  | 'jump-start'
  | 'yellow-flag'
  | 'blue-flag';

export type StewardPenalty =
  | 'nfa'
  | 'warning'
  | '5s'
  | '10s'
  | 'drive-through'
  | 'stop-go'
  | 'grid-drop'
  | 'points'
  | 'dsq';

export type StewardCallType = 'let-go' | 'investigate' | 'penalty';

export interface StewardIncident {
  id: string;
  year: number;
  round: number;
  lap: number;
  t: number;
  offence: StewardOffence;
  culpritId: string;
  otherId: string | null;
  turn: number | null;
  frac: number;
  /** Lateral offset of the car from the track centre line, metres. */
  lat?: number;
  /** The real race incident this review comes from, when there is one. */
  raceIncidentId?: string | null;
  description: string;
  severity: 'low' | 'medium' | 'high';
}

export type StewardVerdict = 'correct' | 'wrong' | 'deferred';

export interface StewardDecision {
  id: string;
  year: number;
  round: number;
  circuitName: string;
  lap: number;
  offence: StewardOffence;
  culpritId: string;
  otherId: string | null;
  call: StewardCallType;
  penalty: StewardPenalty | null;
  verdict: StewardVerdict;
  expected: StewardPenalty | null;
  inconsistent: boolean;
  repeat: number;
  appeal: 'none' | 'upheld' | 'rejected';
  result: string;
  reputationDelta: number;
  note: string;
  at: number;
  /** The real race incident this call came from, when there is one. */
  raceIncidentId?: string | null;
}

export interface StewardState {
  pending: StewardIncident | null;
  nextLap: number;
  decisions: StewardDecision[];
  correct: number;
  wrong: number;
  streak: number;
  pressure: number;
  complaints: number;
  /** Race incident ids already sent to the referee, so none is reviewed twice. */
  reviewedIds: string[];
}

export type FinanceCategory =
  | 'prize'
  | 'entry'
  | 'broadcast'
  | 'sponsor'
  | 'staff'
  | 'travel'
  | 'development'
  | 'budget'
  | 'fine'
  | 'case'
  | 'contract';

export interface FinanceEntry {
  year: number;
  round: number;
  label: string;
  amount: number; // $M, positive = income, negative = expense
  category: FinanceCategory;
}

/** Season lines the President sets. Values are $M per season. */
export interface FinanceBudget {
  staff: number;
  travel: number;
  development: number;
}

/** Concorde-style agreement between the FIA and one team. */
export interface TeamAgreement {
  teamId: string;
  entryFee: number; // $M paid to the FIA each season
  prizeShare: number; // % of the prize fund
  capLevel: number; // $M cost cap level in this agreement
  startYear: number;
  endYear: number;
}

/** A driver contract or an FIA staff contract. */
export interface Contract {
  id: string;
  kind: 'driver' | 'staff';
  subjectId: string;
  teamId: string | null;
  startYear: number;
  seasons: number; // seasons left
  value: number; // $M per season
  performance: number; // points target (driver) or skill target (staff)
  exitFee: number; // $M to end the contract early
  status: 'active' | 'expired' | 'released';
}

/** A cost cap audit and the investigation it created. */
export interface CapCase {
  id: string;
  caseId: string;
  teamId: string;
  year: number;
  round: number;
  capLevel: number;
  spend: number;
  overage: number;
  decision: 'pending' | 'fine' | 'points' | 'dsq' | 'none';
}

export interface FinanceState {
  budget: FinanceBudget;
  agreements: TeamAgreement[];
  contracts: Contract[];
  capCases: CapCase[];
  /** Contract limits the President enforces. */
  limits: { maxSeasons: number; maxValue: number };
  auditsLeft: number;
  /** Round already paid, so a restart cannot bill twice. */
  paidRound: string | null;
}

/* ------------------------------------------------------------------ */
/* FIA Stewarding Department                                           */
/* ------------------------------------------------------------------ */

export type CareerRole =
  | 'FIA President'
  | 'FIA Steward'
  | 'Chief Steward'
  | 'Race Director'
  | 'FIA Technical Delegate';

export type DeptOffence =
  | 'collision'
  | 'causing-collision'
  | 'dangerous-driving'
  | 'forcing-off-track'
  | 'track-limits'
  | 'illegal-overtaking'
  | 'unsafe-release'
  | 'pit-lane'
  | 'safety-car'
  | 'yellow-flag'
  | 'red-flag'
  | 'false-start'
  | 'team-violation';

export type DeptPenalty =
  | 'nfa'
  | 'warning'
  | 'reprimand'
  | '5s'
  | '10s'
  | 'drive-through'
  | 'stop-go'
  | 'grid-drop'
  | 'points'
  | 'dsq'
  | 'suspension';

export type EvidenceSource =
  | 'onboard'
  | 'external'
  | 'driver-radio'
  | 'team-radio'
  | 'telemetry'
  | 'speed'
  | 'positioning'
  | 'timing'
  | 'race-control';

export interface EvidenceItem {
  source: EvidenceSource;
  label: string;
  available: boolean;
  detail: string;
}

export interface AgentLogEntry {
  at: number;
  year: number;
  round: number;
  text: string;
}

export interface StewardAgent {
  id: string;
  name: string;
  role: string;
  rank: string;
  authority: string;
  focus: DeptOffence[];
  skill: number;
  merit: number;
  cases: number;
  reviews: number;
  /** Decision documents or reports this agent signed. */
  signed: number;
  history: AgentLogEntry[];
}

export interface DeptHearing {
  summoned: boolean;
  attendees: string[];
  driverStatement: string;
  teamStatement: string;
  questions: string[];
  heldAt: number;
}

export interface DeptIncident {
  id: string;
  year: number;
  round: number;
  grandPrix: string;
  session: string;
  lap: number;
  offence: DeptOffence;
  severity: 'low' | 'medium' | 'high';
  driverId: string;
  otherIds: string[];
  teamId: string;
  description: string;
  detectedBy: string;
  /** The real race incident behind this case, when there is one. */
  raceIncidentId?: string | null;
  reportedToRaceControl: boolean;
  assignedTo: string;
  evidence: EvidenceItem[];
  hearing: DeptHearing | null;
  findings: string[];
  regulations: string[];
  recommended: DeptPenalty;
  status: 'detected' | 'investigating' | 'hearing' | 'awaiting-player' | 'decided';
  penalty: DeptPenalty | null;
  decisionText: string;
  decidedBy: string | null;
  documentId: string | null;
}

export interface DecisionDocument {
  id: string;
  number: string;
  year: number;
  round: number;
  grandPrix: string;
  session: string;
  driver: string;
  team: string;
  incident: string;
  evidenceReviewed: string[];
  evidenceLimits: string[];
  regulations: string[];
  findings: string[];
  decision: string;
  penalty: string;
  decidedBy: string;
  at: number;
  incidentId: string;
}

export interface StewardStats {
  incidents: number;
  investigated: number;
  hearings: number;
  published: number;
  noAction: number;
  byPenalty: Record<string, number>;
}

export interface CareerReview {
  year: number;
  round: number;
  score: number;
  note: string;
  role: CareerRole;
}

export interface StewardCareer {
  role: CareerRole;
  rank: string;
  reputation: number;
  reviews: CareerReview[];
  decided: number;
}

export interface StewardDeptState {
  agents: StewardAgent[];
  incidents: DeptIncident[];
  documents: DecisionDocument[];
  stats: StewardStats;
  career: StewardCareer;
}

/* ------------------------------------------------------------------ */
/* FIA roles and departments (Part 23)                                 */
/* ------------------------------------------------------------------ */

/** The 15 FIA roles. Each role has its own duties, dashboard and permissions. */
export type FiaRoleId =
  | 'president'
  | 'race-director'
  | 'chief-steward'
  | 'steward'
  | 'technical-delegate'
  | 'sporting-delegate'
  | 'safety-delegate'
  | 'medical-delegate'
  | 'clerk'
  | 'marshal'
  | 'scrutineer'
  | 'pit-official'
  | 'timing-official'
  | 'championship-admin'
  | 'comms-officer';

/** Individual Role Mode: the player works in the selected role. FIA Management Mode: the player supervises every department and may switch into any role to act. */
export type RoleMode = 'individual' | 'management';

/** Actions a role may perform. A role without the permission is refused and the refusal is logged. */
export type RolePermission =
  | 'president.oversee'
  | 'president.approve'
  | 'president.reject'
  | 'race.flag'
  | 'race.pit-lane'
  | 'race.penalty'
  | 'race.brief'
  | 'steward.assign'
  | 'steward.review'
  | 'steward.decide'
  | 'steward.investigate'
  | 'steward.review-replay'
  | 'steward.recommend'
  | 'tech.inspect'
  | 'sporting.monitor'
  | 'safety.assess'
  | 'safety.report'
  | 'medical.assess'
  | 'medical.report'
  | 'clerk.conditions'
  | 'clerk.assign-marshals'
  | 'marshal.report'
  | 'marshal.flag'
  | 'marshal.conditions'
  | 'scrutineer.inspect'
  | 'pit.monitor'
  | 'pit.report'
  | 'timing.validate'
  | 'timing.report'
  | 'champ.verify'
  | 'champ.standings'
  | 'comms.publish';

/** Logged actions: role permissions and the two role-system actions. */
export type RoleLogAction = RolePermission | 'role.switch' | 'role.mode';

/** Internal FIA message types between departments. */
export type MessageKind =
  | 'incident-report'
  | 'technical-report'
  | 'safety-report'
  | 'race-control'
  | 'stewarding-decision'
  | 'official-instruction'
  | 'investigation-request'
  | 'urgent-notice';

export interface DeptMessage {
  id: string;
  at: number;
  year: number;
  round: number;
  from: FiaRoleId;
  to: FiaRoleId;
  kind: MessageKind;
  subject: string;
  body: string;
  /** Id of the decision, incident, case or result this message is about, when there is one. */
  refId: string | null;
  read: boolean;
}

export interface ActionLogEntry {
  id: string;
  at: number;
  year: number;
  round: number;
  role: FiaRoleId;
  actor: 'player' | 'ai';
  action: RoleLogAction;
  ok: boolean;
  summary: string;
}

/** A major penalty the Chief Steward asks the FIA President to approve. */
export interface ApprovalRequest {
  id: string;
  at: number;
  year: number;
  round: number;
  incidentId: string;
  penalty: DeptPenalty;
  requestedBy: FiaRoleId;
  status: 'pending' | 'approved' | 'rejected';
  decidedBy: FiaRoleId | null;
  note: string;
}

/** The AI agent of one role: its identity, authority and activity history. */
export interface RoleAgentState {
  role: FiaRoleId;
  name: string;
  authority: string;
  decisions: number;
  refused: number;
  history: AgentLogEntry[];
}

export interface FiaRolesState {
  mode: RoleMode;
  activeRole: FiaRoleId;
  log: ActionLogEntry[];
  messages: DeptMessage[];
  approvals: ApprovalRequest[];
  agents: RoleAgentState[];
  /** Track sector the Clerk of the Course has given to the marshal post (1-3). */
  marshalSector: 1 | 2 | 3;
  /** Round key of the last marshal post assignment. */
  marshalAssignedRound: string | null;
  /** Decision documents and results already published by the Communications Officer. */
  publishedRefs: string[];
  /** Round key of the last automatic agent run. */
  agentRound: string | null;
}

/** A disqualification decided before the round had a result. */
export interface PendingDsq {
  driverId: string;
  teamId: string;
  caseId: string;
  year: number;
  round: number;
}

export interface ClassificationEntry {
  driverId: string;
  teamId: string;
  position: number;
  points: number;
  status: string;
  time: number | null;
  gap: string;
  stops: number;
  penaltySeconds: number;
  fastestLap: boolean;
  dsq: boolean;
}

export interface RaceResult {
  id: string;
  year: number;
  round: number;
  circuitId: string;
  circuitName: string;
  country: string;
  weather: string;
  classification: ClassificationEntry[];
  fastestLapDriverId: string | null;
  poleDriverId: string | null;
  incidents: number;
  penalties: string[];
  dateLabel: string;
}

export interface SeasonArchive {
  year: number;
  championDriverId: string;
  championTeamId: string;
  driverStandings: { driverId: string; name: string; teamId: string; points: number; wins: number }[];
  teamStandings: { teamId: string; name: string; points: number; wins: number }[];
  /** Championship points removed from each driver by decisions. */
  deductions?: Record<string, number>;
  races: number;
  fiaDecisions: number;
  regulationChanges: number;
  summary: string;
}

export interface World {
  version: number;
  mode: Mode;
  preset: WorldPreset;
  championshipName: string;
  presidentName: string;
  year: number;
  difficulty: number; // 0 easy, 1 normal, 2 hard
  seed: string;
  rngState: number;
  teams: Team[];
  drivers: Driver[];
  departments: Department[];
  regulations: Regulation[];
  calendar: CalendarRound[];
  raceIndex: number;
  results: RaceResult[];
  cases: Investigation[];
  decisions: DecisionRecord[];
  news: NewsItem[];
  regulationHistory: RegChange[];
  archive: SeasonArchive[];
  reputation: number;
  publicOpinion: number;
  fiaFunds: number;
  gridPenalties: Record<string, number>;
  timePenalties: Record<string, number>;
  /** Championship points removed by steward decisions this season, by driver. */
  pointDeductions: Record<string, number>;
  seasonComplete: boolean;
  scenarioId: string | null;
  forcedWeather: number | null;
  created: number;
  updated: number;
  lastRace: RaceState | null;
  quali: QualiState | null;
  financeLog: FinanceEntry[];
  finance: FinanceState;
  /** DSQ decisions that must apply at the next round the car enters. */
  pendingDsq: PendingDsq[];
  steward: StewardState;
  /** The AI stewarding department: agents, investigations, documents. */
  stewardDept: StewardDeptState;
  /** The 15 FIA roles: mode, active role, permission log, department messages, agents. */
  roles: FiaRolesState;
  /** Saved camera preferences. */
  camera: CameraPrefs;
}


export interface StandingsRow {
  driverId: string;
  name: string;
  code: string;
  teamId: string;
  teamName: string;
  color: string;
  points: number;
  wins: number;
  position: number;
}
