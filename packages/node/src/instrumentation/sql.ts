/** What is sent of a SQL query: its text without the values written in it, and a short name. */

/** How a database writes strings and names: the others follow the standard. */
export type SqlDialect = 'standard' | 'mysql' | 'mssql' | 'clickhouse';

export interface SqlDescription {
  /** The query with each literal replaced by `?`, without comments. */
  text: string;
  /** Its statements and the tables they name, such as `SELECT orders users`. */
  summary: string | undefined;
  /** The first statement, such as `SELECT`. */
  operation: string | undefined;
  /** The table, when it names one alone. */
  collection: string | undefined;
}

const MAX_QUERY_LENGTH = 10_000;
const MAX_SUMMARY_LENGTH = 255;
const MAX_KNOWN_QUERIES = 500;
const MAX_KNOWN_LENGTH = 2000;

const { raw } = String;
const COMMENT = raw`--[^\n]*|/\*[\s\S]*?(?:\*/|$)`;
const ESCAPED = raw`'(?:[^'\\]|\\[\s\S]|'')*(?:'|\\?$)`;
const DOUBLE_ESCAPED = raw`"(?:[^"\\]|\\[\s\S]|"")*(?:"|\\?$)`;
const PLAIN = raw`(?:\b[bBnNxX])?'(?:[^']|'')*(?:'|$)`;
const IN_DOLLARS = raw`(\$(?:[A-Za-z_]\w*)?\$)[\s\S]*?(?:\1|$)`;
const IN_QUOTES = raw`"(?:[^"]|"")*(?:"|$)`;
const IN_BACKTICKS = raw`\x60(?:[^\x60]|\x60\x60)*(?:\x60|$)`;
const IN_BRACKETS = raw`\[[^\]]*(?:\]|$)`;
const NAME = raw`(?:[@#:]*[\p{L}_][\p{L}\p{N}_$@#]*|[$:@]\d+)`;
const NUMBER = raw`(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?\w*`;

function grammar(comment: string, literal: string, name: string): RegExp {
  return new RegExp(`(${comment})|(?:${literal}|${NUMBER})|(?<name>${name}|${NAME})`, 'gu');
}

const GRAMMARS: Readonly<Record<SqlDialect, RegExp>> = {
  standard: grammar(
    COMMENT,
    raw`\b[eE]${ESCAPED}|${PLAIN}|${IN_DOLLARS.replace(raw`\1`, raw`\2`)}`,
    IN_QUOTES,
  ),
  mysql: grammar(raw`${COMMENT}|#[^\n]*`, `${ESCAPED}|${DOUBLE_ESCAPED}`, IN_BACKTICKS),
  mssql: grammar(COMMENT, PLAIN, `${IN_QUOTES}|${IN_BRACKETS}`),
  clickhouse: grammar(COMMENT, ESCAPED, `${IN_QUOTES}|${IN_BACKTICKS}`),
};

const IS_LITERAL_NAME = /^(?:true|false)$/i;
const LISTS = /\bIN \((?:(?:\?|\$\d+)(?:, ?)?)+\)/gi;
const MORE_ROWS = /(\bVALUES (\([^()]*\)))(?:, ?\([^()]*\))+/gi;

function withoutLiterals(sql: string, dialect: SqlDialect): string {
  return sql
    .replace(GRAMMARS[dialect], (match: string, ...rest: unknown[]) => {
      if (rest[0] !== undefined) return ' ';
      const { name } = rest.at(-1) as { name?: string };
      return name === undefined || IS_LITERAL_NAME.test(name) ? '?' : match;
    })
    .replace(/\s+/g, ' ')
    .trim()
    .replace(LISTS, 'IN (?)')
    .replace(MORE_ROWS, '$1');
}

