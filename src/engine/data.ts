import type {
  Circuit,
  DeptId,
  Department,
  Driver,
  RegCategory,
  Regulation,
  Team,
} from './types';
import { Rng, clamp } from './rng';

/* ------------------------------------------------------------------ */
/* Names                                                               */
/* ------------------------------------------------------------------ */

const FIRST = [
  'Luca', 'Marco', 'Elias', 'Théo', 'Oliver', 'Mateo', 'Kenji', 'Anders', 'Rafael', 'Diego',
  'Nico', 'Lando', 'Pierre', 'Yuki', 'Valtteri', 'Sergio', 'Charles', 'Lewis', 'Max', 'Fernando',
  'Avery', 'Jonas', 'Milan', 'Rasmus', 'Tomas', 'Felix', 'Anton', 'Hugo', 'Bruno', 'Enzo',
  'Aiden', 'Noah', 'Liam', 'Ethan', 'Ravi', 'Omar', 'Yusuf', 'Kai', 'Jae', 'Mika',
  'Sofia', 'Maya', 'Elena', 'Clara', 'Julia', 'Nora', 'Alba', 'Ines', 'Lea', 'Zara',
];

const LAST = [
  'Voss', 'Moreau', 'Silva', 'Ricci', 'Hartmann', 'Lindqvist', 'Tanaka', 'Novak', 'Alvarez', 'Rossi',
  'Ferraro', 'Weber', 'Dubois', 'Becker', 'Kowalski', 'Nakamura', 'Santos', 'Mendes', 'Bianchi', 'Laurent',
  'Okafor', 'Nilsen', 'Andersen', 'Petrov', 'Haddad', 'Kaur', 'Ivanov', 'Sato', 'Bauer', 'Costa',
  'Fontaine', 'Marsh', 'Doyle', 'Reed', 'Wolff', 'Sturm', 'Keane', 'Vidal', 'Reyes', 'Dahl',
];

const COUNTRIES = ['Italy', 'France', 'Germany', 'UK', 'Spain', 'Brazil', 'Japan', 'Finland', 'Netherlands', 'Mexico', 'Australia', 'Canada', 'USA', 'Poland', 'Sweden'];

export function personName(rng: Rng): string {
  return `${rng.pick(FIRST)} ${rng.pick(LAST)}`;
}

export function driverCode(name: string, rng: Rng): string {
  const parts = name.split(' ');
  const last = parts[parts.length - 1] ?? name;
  let code = last.slice(0, 3).toUpperCase().replace(/[^A-Z]/g, '');
  while (code.length < 3) code += String.fromCharCode(65 + rng.int(0, 25));
  return code;
}

/* ------------------------------------------------------------------ */
/* Teams                                                               */
/* ------------------------------------------------------------------ */

interface TeamTemplate {
  name: string;
  short: string;
  color: string;
  perf: number; // 0-100 reference strength
  budget: number;
  principal: string;
}

export const FICTIONAL_TEAMS: TeamTemplate[] = [
  { name: 'Scuderia Rossa', short: 'ROS', color: '#e10600', perf: 91, budget: 148, principal: 'Alessandro Conti' },
  { name: 'Silver Arrow Motorsport', short: 'SAM', color: '#00d2be', perf: 90, budget: 145, principal: 'Greta Wolff' },
  { name: 'Apex Racing', short: 'APX', color: '#ff8000', perf: 88, budget: 142, principal: 'Christian Hornerly' },
  { name: 'Veloce Corse', short: 'VEL', color: '#ff8700', perf: 85, budget: 138, principal: 'Zak Browner' },
  { name: 'Nova Grand Prix', short: 'NOV', color: '#2a6df4', perf: 82, budget: 132, principal: 'Otmar Szafnauerly' },
  { name: 'Kestrel Racing', short: 'KES', color: '#f45ab1', perf: 79, budget: 126, principal: 'Günther Steinerly' },
  { name: 'Ironclad Motorsport', short: 'IRC', color: '#00594f', perf: 77, budget: 122, principal: 'Mike Krackly' },
  { name: 'Polaris GP', short: 'POL', color: '#e8e8e8', perf: 75, budget: 118, principal: 'James Vowlesly' },
  { name: 'Falcon Racing', short: 'FAL', color: '#ffd400', perf: 72, budget: 112, principal: 'Ayao Komatsuly' },
  { name: 'Meridian F1', short: 'MER', color: '#8e44ad', perf: 69, budget: 106, principal: 'Laurent Mekiesly' },
];

