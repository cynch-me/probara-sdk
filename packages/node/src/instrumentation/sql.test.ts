/** What is sent of the text of a SQL query: never a value written in it. */
import { describe, expect, it } from 'vitest';
import { describeSql, type SqlDialect } from './sql.js';

const text = (sql: string, dialect: SqlDialect = 'standard') => describeSql(sql, dialect).text;
const summary = (sql: string, dialect: SqlDialect = 'standard') =>
  describeSql(sql, dialect).summary;

describe('the text of a query', () => {
  it.each<[SqlDialect, string, string]>([
    [
      'standard',
      "SELECT * FROM users WHERE email = 'a@b.co' AND age > 42.5 AND ok = TRUE",
      'SELECT * FROM users WHERE email = ? AND age > ? AND ok = ?',
    ],
    ['standard', "SELECT 'it''s', '', E'a\\'b secret', col1", 'SELECT ?, ?, ?, col1'],
    ['standard', "SELECT 'C:\\', secret_column, 'x'", 'SELECT ?, secret_column, ?'],
    ['standard', 'SELECT $body$ it is secret $body$, $$x$$', 'SELECT ?, ?'],
    [
      'standard',
      'SELECT "Name", $1::int FROM "T2" WHERE a = $12',
      'SELECT "Name", $1::int FROM "T2" WHERE a = $12',
    ],
    ['standard', "SELECT 0xFF, 1e10, .5, -3, x'1F', N'secret'", 'SELECT ?, ?, ?, -?, ?, ?'],
    ['standard', 'SELECT 1 -- token abc\n/* secret */ FROM t', 'SELECT ? FROM t'],
    ['standard', "SELECT 'never closed secret", 'SELECT ?'],
    ['standard', 'SELECT 1 /* never closed secret', 'SELECT ?'],
    [
      'standard',
      "SELECT * FROM t WHERE tag #> '{a}' AND id = 5#7",
      'SELECT * FROM t WHERE tag #> ? AND id = ?#?',
    ],
    ['mysql', 'SELECT "secret \\" more", `a b` FROM t # secret', 'SELECT ?, `a b` FROM t'],
    ['mysql', "SELECT 'a\\' secret' FROM t", 'SELECT ? FROM t'],
    ['clickhouse', "SELECT 'a\\' secret', \"col\", `d` FROM t", 'SELECT ?, "col", `d` FROM t'],
    [
      'mssql',
      "SELECT TOP 5 [first name] FROM #tmp WHERE a = @p1 AND b = N'x'",
      'SELECT TOP ? [first name] FROM #tmp WHERE a = @p1 AND b = ?',
    ],
  ])('%s: %s', (dialect, sql, expected) => {
    expect(text(sql, dialect)).toBe(expected);
  });

  it('is the same for any number of values', () => {
    expect(text('SELECT * FROM t WHERE id IN (1, 2,3)')).toBe('SELECT * FROM t WHERE id IN (?)');
    expect(text('SELECT * FROM t WHERE id IN ($1, $2)')).toBe('SELECT * FROM t WHERE id IN (?)');
    expect(text("INSERT INTO t (a, b) VALUES (1, 'x'), (2, 'y')")).toBe(
      'INSERT INTO t (a, b) VALUES (?, ?)',
    );
  });

  it('takes a time in proportion to the query, and cuts a long one', () => {
    const started = performance.now();
    const long = describeSql(`SELECT ${"'a''b', ".repeat(50_000)}`, 'standard').text;
    describeSql(`SELECT ${'('.repeat(50_000)}`, 'standard');
    describeSql(`IN (${'?, '.repeat(9000)}`, 'standard');
    expect(performance.now() - started).toBeLessThan(1000);
    expect(long.length).toBeLessThanOrEqual(10_000);
  });
});

describe('the summary of a query', () => {
  it.each([
    ['select * from users where id = 1', 'SELECT users'],
    [
      'SELECT * FROM "public"."Orders" o JOIN users u ON u.id = o.user',
      'SELECT public.Orders users',
    ],
    ['SELECT * FROM a x, b', 'SELECT a b'],
    ['INSERT INTO totals SELECT sum(n) FROM orders', 'INSERT totals SELECT orders'],
    ['INSERT INTO t (a, b) VALUES (1, 2) ON CONFLICT DO UPDATE SET a = 1', 'INSERT t'],
    ['UPDATE t SET a = 1, b = 2 WHERE c = 3', 'UPDATE t'],
    ['DELETE FROM t WHERE a = 1', 'DELETE t'],
    ['SELECT id FROM jobs FOR UPDATE SKIP LOCKED', 'SELECT jobs'],
    ['SELECT extract(year FROM created) FROM t', 'SELECT t'],
    ['WITH recent AS (SELECT * FROM orders) SELECT * FROM recent', 'SELECT orders SELECT'],
    ['CREATE TABLE IF NOT EXISTS t (id int)', 'CREATE t'],
    ['BEGIN', 'BEGIN'],
    ['  /* app */ commit', 'COMMIT'],
  ])('%s', (sql, expected) => {
    expect(summary(sql)).toBe(expected);
  });

  it('is missing for what is not a statement', () => {
    expect(describeSql('hunter2', 'standard')).toMatchObject({
      summary: undefined,
      operation: undefined,
    });
  });

  it('names the table of a query with one alone', () => {
    expect(describeSql('select 1 from users', 'standard')).toMatchObject({
      operation: 'SELECT',
      collection: 'users',
    });
    expect(describeSql('select 1 from a join b on true', 'standard').collection).toBeUndefined();
  });
});