const NESTED_STATEMENTS = new Set(['SELECT', 'INSERT', 'UPDATE', 'DELETE']);
const STATEMENTS = new Set([
  ...NESTED_STATEMENTS,
  ...['MERGE', 'REPLACE', 'CREATE', 'ALTER', 'DROP', 'TRUNCATE', 'CALL', 'EXEC', 'EXECUTE', 'COPY'],
  ...['BEGIN', 'START', 'COMMIT', 'ROLLBACK', 'SAVEPOINT', 'RELEASE', 'SET', 'SHOW', 'USE', 'LOCK'],
  ...['EXPLAIN', 'ANALYZE', 'VACUUM', 'LISTEN', 'NOTIFY', 'DECLARE', 'FETCH', 'CLOSE', 'PRAGMA'],
]);
const BEFORE_TABLE = new Set(['FROM', 'JOIN', 'INTO', 'TABLE']);
const BETWEEN = new Set(['ONLY', 'IF', 'NOT', 'EXISTS', 'LATERAL']);
const AFTER_TABLES = new Set([
  ...['WHERE', 'SET', 'ON', 'VALUES', 'GROUP', 'ORDER', 'LIMIT', 'HAVING', 'UNION', 'RETURNING'],
  ...['USING', 'FOR', 'WINDOW', 'OFFSET', 'EXCEPT', 'INTERSECT'],
]);
/** What an `UPDATE` follows when it is part of another statement. */
const NOT_A_STATEMENT = new Set(['FOR', 'DO', 'ON', 'KEY']);

const ONE_NAME = raw`(?:"[^"]*"|\x60[^\x60]*\x60|\[[^\]]*\]|[\p{L}_@#][\p{L}\p{N}_$@#]*)`;
const WORDS = new RegExp(`${ONE_NAME}(?:\\.${ONE_NAME})*|[(),]`, 'gu');
const SUBQUERY_NAMES = new RegExp(
  `(${ONE_NAME}) ?(?:\\([^()]*\\) ?)?AS (?:(?:NOT )?MATERIALIZED )?\\( ?(?:SELECT|INSERT|UPDATE|DELETE|VALUES|WITH)\\b`,
  'giu',
);

const unquoted = (name: string): string => name.replace(/["\x60[\]]/g, '');

function describe(text: string): Omit<SqlDescription, 'text'> {
  const subqueries = new Set(
    [...text.matchAll(SUBQUERY_NAMES)].map(([, name = '']) => unquoted(name).toUpperCase()),
  );
  const words: string[] = [];
  const tables = new Set<string>();
  /** For each open parenthesis, whether a statement runs directly in it. */
  const levels = [true];
  let operation: string | undefined;
  let before = '';
  let expectsTable = false;
  let inTables = false;
  let isFirst = true;
  for (const [word] of text.matchAll(WORDS)) {
    const upper = word.toUpperCase();
    if (word === '(') {
      levels.push(false);
      expectsTable = false;
    } else if (word === ')') {
      if (levels.length > 1) levels.pop();
    } else if (word === ',') {
      if (inTables && levels.at(-1) === true) expectsTable = true;
    } else if (expectsTable && !BETWEEN.has(upper)) {
      expectsTable = false;
      inTables = true;
      const table = unquoted(word);
      if (!subqueries.has(table.toUpperCase())) {
        tables.add(table);
        words.push(table);
      }
    } else if (
      (isFirst ? STATEMENTS : NESTED_STATEMENTS).has(upper) &&
      !NOT_A_STATEMENT.has(before)
    ) {
      operation ??= upper;
      words.push(upper);
      levels[levels.length - 1] = true;
      inTables = false;
      expectsTable = upper === 'UPDATE';
    } else if (BEFORE_TABLE.has(upper)) {
      expectsTable = levels.at(-1) === true && operation !== undefined;
    } else if (AFTER_TABLES.has(upper)) {
      inTables = false;
    }
    before = upper;
    if (upper !== 'WITH' && upper !== '(') isFirst = false;
  }
  const [table] = tables;
  return {
    summary: words.length === 0 ? undefined : words.join(' ').slice(0, MAX_SUMMARY_LENGTH),
    operation,
    collection: tables.size === 1 ? table : undefined,
  };
}

const known = new Map<string, SqlDescription>();

/** What is sent of `sql`. An app repeats its queries, so the last ones are remembered. */
export function describeSql(sql: string, dialect: SqlDialect): SqlDescription {
  const key = `${dialect}:${sql}`;
  const found = known.get(key);
  if (found !== undefined) return found;
  const text = withoutLiterals(sql.slice(0, MAX_QUERY_LENGTH), dialect).slice(0, MAX_QUERY_LENGTH);
  const description = { text, ...describe(text) };
  if (sql.length <= MAX_KNOWN_LENGTH) {
    if (known.size >= MAX_KNOWN_QUERIES) known.delete(known.keys().next().value ?? '');
    known.set(key, description);
  }
  return description;
}
