import { describe, expect, it } from 'vitest';
import {
  cronMonitorConfig,
  readsLikeNodeCron3,
  readsLikeNodeCron4,
  type CronDialect,
} from './cron-schedule.js';

const crontabOf = (expression: string, dialect: CronDialect) =>
  cronMonitorConfig(expression, 'UTC', dialect)?.schedule;

describe('node-cron expressions as a monitor schedule', () => {
  it.each([
    ['* * * * *', '* * * * *'],
    ['0 30 9 * * 1-5', '30 9 * * 1-5'],
    ['0 9 * jan,Jul mon-fri', '0 9 * 1,7 1-5'],
    ['0 9 * * sunday', '0 9 * * 0'],
    ['0 9 */2 * 1', '0 9 */2 * 1'],
    ['@daily', '0 0 * * *'],
    ['@Weekly', '0 0 * * 0'],
    ['@annually', '0 0 1 1 *'],
    ['@midnight', '0 0 * * *'],
    ['0 9 * january,JULY MONDAY-friday', '0 9 * 1,7 1-5'],
    ['*/15 * * * *', '*/15 * * * *'],
    ['0 9 * * sat-sun', '0 9 * * 6-7'],
    ['0 9 * * fri-sun', '0 9 * * 5-7'],
    ['0 9 * * sun-tue', '0 9 * * 0-2'],
    ['0 9 * * 5-0', '0 9 * * 5-7'],
    ['0 9 * * 5-0/2', '0 9 * * 5-7/2'],
    ['0 9 * * 1-3,sat-sun', '0 9 * * 1-3,6-7'],
    ['0 9 1-31 * 0-7', '0 9 1-31 * 0-7'],
  ])('sends %s as %s', (expression, crontab) => {
    expect(cronMonitorConfig(expression, 'Europe/Vienna', 'node-cron')).toEqual({
      schedule: { type: 'crontab', value: crontab },
      timezone: 'Europe/Vienna',
    });
  });

  it.each([
    '* * * * * *',
    '*/10 * * * * *',
    '0 9 1 * 1',
    '0 9 L * *',
    '0 9 ? * 1',
    '0 9 * * 1#2',
    '* * * *',
    '0 9 * foo *',
    '0 9 * * tue-mon',
    '0 22-2 * * *',
    '31 9 13-13/3 * *',
    '5-5/2 9 * * *',
    '5/10 * * * *',
    '0 9 * nov-feb *',
    '0 9 32 * *',
    '0 9 * * 8',
    '@reboot',
    '@weekdays',
    'constructor',
    '0 9 * * su',
  ])('sends no schedule for %s', (expression) => {
    expect(cronMonitorConfig(expression, 'UTC', 'node-cron')).toBeUndefined();
  });
});

describe('cron expressions as a monitor schedule', () => {
  it.each([
    ['0 9 1,15 * mon', '0 9 1,15 * 1'],
    ['0 9 1-7 * MON', '0 9 1-7 * 1'],
    ['0 9 1-31 * sun-sat', '0 9 1-31 * 0-6'],
    ['0 9 15 * sun-fri', '0 9 15 * 0-5'],
    ['0 0 1 */3 *', '0 0 1 */3 *'],
    ['@weekdays', '0 0 * * 1-5'],
    ['5/10 9 * 12/7 *', '5-59/10 9 * 12 *'],
  ])('sends %s as %s', (expression, crontab) => {
    expect(crontabOf(expression, 'cron')).toEqual({ type: 'crontab', value: crontab });
  });

  it.each([
    '0 9 */2 * 1',
    '0 9 1-31 * 1',
    '0 9 15 * 0-6',
    '0 9 * * sat-sun',
    '0 9 * * 5-0',
    '0 9 * * sunday',
    '0 9 * january *',
    '@annually',
    '0 9 L * *',
    '0 9 * * 5#2',
  ])('sends no schedule for %s', (expression) => {
    expect(crontabOf(expression, 'cron')).toBeUndefined();
  });
});