export const REAL_INSPIRED_TEAMS: TeamTemplate[] = [
  { name: 'Rossa Corse', short: 'RCS', color: '#dc0000', perf: 90, budget: 150, principal: 'Fred Vasseurly' },
  { name: 'Silver Star GP', short: 'SSG', color: '#00d2be', perf: 91, budget: 147, principal: 'Toto Wolffson' },
  { name: 'Energy Bull Racing', short: 'EBR', color: '#1e3fa8', perf: 89, budget: 143, principal: 'Christian Hornerly' },
  { name: 'Papaya Motorsport', short: 'PAP', color: '#ff8700', perf: 87, budget: 140, principal: 'Andrea Stellarly' },
  { name: 'Grove Engineering', short: 'GRV', color: '#00a0de', perf: 81, budget: 130, principal: 'James Vowlesly' },
  { name: 'Alpine Bleu', short: 'ALB', color: '#2293d1', perf: 78, budget: 126, principal: 'Oliver Oakesly' },
  { name: 'Haas Automotive', short: 'HAS', color: '#ffffff', perf: 76, budget: 120, principal: 'Ayao Komatsuly' },
  { name: 'Sauber Green', short: 'SGR', color: '#00e701', perf: 74, budget: 116, principal: 'Mattia Binottoly' },
  { name: 'Racing Bulls', short: 'RBL', color: '#6692ff', perf: 73, budget: 112, principal: 'Laurent Mekiesly' },
  { name: 'Williams Blue', short: 'WLB', color: '#64c4ff', perf: 71, budget: 108, principal: 'James Vowlesly' },
];

/* ------------------------------------------------------------------ */
/* Circuits                                                            */
/* ------------------------------------------------------------------ */

interface CircuitTemplate {
  id: string;
  name: string;
  country: string;
  city: string;
  laps: number;
  baseLap: number;
  corners: number;
  drsZones: number;
  difficulty: number;
}

export const FICTIONAL_CIRCUITS: CircuitTemplate[] = [
  { id: 'velocita', name: 'Velocita International', country: 'Italy', city: 'Valle del Sole', laps: 30, baseLap: 84, corners: 11, drsZones: 2, difficulty: 62 },
  { id: 'albion', name: 'Albion Park', country: 'United Kingdom', city: 'Northcrest', laps: 30, baseLap: 88, corners: 18, drsZones: 2, difficulty: 74 },
  { id: 'ardenne', name: 'Ardennes Ridge', country: 'Belgium', city: 'Haute Fagne', laps: 26, baseLap: 104, corners: 19, drsZones: 2, difficulty: 85 },
  { id: 'sakura', name: 'Sakura Circuit', country: 'Japan', city: 'Sakuragaoka', laps: 30, baseLap: 91, corners: 18, drsZones: 1, difficulty: 80 },
  { id: 'harbour', name: 'Harbour Bay Street Circuit', country: 'Singapore', city: 'Harbour Bay', laps: 28, baseLap: 96, corners: 19, drsZones: 2, difficulty: 88 },
  { id: 'dunes', name: 'Al Sahra International', country: 'Qatar', city: 'Al Sahra', laps: 30, baseLap: 87, corners: 16, drsZones: 2, difficulty: 70 },
  { id: 'redrock', name: 'Red Rock Speedway', country: 'United States', city: 'Red Rock', laps: 32, baseLap: 89, corners: 20, drsZones: 2, difficulty: 72 },
  { id: 'pacific', name: 'Pacific Coast Circuit', country: 'Australia', city: 'Southport', laps: 30, baseLap: 86, corners: 14, drsZones: 2, difficulty: 66 },
  { id: 'highland', name: 'Highland Circuit', country: 'Austria', city: 'Steinberg', laps: 28, baseLap: 82, corners: 10, drsZones: 2, difficulty: 58 },
  { id: 'crown', name: 'Crown City Street Circuit', country: 'Azerbaijan', city: 'Crown City', laps: 28, baseLap: 93, corners: 20, drsZones: 2, difficulty: 84 },
  { id: 'sunset', name: 'Sunset Strip', country: 'United States', city: 'Las Palmas', laps: 30, baseLap: 90, corners: 17, drsZones: 2, difficulty: 76 },
  { id: 'emerald', name: 'Emerald Valley', country: 'Brazil', city: 'Vale Verde', laps: 30, baseLap: 83, corners: 15, drsZones: 2, difficulty: 68 },
];

