/** FIA roles and departments: definitions, permissions and default state.
 *
 *  This module is pure data: no simulation state change and no imports from
 *  other engine modules that change the world. `world.ts` uses it to create the
 *  roles state; `roles.ts` uses it for the permission checks and dashboards.
 */
import type {
  DeptId,
  DeptPenalty,
  FiaRoleId,
  FiaRolesState,
  RoleAgentState,
  RoleMode,
  RolePermission,
} from './types';
import { uid } from './rng';

export interface RoleDef {
  id: FiaRoleId;
  title: string;
  /** The organisation department this role belongs to. */
  dept: DeptId;
  /** What the role is responsible for, in plain words. */
  responsibilities: string[];
  /** The actions this role may perform. A role without the permission is refused. */
  permissions: RolePermission[];
}

export const ROLE_IDS: FiaRoleId[] = [
  'president',
  'race-director',
  'chief-steward',
  'steward',
  'technical-delegate',
  'sporting-delegate',
  'safety-delegate',
  'medical-delegate',
  'clerk',
  'marshal',
  'scrutineer',
  'pit-official',
  'timing-official',
  'championship-admin',
  'comms-officer',
];

export const ROLE_DEFS: RoleDef[] = [
  {
    id: 'president',
    title: 'FIA President',
    dept: 'presidency',
    responsibilities: [
      'Lead the FIA and set its strategy',
      'Oversee every FIA department',
      'Approve major sporting decisions requested by the Chief Steward',
      'Review championship and regulatory matters',
      'Handle major controversies',
    ],
    permissions: ['president.oversee', 'president.approve', 'president.reject'],
  },
  {
    id: 'race-director',
    title: 'Race Director',
    dept: 'racecontrol',
    responsibilities: [
      'Control race operations in the live session',
      'Set yellow, double-yellow, VSC, Safety Car, red and green flags',
      'Suspend and resume the session',
      'Open or close the pit lane',
      'Issue race-control penalties during the race',
      'Send the race-control brief to the departments',
    ],
    permissions: ['race.flag', 'race.pit-lane', 'race.penalty', 'race.brief'],
  },
  {
    id: 'chief-steward',
    title: 'Chief Steward',
    dept: 'stewards',
    responsibilities: [
      'Supervise stewarding and assign investigations',
      'Review evidence and keep calls consistent',
      'Rule on penalties up to a grid penalty',
      'Ask the FIA President to approve major penalties (disqualification, suspension, points deduction)',
    ],
    permissions: ['steward.assign', 'steward.review', 'steward.decide'],
  },
  {
    id: 'steward',
    title: 'Steward',
    dept: 'stewards',
    responsibilities: [
      'Investigate one incident case at a time',
      'Review the recorded replay samples',
      'Examine driver behaviour from the recorded data',
      'Recommend a penalty to the Chief Steward',
      'Issue no further action, a warning, a reprimand or a 5-second penalty',
    ],
    permissions: ['steward.investigate', 'steward.review-replay', 'steward.recommend', 'steward.decide'],
  },
  {
    id: 'technical-delegate',
    title: 'Technical Delegate',
    dept: 'technical',
    responsibilities: [
      'Inspect team technical compliance from the recorded team data',
      'Check the technical indices against the scrutineering model',
      'Report technical violations to the Chief Steward',
      'Ask for a technical investigation when a recorded value breaks the model',
    ],
    permissions: ['tech.inspect'],
  },
  {
    id: 'sporting-delegate',
    title: 'Sporting Delegate',
    dept: 'sporting',
    responsibilities: [
      'Monitor sporting compliance across the grid',
      'Check pending grid and time penalties and pending disqualifications',
      'Watch drivers close to the penalty-point limit',
      'Report sporting matters to the Race Director and the Chief Steward',
    ],
    permissions: ['sporting.monitor'],
  },
  {
    id: 'safety-delegate',
    title: 'Safety Delegate',
    dept: 'safety',
    responsibilities: [
      'Assess circuit and weather safety from the session record',
      'Review recorded barrier and off-track events',
      'Recommend a session suspension to the Race Director when conditions are dangerous',
      'Publish the circuit and session safety review',
    ],
    permissions: ['safety.assess', 'safety.report'],
  },
  {
    id: 'medical-delegate',
    title: 'Medical Delegate',
    dept: 'medical',
    responsibilities: [
      'Review the recorded incident exposure of each driver',
      'Report drivers involved in high-severity incidents to the Race Director',
      'Report medical readiness from the data the game records',
    ],
    permissions: ['medical.assess', 'medical.report'],
  },
  {
    id: 'clerk',
    title: 'Clerk of the Course',
    dept: 'racecontrol',
    responsibilities: [
      'Coordinate local circuit operations',
      'Assign the marshal post to a track sector',
      'Report track and weather conditions from the session record',
      'Send local reports to the Race Director and the Safety Delegate',
    ],
    permissions: ['clerk.conditions', 'clerk.assign-marshals'],
  },
  {
    id: 'marshal',
    title: 'Marshal',
    dept: 'racecontrol',
    responsibilities: [
      'Monitor the assigned track sector',
      'Report recorded incidents in the sector to Race Control and the stewards',
      'Show a local yellow flag for a recorded incident in the sector',
      'Report conditions in the sector',
    ],
    permissions: ['marshal.report', 'marshal.flag', 'marshal.conditions'],
  },
  {
    id: 'scrutineer',
    title: 'Scrutineer',
    dept: 'technical',
    responsibilities: [
      'Inspect the recorded cars and components of the session',
      'Record technical findings: numbers, tyres, damage and stops',
      'Report suspected violations to the Technical Delegate',
    ],
    permissions: ['scrutineer.inspect'],
  },
  {
    id: 'pit-official',
    title: 'Pit Lane Official',
    dept: 'racecontrol',
    responsibilities: [
      'Monitor pit stops and pit-lane activity from the session record',
      'Report recorded unsafe releases to the Chief Steward',
      'Report pit-lane conditions and the pit-lane state',
    ],
    permissions: ['pit.monitor', 'pit.report'],
  },
  {
    id: 'timing-official',
    title: 'Timing Official',
    dept: 'racecontrol',
    responsibilities: [
      'Validate positions, finish times and the fastest lap against the race record',
      'Report timing irregularities to the Race Director and the Championship Administrator',
      'Send the official timing summary from the classification',
    ],
    permissions: ['timing.validate', 'timing.report'],
  },
  {
    id: 'championship-admin',
    title: 'Championship Administrator',
    dept: 'sporting',
    responsibilities: [
      'Check that championship points match the recorded results',
      'Recalculate the standings when they do not match',
      'Publish the standings calculated from the recorded results',
    ],
    permissions: ['champ.verify', 'champ.standings'],
  },
  {
    id: 'comms-officer',
    title: 'FIA Communications Officer',
    dept: 'comms',
    responsibilities: [
      'Publish official announcements from recorded decisions and results',
      'Tell the departments what has been published',
      'Keep the public record to facts the game records',
    ],
    permissions: ['comms.publish'],
  },
];

