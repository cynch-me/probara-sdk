/**
 * The monitor schedule of a cron library's expression: five crontab fields and a time zone, only
 * when the monitor reads the expression as the library runs it. Monitors read the day fields as
 * standard cron does: when either one starts with `*`, a day must match both; otherwise either.
 */
import type { MonitorConfig } from '@probara/error-core';

/** The parser of a library: `node-cron`, `cron`, or `cron-parser` (behind `node-schedule`). */
export type CronDialect = 'node-cron' | 'cron' | 'cron-parser';

const SHARED_NICKNAMES: Readonly<Record<string, string>> = {
  '@yearly': '0 0 1 1 *',
  '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0',
  '@daily': '0 0 * * *',
  '@hourly': '0 * * * *',
};

const NICKNAMES_OF: Readonly<Record<CronDialect, Readonly<Record<string, string>>>> = {
  'node-cron': { ...SHARED_NICKNAMES, '@annually': '0 0 1 1 *', '@midnight': '0 0 * * *' },
  cron: {
    ...SHARED_NICKNAMES,
    '@minutely': '* * * * *',
    '@weekdays': '0 0 * * 1-5',
    '@weekends': '0 0 * * 0,6',
  },
  'cron-parser': SHARED_NICKNAMES,
};

const MONTH_NAMES = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];
const WEEKDAY_NAMES = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];
const LONGEST_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const FIELD_CHARACTERS = /^[\d*,/a-z#-]+$/i;
const LAST_OR_NTH_DAY = /^(?:L|[0-7](?:L|#[1-5]))$/;
const CRON_PARSER_DAY_OF_MONTH_TOKEN = /^L$/;
const CRON_PARSER_DAY_OF_WEEK_TOKEN = /^[0-7](?:L|#[1-5])$/;
const OFFSET_TIME_ZONE = /^(?:utc|gmt)?[+-]/i;

interface DaySet {
  days: Set<number>;
  /** How many values cron-parser counts, duplicates, `L` and `#` days included. */
  listed: number;
  /** A weekday range ending on 7 that cron-parser starts with a Sunday it does not list. */
  extraSunday: boolean;
}

function readDays(field: string, first: number, last: number): DaySet | undefined {
  const days = new Set<number>();
  let listed = 0;
  let endsOnSeven = false;
  for (const part of field.split(',')) {
    if (LAST_OR_NTH_DAY.test(part)) {
      listed += 1;
      continue;
    }
    const match = /^(?:(\*)|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (match === null) return undefined;
    const [, star, from, to, step] = match;
    const low = star === undefined ? Number(from) : first;
    const high =
      star !== undefined || (step !== undefined && to === undefined) ? last : Number(to ?? from);
    const stride = step === undefined ? 1 : Number(step);
    if (stride === 0 || low < first || high > last || low > high) return undefined;
    if (last === 7 && high === 7 && low !== 0 && (to !== undefined || step !== undefined)) {
      listed += 1;
      endsOnSeven = true;
    }
    for (let day = low; day <= high; day += stride) {
      days.add(last === 7 && day === 7 ? 0 : day);
      listed += 1;
    }
  }
  return { days, listed, extraSunday: endsOnSeven && !days.has(0) };
}

function withNumbers(
  field: string,
  names: readonly string[],
  base: number,
  dialect: CronDialect,
): string {
  return field.replace(/[a-z]+/gi, (word) => {
    const lower = word.toLowerCase();
    const index = names.findIndex(
      (name) => name.slice(0, 3) === lower || (dialect === 'node-cron' && name === lower),
    );
    return index === -1 ? word : String(index + base);
  });
}

function sundayRangesAsSeven(field: string): string {
  return field
    .split(',')
    .map((part) => {
      const range = /^(\d+)-0(?!\d)/.exec(part);
      return range === null || Number(range[1]) === 0
        ? part
        : `${range[1] ?? ''}-7${part.slice(range[0].length)}`;
    })
    .join(',');
}

function hasUnreadableToken(field: string, allowed: RegExp | undefined): boolean {
  return field.split(',').some((part) => /[a-z#]/i.test(part) && allowed?.test(part) !== true);
}

function hasBackwardRange(field: string): boolean {
  return field.split(',').some((part) => {
    const range = /^(\d+)-(\d+)/.exec(part);
    return range !== null && Number(range[1]) > Number(range[2]);
  });
}

function hasSteppedSingleValue(field: string): boolean {
  return field.split(',').some((part) => {
    const range = /^(\d+)-(\d+)\//.exec(part);
    return range !== null && range[1] !== undefined && Number(range[1]) === Number(range[2]);
  });
}

function cronParserMatchesDays(
  dayOfMonth: string,
  dayOfWeek: string,
  monthDays: DaySet,
  weekdays: DaySet,
  monitorNeedsBoth: boolean,
): boolean {
  const nthWeekday = dayOfWeek.includes('#');
  if (weekdays.extraSunday || (nthWeekday && (dayOfMonth !== '*' || dayOfWeek.includes(',')))) {
    return false;
  }
  if (dayOfWeek === '*') return true;
  if (dayOfMonth === '*') return weekdays.listed !== 8 || weekdays.days.size === 7;
  return !monitorNeedsBoth && monthDays.listed < 29 && weekdays.listed !== 8;
}

function matchesDaysAlike(dayOfMonth: string, dayOfWeek: string, dialect: CronDialect): boolean {
  const monthDays = readDays(dayOfMonth, 1, 31);
  const weekdays = readDays(dayOfWeek, 0, 7);
  if (monthDays === undefined || weekdays === undefined) return false;
  const monitorNeedsBoth = dayOfMonth.startsWith('*') || dayOfWeek.startsWith('*');
  if (dialect === 'cron-parser') {
    return cronParserMatchesDays(dayOfMonth, dayOfWeek, monthDays, weekdays, monitorNeedsBoth);
  }
  const everyMonthDay = monthDays.days.size === 31;
  const everyWeekday = weekdays.days.size === 7;
  if (everyMonthDay && everyWeekday) return true;
  const libraryNeedsBoth = dialect === 'node-cron' || everyMonthDay || everyWeekday;
  return libraryNeedsBoth === monitorNeedsBoth;
}

function someMonthHasDay(dayOfMonth: string, month: string): boolean {
  const days = readDays(dayOfMonth, 1, 31)?.days;
  const months = readDays(month, 1, 12)?.days;
  if (days === undefined || months === undefined) return false;
  if (days.size === 0) return true;
  const longest = Math.max(...[...months].map((value) => LONGEST_MONTH[value - 1] ?? 0));
  return Math.min(...days) <= longest;
}

function canonicalTimeZone(timezone: string | undefined): string | undefined {
  if (timezone !== undefined && OFFSET_TIME_ZONE.test(timezone)) return undefined;
  try {
    const resolved = new Intl.DateTimeFormat('en-US', { timeZone: timezone }).resolvedOptions()
      .timeZone;
    return resolved === '' || resolved === 'Etc/Unknown' ? undefined : resolved;
  } catch {
    return undefined;
  }
}

/**
 * The monitor config of `expression` in `dialect`: its crontab and time zone (the process's
 * without one); `undefined` when a monitor would read it otherwise than the library runs it.
 */
export function cronMonitorConfig(
  expression: string,
  timezone: unknown,
  dialect: CronDialect,
): MonitorConfig | undefined {
  const trimmed = expression.trim();
  const nicknames = NICKNAMES_OF[dialect];
  const nickname = trimmed.toLowerCase();
  const fields = (
    Object.hasOwn(nicknames, nickname) ? (nicknames[nickname] ?? trimmed) : trimmed
  ).split(/\s+/);
  if (fields.length === 6 && /^\d+$/.test(fields[0] ?? '')) fields.shift();
  if (fields.length !== 5 || !fields.every((field) => FIELD_CHARACTERS.test(field)))
    return undefined;
  const [minute = '', hour = '', dayOfMonth = '', monthNames = '', weekdayNames = ''] = fields;
  const month = withNumbers(monthNames, MONTH_NAMES, 1, dialect);
  const namedWeekdays = withNumbers(weekdayNames, WEEKDAY_NAMES, 0, dialect);
  const dayOfWeek = dialect === 'node-cron' ? sundayRangesAsSeven(namedWeekdays) : namedWeekdays;
  const crontab = [minute, hour, dayOfMonth, month, dayOfWeek];
  const tokens =
    dialect === 'cron-parser'
      ? [
          undefined,
          undefined,
          CRON_PARSER_DAY_OF_MONTH_TOKEN,
          undefined,
          CRON_PARSER_DAY_OF_WEEK_TOKEN,
        ]
      : [];
  const unreadable = crontab.some(
    (field, index) =>
      hasUnreadableToken(field, tokens[index]) ||
      hasBackwardRange(field) ||
      hasSteppedSingleValue(field),
  );
  if (unreadable) return undefined;
  if (!matchesDaysAlike(dayOfMonth, dayOfWeek, dialect)) return undefined;
  if (!someMonthHasDay(dayOfMonth, month)) return undefined;
  const zone = canonicalTimeZone(
    typeof timezone === 'string' && timezone !== '' ? timezone : undefined,
  );
  if (zone === undefined) return undefined;
  return { schedule: { type: 'crontab', value: crontab.join(' ') }, timezone: zone };
}

/**
 * Whether node-cron before 4.6 runs `expression` as 4.6 does: it reads a weekday 7 as 0, swaps a
 * backward range, and starts a step without a range at its value.
 */
export function readsLikeNodeCron4(expression: string): boolean {
  const fields = expression.trim().split(/\s+/);
  const weekday = fields.at(-1) ?? '';
  const weekdayRangeOnSunday =
    weekday.includes('-') && (weekday.includes('7') || /-(?:0|sun)/i.test(weekday));
  const bareStep = fields.some((field) =>
    field.split(',').some((part) => /^[a-z\d]+\//i.test(part)),
  );
  return !weekdayRangeOnSunday && !bareStep;
}

const NODE_CRON_3_FIELD_START = [0, 0, 1, 1, 0];

/** Whether node-cron 3 runs `expression` as 4.6 does: it keeps only the multiples of a step. */
export function readsLikeNodeCron3(expression: string): boolean {
  if (!readsLikeNodeCron4(expression)) return false;
  const fields = expression.trim().split(/\s+/);
  const starts = fields.length === 6 ? [0, ...NODE_CRON_3_FIELD_START] : NODE_CRON_3_FIELD_START;
  return fields.every((field, index) => {
    if (!field.includes('/')) return true;
    const stepped = /^(?:\*|(\d+)-\d+)\/(\d+)$/.exec(field);
    if (stepped === null) return false;
    const start = stepped[1] === undefined ? (starts[index] ?? 0) : Number(stepped[1]);
    return start % Number(stepped[2]) === 0;
  });
}
