/** Core data model for the FIA: Formula 1 governance simulation.
 *  This module is pure data + types. It must never import from the UI layer. */

export type Mode = 'career' | 'sandbox' | 'scenario' | 'custom';
export type WorldPreset = 'fictional' | 'real-inspired';

export type Flag = 'green' | 'yellow' | 'double-yellow' | 'vsc' | 'sc' | 'red';
export type Tyre = 'soft' | 'medium' | 'hard' | 'inter' | 'wet';
export type RaceStatus = 'running' | 'suspended' | 'finished';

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
}

export type IncidentType =
  | 'mechanical'
  | 'collision'
  | 'off-track'
  | 'track-limits'
  | 'weather';

export interface RaceIncident {
  id: string;
  t: number;
  lap: number;
  type: IncidentType;
  cars: string[];
  description: string;
  severity: 'low' | 'medium' | 'high';
  recommended: string;
  handled: boolean;
  caseId: string | null;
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