export const ROLE_BY_ID: Record<FiaRoleId, RoleDef> = ROLE_DEFS.reduce((acc, def) => {
  acc[def.id] = def;
  return acc;
}, {} as Record<FiaRoleId, RoleDef>);

export function roleTitle(role: FiaRoleId): string {
  return ROLE_BY_ID[role]?.title ?? role;
}

export function permissionsOf(role: FiaRoleId): RolePermission[] {
  return ROLE_BY_ID[role]?.permissions ?? [];
}

/** The permission check for every role action. A missing permission refuses the action. */
export function can(role: FiaRoleId, action: RolePermission): boolean {
  return permissionsOf(role).includes(action);
}

export const PERMISSION_LABEL: Record<RolePermission, string> = {
  'president.oversee': 'Review the whole FIA: department performance, open cases and pending approvals',
  'president.approve': 'Approve a major penalty requested by the Chief Steward',
  'president.reject': 'Reject a major penalty requested by the Chief Steward',
  'race.flag': 'Set yellow, double-yellow, Safety Car, VSC, red, green or restart flags in a live session',
  'race.pit-lane': 'Open or close the pit lane in a live session',
  'race.penalty': 'Issue a warning, time penalty, drive-through, stop-go or disqualification during a race',
  'race.brief': 'Send the Race Control brief from the recorded session data',
  'steward.assign': 'Assign an investigation to a steward',
  'steward.review': 'Review a case for consistency with earlier calls this season',
  'steward.decide': 'Rule on a case: standard penalties as Steward; up to a grid penalty as Chief Steward; major penalties need the President',
  'steward.investigate': 'Open and record the investigation of a case',
  'steward.review-replay': 'Review the recorded replay samples for a case',
  'steward.recommend': 'Send a penalty recommendation to the Chief Steward',
  'tech.inspect': 'Inspect team technical compliance from the recorded data and report findings',
  'sporting.monitor': 'Check sporting compliance: pending sanctions, penalty points and open cases',
  'safety.assess': 'Assess current safety conditions and recommend a suspension to the Race Director when needed',
  'safety.report': 'Send the circuit and session safety review',
  'medical.assess': 'Review recorded incident exposure of drivers and report to the Race Director',
  'medical.report': 'Report medical readiness from the recorded data',
  'clerk.conditions': 'Report track and weather conditions from the session record',
  'clerk.assign-marshals': 'Assign the marshal post to a track sector',
  'marshal.report': 'Report a recorded incident in the assigned sector to Race Control and the stewards',
  'marshal.flag': 'Show a local yellow flag for a recorded incident in the assigned sector',
  'marshal.conditions': 'Report conditions in the assigned sector',
  'scrutineer.inspect': 'Inspect the recorded cars and components and report to the Technical Delegate',
  'pit.monitor': 'Monitor pit stops and report pit-lane activity from the session record',
  'pit.report': 'Report recorded unsafe releases to the Chief Steward',
  'timing.validate': 'Check the timing and classification record for irregularities',
  'timing.report': 'Send the official timing summary from the classification',
  'champ.verify': 'Check championship points against the recorded results',
  'champ.standings': 'Publish the standings calculated from the recorded results',
  'comms.publish': 'Publish the next official decision or result announcement',
};