export const REAL_INSPIRED_CIRCUITS: CircuitTemplate[] = [
  { id: 'monza', name: 'Monza', country: 'Italy', city: 'Monza', laps: 30, baseLap: 82, corners: 11, drsZones: 2, difficulty: 60 },
  { id: 'silverstone', name: 'Silverstone', country: 'United Kingdom', city: 'Silverstone', laps: 30, baseLap: 87, corners: 18, drsZones: 2, difficulty: 75 },
  { id: 'spa', name: 'Spa-Francorchamps', country: 'Belgium', city: 'Stavelot', laps: 26, baseLap: 105, corners: 19, drsZones: 2, difficulty: 88 },
  { id: 'suzuka', name: 'Suzuka', country: 'Japan', city: 'Suzuka', laps: 30, baseLap: 90, corners: 18, drsZones: 1, difficulty: 84 },
  { id: 'singapore', name: 'Marina Bay', country: 'Singapore', city: 'Singapore', laps: 28, baseLap: 95, corners: 19, drsZones: 2, difficulty: 87 },
  { id: 'qatar', name: 'Lusail', country: 'Qatar', city: 'Lusail', laps: 30, baseLap: 86, corners: 16, drsZones: 2, difficulty: 70 },
  { id: 'austin', name: 'Circuit of the Americas', country: 'United States', city: 'Austin', laps: 32, baseLap: 88, corners: 20, drsZones: 2, difficulty: 72 },
  { id: 'melbourne', name: 'Albert Park', country: 'Australia', city: 'Melbourne', laps: 30, baseLap: 85, corners: 14, drsZones: 2, difficulty: 65 },
  { id: 'spielberg', name: 'Red Bull Ring', country: 'Austria', city: 'Spielberg', laps: 30, baseLap: 81, corners: 10, drsZones: 2, difficulty: 56 },
  { id: 'baku', name: 'Baku City Circuit', country: 'Azerbaijan', city: 'Baku', laps: 28, baseLap: 92, corners: 20, drsZones: 2, difficulty: 83 },
  { id: 'vegas', name: 'Las Vegas Strip', country: 'United States', city: 'Las Vegas', laps: 30, baseLap: 89, corners: 17, drsZones: 2, difficulty: 74 },
  { id: 'interlagos', name: 'Interlagos', country: 'Brazil', city: 'São Paulo', laps: 30, baseLap: 82, corners: 15, drsZones: 2, difficulty: 68 },
];