describe('node-schedule (cron-parser) expressions as a monitor schedule', () => {
  it.each([
    ['0 9 * * 2-6/2', '0 9 * * 2-6/2'],
    ['0 9 1 * mon,fri', '0 9 1 * 1,5'],
    ['0 9 15 * 0,5-6', '0 9 15 * 0,5-6'],
    ['0 9 * * 5,6,7', '0 9 * * 5,6,7'],
    ['0 9 1-30 * *', '0 9 1-30 * *'],
    ['@yearly', '0 0 1 1 *'],
    ['0 9 L * *', '0 9 L * *'],
    ['0 9 1,L * *', '0 9 1,L * *'],
    ['0 9 * * 5L', '0 9 * * 5L'],
    ['0 9 * * FRI#2', '0 9 * * 5#2'],
    ['0 9 L * 1-5', '0 9 L * 1-5'],
    ['0 9 ? * 1', '0 9 * * 1'],
    ['0 9 */2 * 0-7', '0 9 */2 * 0-7'],
  ])('sends %s as %s', (expression, crontab) => {
    expect(crontabOf(expression, 'cron-parser')).toEqual({ type: 'crontab', value: crontab });
  });

  it.each([
    '0 9 */2 * 1',
    '0 9 1-29 * 1',
    '0 9 15 * 0-7',
    '0 9 15 * 1-7',
    '0 9 * * 2-7/2',
    '0 9 15 * 1-6,7-7',
    '0 9 15 * 1,2,3,4,5,6,7-7',
    '0 9 15 * 5-7',
    '0 9 * * 1-7',
    '0 9 * * 5/1',
    '0 9 * * 7L',
    '0 9 * * monday',
    '@annually',
    '0 9 LW * *',
    '0 9 15W * *',
    '0 9 * * L',
    '0 9 * * 5#6',
    '0 9 * * 5#2,1',
    '0 9 15 * 5#2',
    '0 9 L * */2',
  ])('sends no schedule for %s', (expression) => {
    expect(crontabOf(expression, 'cron-parser')).toBeUndefined();
  });
});

describe('every dialect', () => {
  const dialects: CronDialect[] = ['node-cron', 'cron', 'cron-parser'];

  it.each(dialects)('refuses a day of month none of the months have, with %s', (dialect) => {
    expect(crontabOf('0 9 31 2,4 *', dialect)).toBeUndefined();
    expect(crontabOf('0 9 31 feb,apr *', dialect)).toBeUndefined();
    expect(crontabOf('0 9 31 2,3 *', dialect)).toEqual({ type: 'crontab', value: '0 9 31 2,3 *' });
    expect(crontabOf('0 9 29 2 *', dialect)).toEqual({ type: 'crontab', value: '0 9 29 2 *' });
  });

  it.each(dialects)('drops a fixed seconds field, with %s', (dialect) => {
    expect(cronMonitorConfig('59 0 9 * * *', 'UTC', dialect)).toEqual({
      schedule: { type: 'crontab', value: '0 9 * * *' },
      timezone: 'UTC',
    });
  });

  it('refuses a fixed UTC offset or an unknown time zone, and names the canonical zone', () => {
    expect(cronMonitorConfig('* * * * *', 'GMT+5', 'cron')).toBeUndefined();
    expect(cronMonitorConfig('* * * * *', '+02:00', 'cron')).toBeUndefined();
    expect(cronMonitorConfig('* * * * *', 'Not/AZone', 'cron')).toBeUndefined();
    expect(cronMonitorConfig('* * * * *', 'europe/vienna', 'cron')?.timezone).toBe('Europe/Vienna');
  });

  it('uses the time zone of the process without one', () => {
    expect(cronMonitorConfig('* * * * *', undefined, 'cron')?.timezone).toBe(
      Intl.DateTimeFormat().resolvedOptions().timeZone,
    );
  });
});

describe('node-cron versions', () => {
  it('flags what node-cron before 4.6 reads differently', () => {
    expect(readsLikeNodeCron4('0 9 * * 1-5')).toBe(true);
    expect(readsLikeNodeCron4('0 9 * * 6-7')).toBe(false);
    expect(readsLikeNodeCron4('0 9 * * sat-sun')).toBe(false);
    expect(readsLikeNodeCron4('5/10 * * * *')).toBe(false);
  });

  it('flags the steps node-cron 3 reads from zero', () => {
    expect(readsLikeNodeCron3('*/15 * * * *')).toBe(true);
    expect(readsLikeNodeCron3('0 9 */2 * *')).toBe(false);
    expect(readsLikeNodeCron3('0 9 2-30/2 * *')).toBe(true);
    expect(readsLikeNodeCron3('0 */2 * * * *')).toBe(true);
  });
});
