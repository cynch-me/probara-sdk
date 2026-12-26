/** What the times in a report say about when its tests ran: warnings of `probara validate`. */

const HOUR_MS = 60 * 60 * 1000;

/** The oldest first: a time counts for the first age it is past. */
const AGES: readonly { ms: number; warning: string }[] = [
  {
    ms: 30 * 24 * HOUR_MS,
    warning: 'over 30 days old: check that the tool writes the time the tests ran',
  },
  { ms: 24 * HOUR_MS, warning: 'over 24 hours old: import a report as soon as the tests end' },
  { ms: HOUR_MS, warning: 'over an hour old: import a report as soon as the tests end' },
];
const FUTURE = 'in the future: check the clock and the time zone of the machine that ran the tests';

/** The time of `value` in epoch ms; `undefined` when it is missing or no date. */
export function timeOf(value: Date | string | number | undefined): number | undefined {
  const time = value === undefined ? NaN : new Date(value).getTime();
  return Number.isNaN(time) ? undefined : time;
}

/** One warning per kind of wrong time; `count` words how many tests have it. */
export function timestampWarnings(
  times: readonly number[],
  now: Date,
  count: (tests: number) => string,
): string[] {
  const found = new Map<string, number>();
  for (const time of times) {
    const age = now.getTime() - time;
    const warning = age < 0 ? FUTURE : AGES.find(({ ms }) => age > ms)?.warning;
    if (warning !== undefined) found.set(warning, (found.get(warning) ?? 0) + 1);
  }
  return [FUTURE, ...AGES.map(({ warning }) => warning)].flatMap((warning) => {
    const tests = found.get(warning);
    return tests === undefined ? [] : [`${count(tests)} with a timestamp ${warning}`];
  });
}