/** Produce a smooth, closed top-down track outline. */
export function makeLayout(seed: number, corners: number): [number, number][] {
  const rng = new Rng(seed);
  const h = [rng.range(0, Math.PI * 2), rng.range(0, Math.PI * 2), rng.range(0, Math.PI * 2)];
  const w = [rng.range(0.16, 0.26), rng.range(0.08, 0.15), rng.range(0.04, 0.09)];
  const shape = clamp(corners / 19, 0.4, 1);
  const pts: [number, number][] = [];
  const n = 110;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const r =
      1 +
      w[0] * Math.sin(3 * a + h[0]) * (0.7 + shape * 0.3) +
      w[1] * Math.sin(5 * a + h[1]) +
      w[2] * Math.sin(2 * a + h[2]);
    pts.push([Math.cos(a) * r * 1.55, Math.sin(a) * r]);
  }
  return pts;
}

export function buildCircuits(preset: 'fictional' | 'real-inspired'): Circuit[] {
  const templates = preset === 'fictional' ? FICTIONAL_CIRCUITS : REAL_INSPIRED_CIRCUITS;
  return templates.map((t, i) => ({
    ...t,
    layout: makeLayout(1337 + i * 917 + (preset === 'fictional' ? 0 : 5551), t.corners),
  }));
}

/* ------------------------------------------------------------------ */
/* Departments                                                         */
/* ------------------------------------------------------------------ */

interface DeptTemplate {
  id: DeptId;
  name: string;
  short: string;
  baseBudget: number;
  roles: string[];
  responsibilities: string[];
}

export const DEPARTMENTS: DeptTemplate[] = [
  {
    id: 'presidency', name: 'FIA Presidency', short: 'PRES', baseBudget: 12,
    roles: ['Chief of Staff', 'Policy Advisor', 'Executive Assistant'],
    responsibilities: ['Set the strategic direction of the FIA', 'Approve major regulatory changes', 'Represent the FIA to teams, media and governments', 'Sign off disciplinary decisions'],
  },
  {
    id: 'sporting', name: 'Sporting Department', short: 'SPRT', baseBudget: 18,
    roles: ['Sporting Director', 'Calendar Manager', 'Regulations Officer'],
    responsibilities: ['Operate the sporting regulations', 'Build and maintain the race calendar', 'Manage entries, licences and the pit lane', 'Oversee qualifying and race procedures'],
  },
  {
    id: 'racecontrol', name: 'Race Control', short: 'RCTL', baseBudget: 14,
    roles: ['Race Director', 'Deputy Race Director', 'Systems Operator'],
    responsibilities: ['Run each session in real time', 'Deploy yellow flags, VSC, safety car and red flags', 'Maintain live timing and marshal communications', 'Decide when a session can restart'],
  },
  {
    id: 'stewards', name: 'Stewards', short: 'STWD', baseBudget: 10,
    roles: ['Permanent Steward', 'Driver Steward', 'Incident Analyst'],
    responsibilities: ['Investigate incidents on and off track', 'Decide penalties and warnings', 'Hear team protests and appeals', 'Keep the penalty point register'],
  },
  {
    id: 'technical', name: 'Technical Department', short: 'TECH', baseBudget: 20,
    roles: ['Technical Director', 'Chief Scrutineer', 'Component Analyst'],
    responsibilities: ['Write and enforce technical regulations', 'Scrutineer cars at every event', 'Audit legality of components', 'Approve upgrades and waivers'],
  },
  {
    id: 'safety', name: 'Safety Department', short: 'SAFE', baseBudget: 15,
    roles: ['Safety Director', 'Barrier Engineer', 'Track Inspector'],
    responsibilities: ['Certify circuits and barriers', 'Set safety car and medical procedures', 'Inspect track surfaces and run-off', 'Review incident causation'],
  },
  {
    id: 'medical', name: 'Medical Department', short: 'MED', baseBudget: 12,
    roles: ['Chief Medical Officer', 'Extrication Lead', 'Sports Physician'],
    responsibilities: ['Run the medical and recovery response', 'Certify driver fitness', 'Manage concussion and injury protocols', 'Clear drivers to return'],
  },
  {
    id: 'legal', name: 'Legal Department', short: 'LEGL', baseBudget: 11,
    roles: ['General Counsel', 'Sports Lawyer', 'Contract Specialist'],
    responsibilities: ['Defend FIA decisions and appeals', 'Review contracts and commercial terms', 'Handle anti-doping and integrity cases', 'Advise on regulatory liability'],
  },
  {
    id: 'finance', name: 'Finance Department', short: 'FINC', baseBudget: 13,
    roles: ['Finance Director', 'Cost Cap Auditor', 'Revenue Analyst'],
    responsibilities: ['Audit the team cost cap', 'Manage the FIA operating budget', 'Distribute prize money and entry fees', 'Report on team financial health'],
  },
  {
    id: 'comms', name: 'Communications Department', short: 'COMM', baseBudget: 9,
    roles: ['Communications Director', 'Press Officer', 'Content Lead'],
    responsibilities: ['Publish FIA statements and decisions', 'Brief media and fans', 'Manage the FIA reputation', 'Handle crisis communications'],
  },
];