export const MESSAGE_KIND_LABEL: Record<import('./types').MessageKind, string> = {
  'incident-report': 'Incident report',
  'technical-report': 'Technical report',
  'safety-report': 'Safety report',
  'race-control': 'Race-control message',
  'stewarding-decision': 'Stewarding decision',
  'official-instruction': 'Official instruction',
  'investigation-request': 'Request for investigation',
  'urgent-notice': 'Urgent notice',
};

/** Penalties a Steward may issue directly. */
export const STEWARD_PENALTIES: DeptPenalty[] = ['nfa', 'warning', 'reprimand', '5s'];
/** Penalties the Chief Steward may issue directly. */
export const CHIEF_PENALTIES: DeptPenalty[] = ['nfa', 'warning', 'reprimand', '5s', '10s', 'drive-through', 'stop-go', 'grid-drop'];
/** Penalties that need approval from the FIA President. */
export const MAJOR_PENALTIES: DeptPenalty[] = ['points', 'dsq', 'suspension'];

/** The game scrutineering model: the lowest recorded team reliability index that passes. */
export const MIN_RELIABILITY_INDEX = 60;

/** The AI agent of each role. */
export const ROLE_AGENT_SEEDS: Record<FiaRoleId, { name: string; authority: string }> = {
  president: {
    name: 'Ingrid Solberg',
    authority: 'Oversees the FIA, reviews departments and approves or rejects major penalties. Does not set flags or rule on incidents.',
  },
  'race-director': {
    name: 'Marcus Vale',
    authority: 'Controls the live session: flags, pit lane, race-control penalties and the race-control brief.',
  },
  'chief-steward': {
    name: 'Mira Okafor',
    authority: 'Assigns investigations, reviews calls for consistency and rules up to a grid penalty. Major penalties go to the President.',
  },
  steward: {
    name: 'Lars Berg',
    authority: 'Investigates cases, reviews recorded replay samples, recommends calls and issues standard penalties only.',
  },
  'technical-delegate': {
    name: 'Dr. Elena Voss',
    authority: 'Checks technical compliance from recorded team data and reports violations. Cannot issue penalties.',
  },
  'sporting-delegate': {
    name: 'Rafael Costa',
    authority: 'Monitors sporting compliance and pending sanctions. Reports to the Race Director and Chief Steward.',
  },
  'safety-delegate': {
    name: 'Tomasz Nowak',
    authority: 'Assesses safety from recorded conditions and recommends suspension to the Race Director. Cannot stop the session alone.',
  },
  'medical-delegate': {
    name: 'Dr. Amara Osei',
    authority: 'Reviews recorded incident exposure and reports medical readiness from the data the game records. Cannot invent injuries.',
  },
  clerk: {
    name: 'Hugh Bramley',
    authority: 'Reports track conditions and assigns the marshal post to a sector from recorded incident data.',
  },
  marshal: {
    name: 'Piotr Zielinski',
    authority: 'Reports recorded incidents in the assigned sector and shows a local yellow flag for one. Cannot issue penalties.',
  },
  scrutineer: {
    name: 'Kenji Mori',
    authority: 'Inspects recorded cars and components and reports suspected violations to the Technical Delegate.',
  },
  'pit-official': {
    name: 'Dario Conti',
    authority: 'Monitors pit stops and reports recorded unsafe releases. Cannot issue penalties.',
  },
  'timing-official': {
    name: 'Elise Fontaine',
    authority: 'Validates timing and the classification record and reports irregularities. Cannot change a steward decision.',
  },
  'championship-admin': {
    name: 'Nadia Haddad',
    authority: 'Checks and recalculates championship points from recorded results and publishes the standings.',
  },
  'comms-officer': {
    name: 'Owen Marsh',
    authority: 'Publishes official announcements from recorded decisions and results only.',
  },
};

