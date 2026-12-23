/**
 * The crontab sent for an expression runs when the installed library runs the expression, for every
 * run of a leap year.
 */
import { createRequire } from 'node:module';
import { CronTime } from 'cron';
import { createTask } from 'node-cron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cronMonitorConfig, type CronDialect } from './cron-schedule.js';

const load = createRequire(import.meta.url);
/** The one node-schedule reads with. */
const { parseExpression } = createRequire(load.resolve('node-schedule'))('cron-parser') as {
  parseExpression: (
    expression: string,
    options: { utc: true; currentDate: Date },
  ) => { next: () => { getTime: () => number } };
};

const START = Date.UTC(2028, 0, 1);
const END = Date.UTC(2029, 0, 1);
const MINUTE = 60_000;

/** The runs of the year, from what gives the one after a time. */
function runsUntilEnd(next: (from: number) => number): number[] {
  const runs: number[] = [];
  for (let at = next(START - 1); at < END; at = next(at)) runs.push(at);
  return runs;
}

const LIBRARIES: Readonly<Record<CronDialect, (expression: string, expected: number) => number[]>> =
  {
    cron: (expression) => {
      const time = new CronTime(expression, 'UTC');
      return runsUntilEnd((from) => time.getNextDateFrom(new Date(from), 'UTC').toMillis());
    },
    'cron-parser': (expression) => {
      const runs = parseExpression(expression, { utc: true, currentDate: new Date(START - 1) });
      return runsUntilEnd(() => runs.next().getTime());
    },
    'node-cron': (expression, expected) =>
      createTask(expression, () => undefined, { timezone: 'UTC' })
        .getNextRuns(expected + 1)
        .map((run) => run.getTime())
        .filter((run) => run < END),
  };

/** The values of a crontab field without names, up to `high`. */
const valuesOf = (field: string, low: number, high: number): number[] =>
  field.split(',').flatMap((item) => {
    const [range = '', step = '1'] = item.split('/');
    const [from = low, to = range === '*' ? high : from] =
      range === '*' ? [] : range.split('-').map(Number);
    return Array.from({ length: high + 1 }, (_, value) => value).filter(
      (value) => value >= from && value <= to && (value - from) % Number(step) === 0,
    );
  });

/** The runs of a crontab as crontab(5) tells them, with the `L`, `5L` and `5#2` of Probara. */
function crontabRuns(crontab: string): number[] {
  const [minute = '', hour = '', date = '', month = '', weekday = ''] = crontab.split(' ');
  const [minutes, hours] = [valuesOf(minute, 0, 59), valuesOf(hour, 0, 23)];
  const months = valuesOf(month, 1, 12);
  const both = date.startsWith('*') || weekday.startsWith('*');
  const runs: number[] = [];
  for (let day = START; day < END; day += 24 * 60 * MINUTE) {
    const at = new Date(day);
    const [today, week] = [at.getUTCDate(), at.getUTCDay()];
    const last = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 0)).getUTCDate();
    const onDate = date
      .split(',')
      .some((item) => (item === 'L' ? today === last : valuesOf(item, 1, 31).includes(today)));
    const onWeekday = weekday.split(',').some((item) => {
      if (item.endsWith('L')) return week === Number(item.slice(0, -1)) && today + 7 > last;
      const [of = '', nth] = item.split('#');
      if (nth !== undefined) return week === Number(of) && Math.ceil(today / 7) === Number(nth);
      return valuesOf(item, 0, 7).some((value) => value % 7 === week);
    });
    if (!months.includes(at.getUTCMonth() + 1)) continue;
    if (!(both ? onDate && onWeekday : onDate || onWeekday)) continue;
    for (const h of hours) for (const m of minutes) runs.push(day + (h * 60 + m) * MINUTE);
  }
  return runs;
}

/** The first runs of `some` that `others` lacks. */
const onlyIn = (some: number[], others: number[]): string[] => {
  const known = new Set(others);
  return some
    .filter((run) => !known.has(run))
    .slice(0, 3)
    .map((run) => new Date(run).toUTCString());
};