export function buildDepartments(rng: Rng, year: number): Department[] {
  return DEPARTMENTS.map((t) => {
    const staff = t.roles.map((role, i) => ({
      id: `stf_${t.id}_${i}`,
      name: personName(rng),
      role,
      skill: rng.int(58, 88),
      salary: Math.round((0.8 + rng.range(0, 0.9)) * 10) / 10,
      morale: rng.int(62, 82),
      since: year,
    }));
    const head = staff[0].name;
    const department: Department = {
      id: t.id,
      name: t.name,
      short: t.short,
      head,
      responsibilities: t.responsibilities,
      staff,
      budget: t.baseBudget,
      baseBudget: t.baseBudget,
      performance: 0,
      report: '',
    };
    department.performance = departmentPerformance(department);
    department.report = buildDeptReport(department);
    return department;
  });
}

export function departmentPerformance(d: Department): number {
  const avg = d.staff.length ? d.staff.reduce((s, x) => s + x.skill, 0) / d.staff.length : 40;
  const morale = d.staff.length ? d.staff.reduce((s, x) => s + x.morale, 0) / d.staff.length : 50;
  const budgetRatio = d.budget / Math.max(1, d.baseBudget);
  return clamp(Math.round(avg * 0.62 + morale * 0.13 + Math.min(1.4, budgetRatio) * 18), 20, 99);
}

export function buildDeptReport(d: Department): string {
  const p = d.performance;
  const tone = p >= 85 ? 'Operating at an elite standard.' : p >= 70 ? 'Operating steadily, with room to improve.' : p >= 55 ? 'Under pressure. The department needs attention.' : 'Failing its targets. Immediate action required.';
  const budgetTone = d.budget < d.baseBudget * 0.9 ? ' The budget is below the baseline and morale is slipping.' : d.budget > d.baseBudget * 1.15 ? ' Extra funding is being used on specialist contractors.' : '';
  return `${tone}${budgetTone}`;
}

/* ------------------------------------------------------------------ */
/* Regulations                                                         */
/* ------------------------------------------------------------------ */