export function defaultRoleAgents(): RoleAgentState[] {
  return ROLE_IDS.map((role) => ({
    role,
    name: ROLE_AGENT_SEEDS[role].name,
    authority: ROLE_AGENT_SEEDS[role].authority,
    decisions: 0,
    refused: 0,
    history: [],
  }));
}

export function createRolesState(): FiaRolesState {
  return {
    mode: 'management',
    activeRole: 'president',
    log: [],
    messages: [],
    approvals: [],
    agents: defaultRoleAgents(),
    marshalSector: 1,
    marshalAssignedRound: null,
    publishedRefs: [],
    agentRound: null,
  };
}

/** Fill in missing fields of an older or damaged roles state. Never throws. */
export function normaliseRoles(raw: unknown): FiaRolesState {
  const base = createRolesState();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Partial<FiaRolesState>;
  const state: FiaRolesState = {
    mode: r.mode === 'individual' ? 'individual' : 'management',
    activeRole: ROLE_IDS.includes(r.activeRole as FiaRoleId) ? (r.activeRole as FiaRoleId) : base.activeRole,
    log: Array.isArray(r.log) ? r.log.filter((e) => e && ROLE_IDS.includes(e.role)).slice(0, 300) : [],
    messages: Array.isArray(r.messages) ? r.messages.filter((m) => m && ROLE_IDS.includes(m.from) && ROLE_IDS.includes(m.to)).slice(0, 250) : [],
    approvals: Array.isArray(r.approvals) ? r.approvals.filter((a) => a && typeof a.incidentId === 'string') : [],
    agents: defaultRoleAgents(),
    marshalSector: r.marshalSector === 2 || r.marshalSector === 3 ? r.marshalSector : 1,
    marshalAssignedRound: typeof r.marshalAssignedRound === 'string' ? r.marshalAssignedRound : null,
    publishedRefs: Array.isArray(r.publishedRefs) ? r.publishedRefs.filter((x) => typeof x === 'string') : [],
    agentRound: typeof r.agentRound === 'string' ? r.agentRound : null,
  };
  const old = Array.isArray(r.agents) ? r.agents : [];
  for (const agent of state.agents) {
    const prev = old.find((a) => a && a.role === agent.role);
    if (!prev) continue;
    agent.name = typeof prev.name === 'string' && prev.name ? prev.name : agent.name;
    agent.authority = typeof prev.authority === 'string' && prev.authority ? prev.authority : agent.authority;
    agent.decisions = Number.isFinite(prev.decisions) ? Math.max(0, prev.decisions) : 0;
    agent.refused = Number.isFinite(prev.refused) ? Math.max(0, prev.refused) : 0;
    agent.history = Array.isArray(prev.history) ? prev.history.slice(0, 30) : [];
  }
  return state;
}

export function newMessageId(): string {
  return uid('msg');
}

export function newApprovalId(): string {
  return uid('apr');
}
