/**
 * The schedule of a job as the crontab of its monitor. A monitor reads five fields as crontab(5)
 * does; each scheduler has a language of its own, so a schedule is sent only when both run on the
 * same days of every calendar: a wrong one would report runs as missed.
 */
import type { MonitorConfig } from '@probara/error-core';

/** Whose expression it is: `cron-parser` 4 is what node-schedule reads with. */
export type CronDialect = 'cron' | 'cron-parser' | 'node-cron';

interface Unit {
  low: number;
  high: number;
  names?: readonly string[];
}

const MONTHS =
  'january february march april may june july august september october november december';
const WEEKDAYS = 'sunday monday tuesday wednesday thursday friday saturday';

const SECOND: Unit = { low: 0, high: 59 };
const MINUTE: Unit = { low: 0, high: 59 };
const HOUR: Unit = { low: 0, high: 23 };
const DATE: Unit = { low: 1, high: 31 };
const MONTH: Unit = { low: 1, high: 12, names: MONTHS.split(' ') };
/** Sunday is both ends. */
const WEEKDAY: Unit = { low: 0, high: 7, names: WEEKDAYS.split(' ') };

/** `from`, and each `step` after it up to `to`. */
interface Stretch {
  from: number;
  to: number;
  step: number;
  /** Written with an asterisk. */
  star: boolean;
  /** Written with two ends, an asterisk or a step, not as one value. */
  range: boolean;
}

/** A day counted within its month: the `nth` or last `weekday`, or the last day of all. */
interface Counted {
  weekday?: number;
  nth: number | 'last';
}

type Item = Stretch | Counted;

/** An expression, without its seconds. */
interface Plan {
  minutes: Stretch[];
  hours: Stretch[];
  dates: Item[];
  months: Stretch[];
  weekdays: Item[];
}

interface Day {
  date: number;
  month: number;
  weekday: number;
  /** How many days its month has. */
  monthLength: number;
}

/** Every day there can be: each date of each month, on each day of the week. */
const CALENDAR: readonly Day[] = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31].flatMap(
  (length, index) =>
    (index === 1 ? [28, 29] : [length]).flatMap((monthLength) =>
      Array.from({ length: monthLength * 7 }, (_, slot) => ({
        date: Math.floor(slot / 7) + 1,
        month: index + 1,
        weekday: slot % 7,
        monthLength,
      })),
    ),
);

/** The most days the month of a day can have. */
const longestLength = ({ month, monthLength }: Day): number => (month === 2 ? 29 : monthLength);

const isCounted = (item: Item): item is Counted => 'nth' in item;

const covers = ({ from, to, step }: Stretch, value: number): boolean =>
  value >= from && value <= to && (value - from) % step === 0;

const occurrence = (day: Day): number => Math.ceil(day.date / 7);

function isCountedDay({ weekday, nth }: Counted, day: Day): boolean {
  if (weekday === undefined) return day.date === day.monthLength;
  if (weekday !== day.weekday) return false;
  return nth === 'last' ? day.date + 7 > day.monthLength : nth === occurrence(day);
}

const inDates = ({ dates }: Plan, day: Day): boolean =>
  dates.some((item) => (isCounted(item) ? isCountedDay(item, day) : covers(item, day.date)));

const inWeek = ({ weekdays }: Plan, day: Day): boolean =>
  weekdays.some((item) =>
    isCounted(item)
      ? isCountedDay(item, day)
      : covers(item, day.weekday) || (day.weekday === 0 && covers(item, 7)),
  );

const inMonths = ({ months }: Plan, day: Day): boolean =>
  months.some((item) => covers(item, day.month));

const startsWithStar = ([first]: Item[]): boolean =>
  first !== undefined && !isCounted(first) && first.star;

/** The days a plan runs on, among those of its months. */
type Rule = (plan: Plan) => (day: Day) => boolean;

const bothFields: Rule = (plan) => (day) => inDates(plan, day) && inWeek(plan, day);

/** crontab(5): the days of either field, unless one starts with an asterisk; then those of both. */
const crontabRule: Rule = (plan) =>
  startsWithStar(plan.dates) || startsWithStar(plan.weekdays)
    ? bothFields(plan)
    : (day) => inDates(plan, day) || inWeek(plan, day);

const upTo = (count: number): number[] => Array.from({ length: count }, (_, index) => index);

/**
 * The `cron` library: the days of either field, unless one has all of them; then those of the
 * other.
 */