export const DEFAULT_REGULATIONS: Regulation[] = [
  {
    id: 'trackLimits', category: 'Sporting', name: 'Track Limits Enforcement',
    value: 60, min: 0, max: 100, step: 5, unit: '%',
    description: 'Our model of how strictly the stewards police cars that leave the white lines at a corner.',
    effect: 'Higher values lower the number of four-wheel-off episodes that makes a repeated offence: 2 at 75 % or more, 3 at 45 % or more, else 4.',
  },
  {
    id: 'pointsSystem', category: 'Sporting', name: 'Championship Points System',
    value: 0, min: 0, max: 2, step: 1, unit: 'system',
    labels: ['25-18-15-12-10-8-6-4-2-1 + fastest lap point (2010-2026 scale)', '10-8-6-5-4-3-2-1, no fastest lap point (2003-2009 scale)', '10-6-4-3-2-1, no fastest lap point (1991-2002 scale)'],
    description: 'Our model of the points scale for the drivers and constructors championships.',
    effect: 'Scores every result this season again at once. The fastest-lap point exists only in the first scale, for a car in the top ten.',
  },
  {
    id: 'drsZones', category: 'Sporting', name: 'DRS Zones per Circuit',
    value: 2, min: 0, max: 3, step: 1, unit: 'zones',
    description: 'Number of drag reduction zones available at each circuit.',
    effect: 'More zones make overtaking easier and compress the field.',
  },
  {
    id: 'minWeight', category: 'Technical', name: 'Minimum Car Weight',
    value: 798, min: 740, max: 850, step: 2, unit: 'kg',
    description: 'The minimum weight of a car without fuel.',
    effect: 'Heavier cars are slower. Lower values also raise safety concerns.',
  },
  {
    id: 'budgetCap', category: 'Financial', name: 'Team Budget Cap',
    value: 135, min: 90, max: 250, step: 5, unit: '$M',
    description: 'The maximum a team may spend on performance each season.',
    effect: 'A lower cap closes the field and improves sustainability, but big teams resist it.',
  },
  {
    id: 'tyreWear', category: 'Technical', name: 'Tyre Wear Factor',
    value: 100, min: 70, max: 130, step: 5, unit: '%',
    description: 'The rate at which tyres degrade during a race.',
    effect: 'Higher wear creates more pit stops and strategy variance.',
  },
  {
    id: 'safetyCarThreshold', category: 'Safety', name: 'Safety Car Deployment',
    value: 50, min: 0, max: 100, step: 5, unit: '%',
    description: 'Our model of when a car stopped on the racing surface brings out the Safety Car instead of a local double yellow.',
    effect: 'At 50 % or more, a car stopped on the racing surface brings out the Safety Car. Below 50 %, the sector gets a double yellow instead. A stopped car off the racing surface always gets a local yellow.',
  },
  {
    id: 'penaltyPoints', category: 'Penalty', name: 'Penalty Point Threshold',
    value: 12, min: 6, max: 20, step: 1, unit: 'pts',
    description: 'Penalty points within 12 months before an automatic grid penalty.',
    effect: 'A lower threshold punishes drivers faster and raises tension with teams.',
  },
  {
    id: 'qualifyingFormat', category: 'Qualifying', name: 'Qualifying Format',
    value: 1, min: 0, max: 1, step: 1, unit: 'format',
    labels: ['One-shot', 'Q1 · Q2 · Q3'],
    description: 'The format used to set the starting grid.',
    effect: 'One-shot rewards precision: one clean run and no second chance. Q1 · Q2 · Q3 gives three stages and a busy track.',
  },
  {
    id: 'pitSpeed', category: 'Safety', name: 'Pit Lane Speed Limit',
    value: 80, min: 60, max: 100, step: 5, unit: 'km/h',
    description: 'The maximum speed in the pit lane during a session.',
    effect: 'Lower limits are safer and make stops more costly. Higher limits speed up races.',
  },
];

export function cloneRegulations(): Regulation[] {
  return DEFAULT_REGULATIONS.map((r) => ({ ...r }));
}

/* ------------------------------------------------------------------ */
/* Drivers                                                             */
/* ------------------------------------------------------------------ */

/** A race number not used by another driver. Numbers are 2-99 in this fictional grid. */
export function pickRaceNumber(used: Set<number>, rng: Rng): number {
  for (let i = 0; i < 200; i++) {
    const n = rng.int(2, 99);
    if (!used.has(n)) return n;
  }
  for (let n = 2; n <= 99; n++) if (!used.has(n)) return n;
  return 99;
}