const ALL: readonly CronDialect[] = ['cron', 'cron-parser', 'node-cron'];

/** Each expression, with whose runs a crontab can tell. */
const EXPRESSIONS: readonly [expression: string, sent: string][] = [
  ['*/20 7-9/2 1 * *', 'cron cron-parser node-cron'],
  ['0 9 * * 1-5', 'cron cron-parser node-cron'],
  ['30 9 * * mon,fri', 'cron cron-parser node-cron'],
  ['0 9 * * 0', 'cron cron-parser node-cron'],
  ['0 9 * * 7', 'cron cron-parser node-cron'],
  ['0 9 * * 7-7', 'cron node-cron'],
  ['0 9 * * 5-7', 'cron node-cron'],
  ['0 9 * * 1-7', 'cron node-cron'],
  ['0 9 * * 0-7', 'cron cron-parser node-cron'],
  ['0 9 15 * *', 'cron cron-parser node-cron'],
  ['0 9 1,15 * 1', 'cron cron-parser'],
  ['0 9 15 * 1-6,7-7', ''],
  ['0 9 15 * 1,2,3,4,5,6,7-7', ''],
  ['0 9 15 * 1,2,3,4,5,6,7', 'cron-parser'],
  ['0 9 15 * 1-6,7', 'cron-parser'],
  ['0 9 15 * 0-7', ''],
  ['0 9 15 * 1-7', ''],
  ['0 9 15 * 0-6', 'cron-parser'],
  ['0 9 15 * 0,1-7', ''],
  ['0 9 15 * 5-7', 'cron'],
  ['0 9 15 * 6-7,1', 'cron'],
  ['0 9 15 * 6,7', 'cron cron-parser'],
  ['0 9 15 * 0,0,1,2', 'cron cron-parser'],
  ['0 9 */2 * 1', 'node-cron'],
  ['0 9 */2 * *', 'cron cron-parser node-cron'],
  ['0 9 1-31 * 1', ''],
  ['0 9 1-30 * 1', 'cron'],
  ['0 9 1-29 2 1', 'cron'],
  ['0 9 1-15,15-31 * 1', ''],
  ['0 9 15 * */2', 'node-cron'],
  ['0 9 * */3 *', 'cron cron-parser node-cron'],
  ['0 9 31 1-6 *', 'cron cron-parser node-cron'],
  ['0 9 * * 2-7/2', 'cron node-cron'],
  ['0 9 * * 5/1', 'cron'],
  ['0 9 L * *', 'cron-parser'],
  ['0 9 1,L * *', 'cron-parser'],
  ['0 9 L * 1', 'cron-parser'],
  ['0 9 * * 5L', 'cron-parser'],
  ['0 9 * * 7L', ''],
  ['0 9 * * 5#2', 'cron-parser'],
  ['0 9 * * 7#1', 'cron-parser'],
  ['0 9 15 * 5#2', ''],
  ['0 9 ? * 1', 'cron-parser'],
  ['0 9 13 * ?', 'cron-parser'],
  ['0 9 29 2 *', 'cron cron-parser node-cron'],
  ['0 9 1 1 0', 'cron cron-parser'],
  ['@weekly', 'cron cron-parser node-cron'],
  ['@monthly', 'cron cron-parser node-cron'],
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: START - 1 });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a crontab sent for the expression of a library', () => {
  it.each(EXPRESSIONS)('runs when the library does, for %s', (expression, sent) => {
    const crontabs = ALL.flatMap((dialect) => {
      const schedule = cronMonitorConfig(expression, 'UTC', dialect)?.schedule;
      return schedule?.type === 'crontab' ? [[dialect, schedule.value] as const] : [];
    });
    expect(crontabs.map(([dialect]) => dialect).join(' ')).toBe(sent);
    for (const [dialect, crontab] of crontabs) {
      const sends = crontabRuns(crontab);
      const runs = LIBRARIES[dialect](expression, sends.length);
      expect(runs.length).toBeGreaterThan(0);
      expect([dialect, onlyIn(sends, runs), onlyIn(runs, sends)]).toEqual([dialect, [], []]);
    }
  });
});