const cronRule: Rule = (plan) => {
  const everyDate = CALENDAR.every((day) => inDates(plan, day));
  const everyWeekday = CALENDAR.every((day) => inWeek(plan, day));
  if (everyWeekday) return (day) => inDates(plan, day);
  if (everyDate) return (day) => inWeek(plan, day);
  return (day) => inDates(plan, day) || inWeek(plan, day);
};

const valuesIn = (range: Stretch, last: number): number[] =>
  upTo(last + 1).filter((value) => covers(range, value));

/**
 * cron-parser 4, as the `cron` library but that it takes a field for full by how many values it
 * lists, repeated ones too: as many dates as the month has, or 8 days of the week, as Sunday is at
 * both ends. An nth weekday narrows the dates too. In a range the 7 is no Sunday, so `weekdaysIn`
 * says what a range lists.
 */
const cronParserRule =
  (weekdaysIn: (range: Stretch) => number[]): Rule =>
  (plan) => {
    const listed = (items: Item[], valuesOfRange: (range: Stretch) => number[]): number[] =>
      items.flatMap((item) => {
        if (isCounted(item)) return [NaN];
        return item.range ? valuesOfRange(item) : [item.from];
      });
    const dateCount = listed(plan.dates, (range) => valuesIn(range, DATE.high)).length;
    const weekdays = listed(plan.weekdays, weekdaysIn);
    const alone = plan.weekdays.some((item) => !isCounted(item) && !item.range && item.from === 7);
    const counted = plan.weekdays.filter(isCounted);
    const [nth] = counted.flatMap((item) => (item.nth === 'last' ? [] : [item.nth]));
    return (day) => {
      if (nth !== undefined && nth !== occurrence(day)) return false;
      const onDate = inDates(plan, day);
      if (weekdays.length === 8) return onDate;
      const onWeekday =
        weekdays.includes(day.weekday) ||
        (alone && day.weekday === 0) ||
        counted.some((item) => isCountedDay(item, day));
      return dateCount >= longestLength(day) ? onWeekday : onDate || onWeekday;
    };
  };

/** node-schedule takes any cron-parser from 4.2; since 4.7 a range up to 7 has Sunday too. */
const CRON_PARSER_RULES: readonly Rule[] = [
  cronParserRule((range) => valuesIn(range, WEEKDAY.high)),
  cronParserRule((range) => [
    ...(range.to === 7 && range.from > 0 ? [0] : []),
    ...valuesIn(range, WEEKDAY.high),
  ]),
];

/** What sets the language of a scheduler apart. */
interface Language {
  /** Expressions with a name. */
  macros: ReadonlyMap<string, string>;
  /** Reads macros in any case. */
  macrosInAnyCase: boolean;
  /** Reads `monday`, not just `mon`. */
  fullNames: boolean;
  /** Reads `5/10` as from 5 on. */
  openSteps: boolean;
  /** Reads `?`, `L`, `5L` and `5#2` in the fields of days. */
  countedDays: boolean;
  /** What a range that goes down is: nothing it runs unless given. */
  downwards?: (range: Stretch, unit: Unit) => Stretch | undefined;
  /** Those of each version there may be: what they do not run alike is not sent. */
  rules: readonly Rule[];
}

const COMMON_MACROS: readonly [string, string][] = [
  ['@hourly', '0 * * * *'],
  ['@daily', '0 0 * * *'],
  ['@weekly', '0 0 * * 0'],
  ['@monthly', '0 0 1 * *'],
  ['@yearly', '0 0 1 1 *'],
];

const LANGUAGES: Readonly<Record<CronDialect, Language>> = {
  cron: {
    macros: new Map([
      ...COMMON_MACROS,
      ['@minutely', '* * * * *'],
      ['@weekdays', '0 0 * * 1-5'],
      ['@weekends', '0 0 * * 0,6'],
    ]),
    macrosInAnyCase: true,
    fullNames: false,
    openSteps: true,
    countedDays: false,
    rules: [cronRule],
  },
  'cron-parser': {
    macros: new Map(COMMON_MACROS),
    macrosInAnyCase: false,
    fullNames: false,
    openSteps: true,
    countedDays: true,
    rules: CRON_PARSER_RULES,
  },
  'node-cron': {
    macros: new Map([...COMMON_MACROS, ['@midnight', '0 0 * * *'], ['@annually', '0 0 1 1 *']]),
    macrosInAnyCase: true,
    fullNames: true,
    openSteps: false,
    countedDays: false,
    /** It goes on past the end of the field; a crontab only can when that is a Sunday. */
    downwards: (range, unit) =>
      unit === WEEKDAY && range.to === 0 ? { ...range, to: 7 } : undefined,
    rules: [bothFields],
  },
};