export function buildDrivers(rng: Rng, teams: Team[], year: number): Driver[] {
  const drivers: Driver[] = [];
  const usedNumbers = new Set<number>();
  const pool = teams.flatMap((t, i) => [
    { teamId: t.id, quality: 100 - i * 3 },
    { teamId: t.id, quality: 90 - i * 3 },
  ]);
  const usedNames = new Set<string>();
  for (let i = 0; i < pool.length; i++) {
    let name = personName(rng);
    let guard = 0;
    while (usedNames.has(name) && guard++ < 40) name = personName(rng);
    usedNames.add(name);
    const base = pool[i].quality + rng.int(-6, 5);
    const age = i < 4 ? rng.int(24, 31) : rng.int(21, 36);
    const rookie = age <= 22 && rng.chance(0.5);
    const number = pickRaceNumber(usedNumbers, rng);
    usedNumbers.add(number);
    drivers.push({
      id: `drv_${i + 1}`,
      name,
      code: driverCode(name, rng),
      number,
      teamId: pool[i].teamId,
      age,
      country: rng.pick(COUNTRIES),
      pace: clamp(base + rng.int(-4, 4), 55, 97),
      racecraft: clamp(base + rng.int(-6, 4), 52, 96),
      consistency: clamp(base + rng.int(-8, 5), 50, 96),
      fitness: clamp(80 + rng.int(-10, 15), 60, 99),
      aggression: rng.int(35, 88),
      reputation: clamp(Math.round(base * 0.7 + 12), 20, 95),
      morale: rng.int(60, 85),
      salary: Math.round((2 + base * 0.12) * 10) / 10,
      contractYears: rng.int(1, 3),
      points: 0,
      careerStarts: rng.int(0, 240),
      careerWins: 0,
      careerPodiums: 0,
      championships: 0,
      penaltyPoints: 0,
      rivalId: null,
      retired: false,
      rookie,
    });
  }
  // Career history should roughly match reputation.
  for (const d of drivers) {
    d.careerWins = clamp(Math.round(Math.max(0, d.reputation - 62) * 0.5 + rng.int(0, 4)), 0, 70);
    d.careerPodiums = d.careerWins * 2 + rng.int(0, 18);
    d.careerStarts = Math.max(d.careerStarts, d.careerPodiums + rng.int(20, 150));
  }
  // Pair a few rivalries.
  for (let i = 0; i < 6; i++) {
    const a = rng.pick(drivers);
    const b = rng.pick(drivers.filter((x) => x.id !== a.id));
    a.rivalId = b.id;
    b.rivalId = a.id;
  }
  return drivers;
}

export function buildTeams(templates: TeamTemplate[], rng: Rng, budgetCap: number): Team[] {
  return templates.map((t, i) => ({
    id: `team_${i + 1}`,
    name: t.name,
    short: t.short,
    color: t.color,
    principal: t.principal,
    budget: Math.min(t.budget, budgetCap + rng.int(0, 12)),
    aero: clamp(t.perf + rng.int(-5, 5), 55, 97),
    chassis: clamp(t.perf + rng.int(-5, 5), 55, 97),
    power: clamp(t.perf + rng.int(-7, 6), 55, 97),
    reliability: clamp(96 - t.perf * 0.15 + rng.int(-6, 6), 62, 97),
    morale: rng.int(62, 86),
    points: 0,
    driverIds: [] as string[],
    championships: 0,
    wins: 0,
  }));
}

export const TEAM_TEMPLATES = { fictional: FICTIONAL_TEAMS, 'real-inspired': REAL_INSPIRED_TEAMS };

/* ------------------------------------------------------------------ */
/* Colours / helpers                                                   */
/* ------------------------------------------------------------------ */

export const CATEGORY_COLORS: Record<RegCategory, string> = {
  Technical: '#00d2be',
  Sporting: '#2a6df4',
  Financial: '#ffd400',
  Safety: '#ff8000',
  Qualifying: '#f45ab1',
  Penalty: '#e10600',
};

export const TYRE_COLORS = {
  soft: '#e10600',
  medium: '#ffd400',
  hard: '#f2f2f2',
  inter: '#00b04f',
  wet: '#0090ff',
} as const;

export const TYRE_LABELS = {
  soft: 'S',
  medium: 'M',
  hard: 'H',
  inter: 'I',
  wet: 'W',
} as const;
