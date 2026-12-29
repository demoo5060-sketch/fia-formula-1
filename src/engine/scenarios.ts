import type { World } from './types';
import { createWorld, getTeam, openCase, computeStandings, prepareWeekend } from './world';
import { simulateRaceHeadless } from './race';
import { clamp } from './rng';

export interface ScenarioDef {
  id: string;
  title: string;
  tag: string;
  summary: string;
  detail: string;
  difficulty: string;
  apply: (world: World) => void;
}

function runRounds(world: World, count: number): void {
  for (let i = 0; i < count; i++) {
    if (world.raceIndex >= world.calendar.length) break;
    prepareWeekend(world);
    simulateRaceHeadless(world);
  }
}

export const SCENARIOS: ScenarioDef[] = [
  {
    id: 'rain-chaos',
    title: 'Rain Chaos at Ardennes',
    tag: 'Race Control',
    summary: 'A monsoon hits the Ardennes Ridge. Two rounds are done and you are in Race Control.',
    detail: 'Heavy rain, low visibility and a full grid. Decide when to start, whether to use the safety car and how to handle incidents. The world is watching your first crisis.',
    difficulty: 'Hard',
    apply: (world) => {
      runRounds(world, 2);
      world.forcedWeather = 0.88;
      world.reputation = 58;
      world.publicOpinion = 54;
      addScenarioNews(world, 'Monsoon warning at Ardennes Ridge', 'Weather models show standing water on the racing line. Race Control must decide how to start the session safely.');
    },
  },
  {
    id: 'cost-cap',
    title: 'The Cost Cap Scandal',
    tag: 'Investigations',
    summary: 'A whistleblower alleges the leading team spent beyond the budget cap.',
    detail: 'The paddock is split. The Finance Department has produced an audit, and a rival team has lodged a formal protest. Decide the outcome and defend it.',
    difficulty: 'Normal',
    apply: (world) => {
      runRounds(world, 4);
      const top = getTeam(world, world.teams.slice().sort((a, b) => b.points - a.points)[0].id);
      world.fiaFunds = 42;
      openCase(world, {
        type: 'illegal-component',
        teamIds: [top.id],
        driverIds: [],
        description: `A forensic audit of ${top.name}'s submitted accounts shows a 6% overspend in the performance development area. A rival team has lodged a formal protest. The FIA must issue a decision.`,
        createdBy: 'ai',
        title: `Cost cap audit — ${top.name}`,
      });
      addScenarioNews(world, 'Budget cap protest filed', `Rival teams demand action after an audit questioned ${top.name}'s spending. The presidency is under pressure from every side.`);
    },
  },
  {
    id: 'title-decider',
    title: 'Title Decider: The Final Round',
    tag: 'Championship',
    summary: 'One race left. Three drivers can win the title depending on your decisions.',
    detail: 'The championship has come down to the last round. Run the race, handle investigations under pressure and protect the integrity of the sport.',
    difficulty: 'Normal',
    apply: (world) => {
      runRounds(world, world.calendar.length - 1);
      const standings = computeStandings(world);
      const top3 = standings.slice(0, 3).map((s) => `${s.name} (${s.points})`).join(', ');
      addScenarioNews(world, 'Title decider set for the final round', `The championship is down to three contenders: ${top3}. The FIA must safeguard a fair fight.`);
      world.reputation = clamp(world.reputation + 4, 0, 100);
      world.publicOpinion = clamp(world.publicOpinion + 4, 0, 100);
    },
  },
  {
    id: 'rookie-crisis',
    title: 'The Rookie Crisis',
    tag: 'Stewards',
    summary: 'A young driver causes three incidents in two races and the media want blood.',
    detail: 'Teams demand a ban. The Medical Department reports high pressure on the rookie. Balance safety, sporting fairness and public confidence.',
    difficulty: 'Hard',
    apply: (world) => {
      runRounds(world, 3);
      const rookie = world.drivers.find((d) => d.rookie && !d.retired) ?? world.drivers[0];
      rookie.penaltyPoints = 9;
      world.publicOpinion = 38;
      world.reputation = 48;
      openCase(world, {
        type: 'dangerous-driving',
        driverIds: [rookie.id],
        description: `${rookie.name} caused contact in the last two rounds and ignored blue flags in practice. The stewards must decide whether the accumulated incidents deserve a suspension.`,
        createdBy: 'ai',
        title: `Dangerous driving review — ${rookie.name}`,
      });
      addScenarioNews(world, 'Rookie under fire', `Media and rival teams call for action against ${rookie.name}. The driver's team accuses the FIA of bias.`);
    },
  },
];

function addScenarioNews(world: World, title: string, body: string): void {
  world.news.unshift({ id: `scn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, year: world.year, round: world.raceIndex + 1, title, body, tone: 'critical' });
}

export function createScenario(id: string, presidentName = 'Adam'): World {
  const scenario = SCENARIOS.find((s) => s.id === id) ?? SCENARIOS[0];
  const world = createWorld({
    mode: 'scenario',
    preset: 'fictional',
    races: 12,
    seed: 4242 + SCENARIOS.indexOf(scenario) * 101,
    presidentName,
    scenarioId: scenario.id,
  });
  scenario.apply(world);
  world.scenarioId = scenario.id;
  return world;
}

export function createCustomWorld(opts: {
  presidentName: string;
  teamCount: number;
  races: number;
  difficulty: number;
  preset: 'fictional' | 'real-inspired';
  championshipName: string;
  seed?: number;
}): World {
  return createWorld({
    mode: 'custom',
    preset: opts.preset,
    teamCount: clamp(opts.teamCount, 6, 10),
    races: clamp(opts.races, 3, 12),
    difficulty: clamp(opts.difficulty, 0, 2),
    presidentName: opts.presidentName,
    championshipName: opts.championshipName || 'Custom Formula 1 Championship',
    seed: opts.seed,
  });
}