const wholeNumber = (text: string): number | undefined =>
  /^\d+$/.test(text) ? Number(text) : undefined;

function readValue(text: string, unit: Unit, { fullNames }: Language): number | undefined {
  const word = text.toLowerCase();
  const named = unit.names?.findIndex(
    (name) => word === name.slice(0, 3) || (fullNames && word === name),
  );
  if (named !== undefined && named >= 0) return named + unit.low;
  const value = wholeNumber(text);
  return value !== undefined && value >= unit.low && value <= unit.high ? value : undefined;
}

function readStretch(text: string, unit: Unit, language: Language): Stretch | undefined {
  const [range = '', stepText, ...extra] = text.split('/');
  const step = stepText === undefined ? 1 : wholeNumber(stepText);
  if (step === undefined || step === 0 || extra.length > 0) return undefined;
  if (range === '*') return { from: unit.low, to: unit.high, step, star: true, range: true };

  const ends = range.split('-').map((end) => readValue(end, unit, language));
  const [from, end] = ends;
  if (from === undefined || ends.length > 2 || ends.includes(undefined)) return undefined;
  if (end === undefined && stepText !== undefined && !language.openSteps) return undefined;
  const to = end ?? (stepText === undefined ? from : unit.high);
  /** Steps from a value to itself: a slip, which node-cron 3 may never run. */
  if (from === end && stepText !== undefined) return undefined;
  const stretch = { from, to, step, star: false, range: ends.length > 1 || stepText !== undefined };
  return from <= to ? stretch : language.downwards?.(stretch, unit);
}

function readCounted(text: string, unit: Unit, language: Language): Counted | undefined {
  if (unit === DATE) return text === 'L' ? { nth: 'last' } : undefined;
  const [, day = '', order = ''] = /^([^#]+?)(L|#[1-5])$/.exec(text) ?? [];
  const weekday = readValue(day, unit, language);
  /** Before 4.3, cron-parser never runs a `7L`. */
  if (weekday === undefined || (weekday === 7 && order === 'L')) return undefined;
  return { weekday: weekday % 7, nth: order === 'L' ? 'last' : Number(order.slice(1)) };
}

/** Each item of a list, when all of them can be read. */
function readList<T>(text: string, read: (item: string) => T | undefined): T[] | undefined {
  const items = text.split(',').map(read);
  return items.includes(undefined) ? undefined : (items as T[]);
}

function readDays(text: string, unit: Unit, language: Language): Item[] | undefined {
  if (!language.countedDays) return readList(text, (item) => readStretch(item, unit, language));
  const items = readList(
    text === '?' ? '*' : text,
    (item) => readStretch(item, unit, language) ?? readCounted(item, unit, language),
  );
  /** `5#2` stands alone. */
  const mixed = text.includes('#') && text.includes(',');
  return mixed ? undefined : items;
}

/** The six fields of an expression, with the macros and the seconds it leaves out filled in. */
function fieldsOf(expression: string, { macros, macrosInAnyCase }: Language): string[] {
  const text = expression.trim();
  const written = macros.get(macrosInAnyCase ? text.toLowerCase() : text) ?? text;
  const fields = written.split(/\s+/);
  return fields.length === 5 ? ['0', ...fields] : fields;
}

function readPlan(fields: string[], language: Language): Plan | undefined {
  if (fields.length !== 6) return undefined;
  const [second = '', minute = '', hour = '', date = '', month = '', weekday = ''] = fields;
  const read = (text: string, unit: Unit): Stretch[] | undefined =>
    readList(text, (item) => readStretch(item, unit, language));
  /** A crontab has no seconds: only a job that runs in one of each minute is one. */
  if (readValue(second, SECOND, language) === undefined) return undefined;
  const minutes = read(minute, MINUTE);
  const hours = read(hour, HOUR);
  const dates = readDays(date, DATE, language);
  const months = read(month, MONTH);
  const weekdays = readDays(weekday, WEEKDAY, language);
  return minutes && hours && dates && months && weekdays
    ? { minutes, hours, dates, months, weekdays }
    : undefined;
}

function printItem(item: Item): string {
  if (isCounted(item)) {
    return `${item.weekday ?? ''}${item.nth === 'last' ? 'L' : `#${String(item.nth)}`}`;
  }
  const { from, to, step, star } = item;
  if (from === to) return String(from);
  const range = star ? '*' : `${String(from)}-${String(to)}`;
  return step === 1 ? range : `${range}/${String(step)}`;
}

const printPlan = ({ minutes, hours, dates, months, weekdays }: Plan): string =>
  [minutes, hours, dates, months, weekdays]
    .map((items: Item[]) => items.map(printItem).join(','))
    .join(' ');

/** The canonical name of a time zone, or of that of the process; none for a fixed offset. */
function timeZoneName(timeZone: unknown): string | undefined {
  try {
    const { timeZone: name } = Intl.DateTimeFormat(undefined, {
      timeZone: (timeZone === null || timeZone === '' ? undefined : timeZone) as string | undefined,
    }).resolvedOptions();
    return /^[+-]/.test(name) ? undefined : name;
  } catch {
    return undefined;
  }
}

/** The schedule and time zone of a monitor that expects the runs of a job, when a crontab can. */
export function cronMonitorConfig(
  expression: string,
  timeZone: unknown,
  dialect: CronDialect,
): MonitorConfig | undefined {
  const language = LANGUAGES[dialect];
  const plan = readPlan(fieldsOf(expression, language), language);
  const timezone = timeZoneName(timeZone);
  if (plan === undefined || timezone === undefined) return undefined;
  const days = CALENDAR.filter((day) => inMonths(plan, day));
  const datesExist = days.some((day) => inDates(plan, day));
  const expected = crontabRule(plan);
  const runAlike = language.rules
    .map((rule) => rule(plan))
    .every((runs) => days.every((day) => runs(day) === expected(day)));
  if (!datesExist || !runAlike) return undefined;
  return { schedule: { type: 'crontab', value: printPlan(plan) }, timezone };
}

const NODE_CRON = LANGUAGES['node-cron'];

/** Before 4.6, node-cron runs a range that goes down from its end up. */
const OLDER_NODE_CRON: Language = {
  ...NODE_CRON,
  downwards: (range) => ({ ...range, from: range.to, to: range.from }),
};

type Values = (items: Stretch[], unit: Unit) => number[];

/** The values of a field, in order. */
const valuesOf: Values = (items, unit) => {
  const days = unit === WEEKDAY ? 7 : unit.high + 1;
  const values = items.flatMap((item) =>
    upTo(unit.high + 1)
      .filter((value) => covers(item, value))
      .map((value) => value % days),
  );
  return upTo(days).filter((value) => values.includes(value));
};

/** Whether an older node-cron, whose `values` those are, runs an expression as 4.6 does. */
function readsLikeOlder(expression: string, values: Values): boolean {
  const fields = fieldsOf(expression, NODE_CRON);
  const plan = readPlan(fields, NODE_CRON);
  /** It makes the first 7 of the days of the week a 0 before it reads them. */
  const older = readPlan(
    fields.map((field, index) => (index === 5 ? field.replace('7', '0') : field)),
    OLDER_NODE_CRON,
  );
  if (plan === undefined || older === undefined) return false;
  const units: [keyof Plan, Unit][] = [
    ['minutes', MINUTE],
    ['hours', HOUR],
    ['dates', DATE],
    ['months', MONTH],
    ['weekdays', WEEKDAY],
  ];
  return units.every(
    ([field, unit]) =>
      String(valuesOf(plan[field] as Stretch[], unit)) ===
      String(values(older[field] as Stretch[], unit)),
  );
}

/** Whether node-cron 4 before 4.6 runs an expression as 4.6 does. */
export const readsLikeNodeCron4 = (expression: string): boolean =>
  readsLikeOlder(expression, valuesOf);

/** node-cron 3 reads one step per field, at its end, as the multiples of it among all its values. */
const multiplesOf: Values = (items, unit) => {
  const last = items.at(-1);
  if (last === undefined || items.slice(0, -1).some(({ step }) => step > 1)) return [];
  const unstepped = items.map((item) => ({ ...item, step: 1 }));
  return valuesOf(unstepped, unit).filter((value) => value % last.step === 0);
};

/** Whether node-cron 3 runs an expression as 4.6 does. */
export const readsLikeNodeCron3 = (expression: string): boolean =>
  readsLikeOlder(expression, multiplesOf);
