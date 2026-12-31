/**
 * What the SQL editor offers at the cursor. This reads just enough SQL to know which tables the
 * cursor can see and what kind of word fits there; it works on unfinished queries and never
 * rejects one. No Monaco in here, so it runs under the plain Node tests.
 */
export type CompletionSchema = Record<
  string,
  { columns: { name: string; type: string }[]; values?: { id: string; name: string }[] }
>;

export type CompletionKind = "column" | "table" | "alias" | "keyword" | "function" | "join" | "value";

export interface Completion {
  label: string;
  kind: CompletionKind;
  insertText: string;
  /** Shown next to the label, e.g. the type and table of a column. */
  detail?: string;
  /** Matched against the typed word when it should not be the label. */
  filterText?: string;
  /** The insert text holds a `$0` where the cursor goes. */
  snippet?: boolean;
}

export interface CompletionResult {
  /** Offsets of the text a chosen completion replaces. */
  start: number;
  end: number;
  /** Most relevant first. */
  items: Completion[];
}

type TokenType = "word" | "quoted" | "value" | "symbol";
interface Token {
  type: TokenType;
  /** Upper-cased for a bare word, so it compares to keywords; see `name` for identifiers. */
  text: string;
  name: string;
  start: number;
  end: number;
}
interface Group {
  type: "group";
  items: Item[];
  start: number;
  end: number;
}
type Item = Token | Group;

interface Column {
  name: string;
  type: string;
}
interface Source {
  /** The alias, or the table name without one: what goes before the dot. */
  name: string;
  table: string | null;
  columns: Column[];
}
type Ctes = Map<string, () => Column[]>;

const words = (text: string) => new Set(text.split(" "));

const CLAUSES = words("SELECT FROM JOIN STRAIGHT_JOIN ON USING WHERE GROUP HAVING ORDER LIMIT OFFSET");
const SET_OPERATORS = words("UNION INTERSECT EXCEPT");
// Words that can follow a table and so are never its alias.
const NOT_AN_ALIAS = new Set([
  ...CLAUSES,
  ...SET_OPERATORS,
  ...words("LEFT RIGHT INNER OUTER CROSS NATURAL AS WINDOW FOR USE FORCE IGNORE AND OR"),
]);
// Words that leave an expression unfinished, so an operand comes next.
const EXPECTS_OPERAND = new Set([
  ...CLAUSES,
  ...words("BY AND OR XOR NOT IN LIKE REGEXP RLIKE BETWEEN DISTINCT ALL ANY WHEN THEN ELSE CASE DIV MOD INTERVAL EXISTS"),
]);
// MariaDB's reserved words that could plausibly name a column or a table.
const RESERVED = new Set([
  ...NOT_AN_ALIAS,
  ...EXPECTS_OPERAND,
  ...words("ADD ALTER ASC CHANGE CHAR CHARACTER CHECK COLLATE COLUMN CONDITION CONSTRAINT CREATE CURSOR DATABASE DEC DECIMAL DEFAULT DELETE DESC DESCRIBE DOUBLE DROP EACH EXIT FALSE FETCH FLOAT FOREIGN FULLTEXT GRANT IF INDEX INSERT INT INTEGER INTO IS KEY KEYS KILL LEAVE LINES LOAD LOCK LONG LOOP MATCH NULL NUMERIC OUT OVER PARTITION PRIMARY PROCEDURE RANGE READ REAL RECURSIVE REFERENCES RELEASE RENAME REPEAT REPLACE REQUIRE RETURN REVOKE ROWS SCHEMA SEPARATOR SET SHOW SIGNAL SQL STARTING TABLE TERMINATED TO TRIGGER TRUE UNIQUE UNLOCK UNSIGNED UPDATE USAGE VALUES WHILE WITH WRITE"),
]);

const FUNCTIONS = "COUNT SUM AVG MIN MAX ROUND IF IFNULL COALESCE NULLIF CONCAT GROUP_CONCAT SUBSTRING LEFT RIGHT LENGTH LOWER UPPER TRIM REPLACE CAST YEAR MONTH DAY DATE DATEDIFF TIMESTAMPDIFF DATE_FORMAT ABS FLOOR CEIL GREATEST LEAST ROW_NUMBER RANK DENSE_RANK LAG LEAD".split(" ");
const NO_ARGUMENTS = words("ROW_NUMBER RANK DENSE_RANK");

const AFTER_TABLE = ["JOIN", "LEFT JOIN", "RIGHT JOIN", "INNER JOIN", "CROSS JOIN", "WHERE", "GROUP BY", "ORDER BY", "LIMIT", "AS", "UNION", "UNION ALL"];
const OPERATORS = ["AND", "OR", "IN", "NOT IN", "LIKE", "NOT LIKE", "BETWEEN", "IS NULL", "IS NOT NULL"];
const AFTER_EXPRESSION: Record<string, string[]> = {
  SELECT: ["AS", "FROM", "OVER"],
  ON: ["JOIN", "LEFT JOIN", "RIGHT JOIN", "INNER JOIN", "WHERE", "GROUP BY", "ORDER BY", "LIMIT"],
  WHERE: ["GROUP BY", "ORDER BY", "LIMIT", "UNION", "UNION ALL"],
  GROUP: ["HAVING", "ORDER BY", "LIMIT", "UNION", "UNION ALL"],
  HAVING: ["ORDER BY", "LIMIT", "UNION", "UNION ALL"],
  ORDER: ["DESC", "ASC", "LIMIT"],
};
// Words that only ever finish one that came before.
const CONTINUATIONS: Record<string, string[]> = {
  GROUP: ["BY"],
  ORDER: ["BY"],
  PARTITION: ["BY"],
  LEFT: ["JOIN"],
  RIGHT: ["JOIN"],
  INNER: ["JOIN"],
  CROSS: ["JOIN"],
  OUTER: ["JOIN"],
  NATURAL: ["JOIN"],
  IS: ["NULL", "NOT NULL"],
  UNION: ["ALL", "SELECT"],
  INTERSECT: ["SELECT"],
  EXCEPT: ["SELECT"],
};

// The tables most queries start from, ahead of the other hundred or so.
const COMMON_TABLES = ["results", "persons", "competitions", "events", "countries", "continents", "ranks_single", "ranks_average", "result_attempts", "round_types", "formats", "championships"];

function tokenize(sql: string): { tokens: Token[]; blocked: [number, number][] } {
  const tokens: Token[] = [];
  // Comments and strings: nothing is offered inside them.
  const blocked: [number, number][] = [];
  const pattern =
    /(--(?=\s|$)[^\n]*|#[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|('(?:[^'\\]|\\[\s\S]|'')*(?:'|$)|"(?:[^"\\]|\\[\s\S]|"")*(?:"|$))|(`[^`]*(?:`|$))|([:@]\w+|\d+(?:\.\d+)?(?!\w))|([\p{L}\p{N}_$]+)|([<>!]=|<>|\|\||&&|[^\s])/gu;
  for (const match of sql.matchAll(pattern)) {
    const [text, comment, string, quoted, value, word] = match;
    const start = match.index;
    const end = start + text.length;
    if (comment || string) blocked.push([start, end]);
    if (comment) continue;
    tokens.push({
      type: word ? "word" : quoted ? "quoted" : string || value ? "value" : "symbol",
      text: word ? text.toUpperCase() : text,
      name: quoted ? text.replaceAll("`", "") : text,
      start,
      end,
    });
  }
  return { tokens, blocked };
}

/** Marks a word written straight after a dot as a name: `events.format`, `x.order`. */
function nameDottedWords(tokens: Token[]) {
  tokens.forEach((token, i) => {
    const previous = tokens[i - 1];
    if (token.type === "word" && previous?.text === "." && previous.end === token.start) {
      token.type = "quoted";
    }
  });
}

function nest(tokens: Token[], end: number): Group {
  const open: number[] = [];
  const closed = new Set<number>();
  tokens.forEach((token, i) => {
    if (token.text === "(") open.push(i);
    if (token.text === ")" && open.length) closed.add(open.pop()!);
  });
  const root: Group = { type: "group", items: [], start: 0, end };
  const stack = [root];
  tokens.forEach((token, i) => {
    const group = stack[stack.length - 1];
    if (token.text === "(") {
      // An unclosed `COUNT(` must not swallow the FROM that follows it. An unclosed subquery is
      // still being written and does run to the end.
      if (!closed.has(i) && !is(tokens[i + 1], "SELECT", "WITH")) return;
      const inner: Group = { type: "group", items: [], start: token.start, end };
      group.items.push(inner);
      stack.push(inner);
    } else if (token.text === ")") {
      if (stack.length > 1) stack.pop()!.end = token.end;
    } else {
      group.items.push(token);
    }
  });
  return root;
}

function is(item: Item | undefined, ...keywords: string[]): boolean {
  return item?.type === "word" && keywords.includes(item.text);
}
const isSymbol = (item: Item | undefined, text: string) =>
  item?.type === "symbol" && item.text === text;
const isQuery = (group: Group) => is(group.items[0], "SELECT", "WITH");

function isName(item: Item | undefined): item is Token {
  return item?.type === "quoted" || (item?.type === "word" && !RESERVED.has(item.text));
}
function isAlias(item: Item | undefined): item is Token {
  return item?.type === "quoted" || (item?.type === "word" && !NOT_AN_ALIAS.has(item.text));
}

function splitOn(items: Item[], separates: (item: Item) => boolean): Item[][] {
  const parts: Item[][] = [[]];
  for (const item of items) {
    if (separates(item)) parts.push([]);
    else parts[parts.length - 1].push(item);
  }
  return parts;
}

class Reader {
  private schema: CompletionSchema;
  private tables: Map<string, string>;

  constructor(schema: CompletionSchema) {
    this.schema = schema;
    this.tables = new Map(Object.keys(schema).map((name) => [name.toLowerCase(), name]));
  }

  /** The CTEs a query defines on top of the visible ones, and the items after its WITH. */
  ctes(items: Item[], visible: Ctes): { ctes: Ctes; body: Item[]; definitions: Set<Item> } {
    const ctes: Ctes = new Map(visible);
    const definitions = new Set<Item>();
    if (!is(items[0], "WITH")) return { ctes, body: items, definitions };
    let i = is(items[1], "RECURSIVE") ? 2 : 1;
    while (i < items.length && !is(items[i], "SELECT")) {
      const name = items[i];
      if (name.type !== "group" && isName(name)) {
        let at = i + 1;
        const list = items[at]?.type === "group" ? (items[at++] as Group) : null;
        const query = items[at + 1];
        if (is(items[at], "AS") && query?.type === "group") {
          definitions.add(query);
          let known: Column[] | null = null;
          ctes.set(name.name.toLowerCase(), () => {
            if (known) return known;
            // A recursive CTE reads itself: it finds this empty list instead of looping.
            known = [];
            const columns = this.output(query, ctes);
            known = list
              ? list.items.filter(isName).map((c, n) => ({ name: c.name, type: columns[n]?.type ?? "" }))
              : columns;
            return known;
          });
          i = at + 1;
        }
      }
      i++;
    }
    return { ctes, body: items.slice(i), definitions };
  }

  /** The tables one SELECT reads. */
  sources(items: Item[], ctes: Ctes): Source[] {
    const sources: Source[] = [];
    let expected = false;
    let inFrom = false;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.type === "word" && CLAUSES.has(item.text)) {
        expected = is(item, "FROM", "JOIN", "STRAIGHT_JOIN");
        inFrom = expected;
        continue;
      }
      if (inFrom && isSymbol(item, ",")) {
        expected = true;
        continue;
      }
      if (!expected) continue;
      expected = false;
      let table: string | null = null;
      let columns: Column[];
      if (item.type === "group") {
        if (!isQuery(item)) {
          sources.push(...this.sources([{ ...item, type: "word", text: "FROM", name: "" }, ...item.items], ctes));
          continue;
        }
        columns = this.output(item, ctes);
      } else if (isName(item)) {
        let name = item;
        const qualified = items[i + 2];
        if (isSymbol(items[i + 1], ".") && isName(qualified)) {
          name = qualified;
          i += 2;
        }
        table = name.name;
        const known = this.tables.get(table.toLowerCase());
        columns = ctes.get(table.toLowerCase())?.() ?? (known ? this.schema[known].columns : []);
        table = known ?? table;
      } else continue;
      if (is(items[i + 1], "AS")) i++;
      const alias = items[i + 1];
      if (isAlias(alias)) i++;
      const name = isAlias(alias) ? alias.name : table;
      if (name) sources.push({ name, table, columns });
    }
    return sources;
  }

  /** The columns a subquery or a CTE hands to the query around it. */
  output(query: Group, visible: Ctes): Column[] {
    const { ctes, body } = this.ctes(query.items, visible);
    const [first] = splitOn(body, (item) => item.type === "word" && SET_OPERATORS.has(item.text));
    return this.selected(first, this.sources(first, ctes));
  }

  selected(items: Item[], sources: Source[]): Column[] {
    if (!is(items[0], "SELECT")) return [];
    const from = items.findIndex((item, i) => i > 0 && item.type === "word" && CLAUSES.has(item.text));
    const list = items.slice(1, from < 0 ? undefined : from).filter((item) => !is(item, "DISTINCT", "ALL"));
    return splitOn(list, (item) => isSymbol(item, ",")).flatMap((part): Column[] => {
      const last = part[part.length - 1];
      const owner = isSymbol(part[part.length - 2], ".") ? part[part.length - 3] : undefined;
      if (isSymbol(last, "*")) {
        if (part.length === 1) return sources.flatMap((s) => s.columns);
        return owner && isName(owner) ? (find(sources, owner.name)?.columns ?? []) : [];
      }
      if (!isName(last)) return [];
      const plain = part.length === 1 || (part.length === 3 && owner !== undefined);
      const from = owner && isName(owner) ? [find(sources, owner.name)] : sources;
      const column = plain
        ? from.flatMap((s) => s?.columns ?? []).find((c) => same(c.name, last.name))
        : undefined;
      return [{ name: last.name, type: column?.type ?? "" }];
    });
  }
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const find = (sources: Source[], name: string) => sources.find((s) => same(s.name, name));

const quote = (name: string) =>
  /^[A-Za-z_]\w*$/.test(name) && !RESERVED.has(name.toUpperCase()) ? name : `\`${name}\``;

function singular(table: string): string {
  if (table.endsWith("ies")) return table.slice(0, -3) + "y";
  return table.replace(/s$/, "");
}

/** The columns two tables join on, judging by the export's naming. Best guess first. */
function joinColumns(a: Source, b: Source): [string, string][] {
  const has = (source: Source, name: string) => source.columns.some((c) => c.name === name);
  const pairs: [string, string][] = [];
  const reference = (from: Source, to: Source, add: (own: string, other: string) => void) => {
    if (!to.table) return;
    const prefix = singular(to.table);
    // `person_id` holds a WCA ID, not the numeric `persons.id`.
    const key = to.table === "persons" && has(to, "wca_id") ? "wca_id" : "id";
    if (has(from, `${prefix}_id`) && has(to, key)) add(`${prefix}_id`, key);
    if (has(from, `${prefix}_iso2`) && has(to, "iso2")) add(`${prefix}_iso2`, "iso2");
  };
  reference(a, b, (own, other) => pairs.push([own, other]));
  reference(b, a, (own, other) => pairs.push([other, own]));
  for (const { name } of a.columns) {
    if (name.endsWith("_id") && has(b, name)) pairs.push([name, name]);
  }
  return pairs;
}

function columnItems(sources: Source[]): Completion[] {
  const owners = new Map<string, number>();
  for (const source of sources) {
    for (const name of new Set(source.columns.map((c) => c.name.toLowerCase()))) {
      owners.set(name, (owners.get(name) ?? 0) + 1);
    }
  }
  return sources.flatMap((source) =>
    source.columns.map(({ name, type }): Completion => {
      const detail = [type, source.name].filter(Boolean).join(" · ");
      if (owners.get(name.toLowerCase()) === 1) {
        return { label: name, kind: "column", insertText: quote(name), detail };
      }
      // A bare name would be ambiguous, so write whose column it is. Typing either part finds it.
      const label = `${source.name}.${name}`;
      return { label, kind: "column", insertText: `${quote(source.name)}.${quote(name)}`, filterText: `${name} ${label}`, detail };
    })
  );
}

/** The IDs that fit after `event_id =`, `events.id IN (` and the like. */
function lookupValues(before: Token[], sources: Source[], schema: CompletionSchema): Completion[] {
  let at = before.length - 1;
  if (isSymbol(before[at], "(") || isSymbol(before[at], ",")) {
    // Back over the values already listed, to the IN that opened the list.
    while (isSymbol(before[at], ",") && before[at - 1]?.type === "value") at -= 2;
    if (!isSymbol(before[at], "(") || !is(before[at - 1], "IN")) return [];
    at -= 2;
    if (is(before[at], "NOT")) at--;
  } else if (["=", "!=", "<>"].some((operator) => isSymbol(before[at], operator))) {
    at--;
  } else return [];

  const column = before[at];
  if (!isName(column)) return [];
  const owner = isSymbol(before[at - 1], ".") ? before[at - 2] : undefined;
  const table = Object.keys(schema).find((name) => {
    if (!schema[name].values) return false;
    if (same(column.name, `${singular(name)}_id`)) return true;
    if (!same(column.name, "id")) return false;
    const owners = owner
      ? [find(sources, owner.name)]
      : sources.filter((s) => s.columns.some((c) => same(c.name, "id")));
    return owners.length === 1 && owners[0]?.table === name;
  });
  return (table ? schema[table].values! : []).map(({ id, name }) => ({
    label: id,
    kind: "value",
    insertText: `'${id}'`,
    detail: name,
    // So that typing "pyra" or "blind" finds the event too.
    filterText: `${id} ${name}`,
  }));
}

const keywordItems = (keywords: string[]): Completion[] =>
  keywords.map((label) => ({ label, kind: "keyword", insertText: label }));

const functionItems: Completion[] = FUNCTIONS.map((name) => ({
  label: name,
  kind: "function",
  insertText: NO_ARGUMENTS.has(name) ? `${name}()` : `${name}($0)`,
  detail: "function",
  snippet: !NO_ARGUMENTS.has(name),
}));

export function complete(sql: string, offset: number, schema: CompletionSchema): CompletionResult {
  const none: CompletionResult = { start: offset, end: offset, items: [] };
  const { tokens: all, blocked } = tokenize(sql);
  const inside = blocked.find(([start, end]) => {
    // The end of a closed string is outside it; the end of a line comment is not.
    const open = /^(--|#)/.test(sql.slice(start, end)) ||
      (end === sql.length && !/^(['"])[\s\S]*\1$|^\/\*[\s\S]*\*\/$/.test(sql.slice(start, end)));
    return offset > start && (offset < end || (open && offset === end));
  });
  const string = inside && all.find((t) => t.start === inside[0]);
  // Only a value's ID or name can be completed in a string, and those are plain words.
  if (inside && (!string || !/^[\w -]*$/.test(sql.slice(string.start + 1, offset)))) return none;

  nameDottedWords(all);
  const from = all.filter((t) => t.text === ";" && t.end <= offset).pop()?.end ?? 0;
  const to = all.find((t) => t.text === ";" && t.start >= offset)?.start ?? sql.length;
  let tokens = all.filter((t) => t.start >= from && t.end <= to);

  // The word being typed says nothing yet: left in, `FROM results WH` would alias results as WH.
  const current = tokens.find((t) => t.type !== "symbol" && t.start < offset && t.end >= offset);
  // An event ID can start like a number: `event_id = 33`.
  const number = current?.type === "value" && /^\d/.test(current.text);
  if (current?.type === "value" && !number && !string) return none;
  tokens = tokens.filter((t) => t !== current);
  const range = {
    start: current?.start ?? offset,
    end: current && sql[current.start] === "`" ? current.end : offset,
  };
  const result = (items: Completion[]): CompletionResult => ({
    ...range,
    items: sql[range.start] === "`"
      ? items
          .filter((i) => i.kind === "column" || i.kind === "table")
          .map((i) => ({ ...i, insertText: i.insertText.includes("`") || i.insertText.includes(".") ? i.insertText : `\`${i.insertText}\``, filterText: `\`${i.filterText ?? i.label}` }))
      : items,
  });

  const before = tokens.filter((t) => t.end <= range.start);
  const previous = before[before.length - 1];
  const reader = new Reader(schema);

  const tableItems = (ctes: Ctes, joined: Source[] = []): Completion[] => {
    const rank = (table: string) => {
      const source = { name: table, table, columns: schema[table].columns };
      const common = COMMON_TABLES.indexOf(table);
      const related = joined.some((s) => joinColumns(s, source).length > 0);
      return (joined.length && !related ? 1000 : 0) + (common < 0 ? COMMON_TABLES.length : common);
    };
    const ranked = Object.keys(schema).map((table) => ({ table, rank: rank(table) }));
    ranked.sort((a, b) => a.rank - b.rank || a.table.localeCompare(b.table));
    return [
      ...[...ctes.keys()].map((name): Completion => ({ label: name, kind: "table", insertText: quote(name), detail: "WITH" })),
      ...ranked.map(({ table }): Completion => ({ label: table, kind: "table", insertText: quote(table), detail: "table" })),
    ];
  };

  if ((string || number) && !previous) return none;
  if (!previous) return result(keywordItems(["SELECT", "WITH", "DESCRIBE"]));
  if (is(before[0], "DESC", "DESCRIBE")) return string || number ? none : result(before.length === 1 ? tableItems(new Map()) : []);

  // Walk in from the outermost query to the cursor, collecting what each level makes visible.
  let group = nest(tokens, to + 1);
  let ctes: Ctes = new Map();
  let sources: Source[] = [];
  let outer: Source[] = [];
  let clause = "";
  let branch: Item[] = [];
  let parentWord: Item | undefined;
  for (;;) {
    let definitions = new Set<Item>();
    if (isQuery(group) || clause === "") {
      const read = reader.ctes(group.items, ctes);
      ({ ctes, definitions } = read);
      const separator = read.body.filter(
        (item) => item.type === "word" && SET_OPERATORS.has(item.text) && item.end <= range.start
      ).pop();
      const start = separator ? read.body.indexOf(separator) + 1 : 0;
      const rest = read.body.slice(start);
      const end = rest.findIndex((item) => item.type === "word" && SET_OPERATORS.has(item.text));
      branch = end < 0 ? rest : rest.slice(0, end);
      sources = reader.sources(branch, ctes);
      const last = branch.filter(
        (item): item is Token => item.type === "word" && CLAUSES.has(item.text) && item.end <= range.start
      ).pop();
      clause = last?.text ?? "START";
    }
    const index = group.items.findIndex(
      (item) => item.type === "group" && item.start < range.start && range.start < item.end
    );
    if (index < 0) break;
    const inner = group.items[index] as Group;
    parentWord = group.items[index - 1];
    if (isQuery(inner)) {
      // A subquery in an expression can use the outer tables; one in FROM or WITH cannot.
      const correlated = !definitions.has(inner) && !["FROM", "JOIN", "STRAIGHT_JOIN"].includes(clause);
      outer = correlated ? [...sources, ...outer] : [];
    }
    group = inner;
  }

  const values = lookupValues(before, sources, schema);
  if (string) {
    const quoteMark = sql[string.start];
    const end = offset + /^\w*/.exec(sql.slice(offset))![0].length;
    const close = sql[end] === quoteMark ? "" : quoteMark;
    return {
      start: string.start + 1,
      end,
      items: values.map((item) => ({ ...item, insertText: item.label + close })),
    };
  }
  if (number) return result(values);

  if (isSymbol(previous, ".")) {
    const owner = before[before.length - 2];
    if (!owner || owner.type === "value" || owner.type === "symbol") return none;
    const source = find(sources, owner.name) ?? find(outer, owner.name);
    // Before the FROM is written the table itself can still be named: `SELECT results.`
    const table = Object.keys(schema).find((name) => same(name, owner.name));
    const columns = source?.columns ?? (table ? schema[table].columns : []);
    return result(
      columns.map(({ name, type }) => ({ label: name, kind: "column", insertText: quote(name), detail: type }))
    );
  }

  const opening = isSymbol(previous, "(");
  if (is(previous, "AS")) return none;
  if (is(previous, "LEFT", "RIGHT") && clause === "SELECT") return none;
  if (previous.type === "word" && CONTINUATIONS[previous.text]) {
    return result(keywordItems(CONTINUATIONS[previous.text]));
  }
  if (is(previous, "NOT") && is(before[before.length - 2], "IS")) return result(keywordItems(["NULL"]));

  if (clause === "START") {
    // Between CTEs, or right after the last one.
    if (opening) return result(keywordItems(["SELECT", "WITH"]));
    return result(isSymbol(previous, ")") ? keywordItems(["SELECT"]) : []);
  }
  if (clause === "LIMIT") return result(previous.type === "value" ? keywordItems(["OFFSET"]) : []);
  if (clause === "OFFSET") return none;

  if (clause === "USING") {
    if (opening || isSymbol(previous, ",")) {
      const joined = sources[sources.length - 1];
      const others = sources.slice(0, -1);
      return result(
        (joined?.columns ?? [])
          .filter((c) => others.some((s) => s.columns.some((o) => same(o.name, c.name))))
          .map(({ name, type }) => ({ label: name, kind: "column", insertText: quote(name), detail: type }))
      );
    }
    return result(keywordItems(AFTER_EXPRESSION.ON));
  }

  if (["FROM", "JOIN", "STRAIGHT_JOIN"].includes(clause)) {
    if (opening) return result([...keywordItems(["SELECT"]), ...tableItems(ctes)]);
    if (is(previous, "FROM", "JOIN", "STRAIGHT_JOIN") || isSymbol(previous, ",")) {
      // The table to be joined is not written yet, so every source is one to join with.
      return result(tableItems(ctes, clause === "FROM" ? [] : sources));
    }
    return result(keywordItems(clause === "FROM" ? AFTER_TABLE : ["ON", "USING", ...AFTER_TABLE]));
  }

  const starCompletes = isSymbol(previous, "*") &&
    (() => {
      const owner = before[before.length - 2];
      return is(owner, "SELECT", "DISTINCT") || [",", ".", "("].some((s) => isSymbol(owner, s));
    })();
  const expectsOperand = previous.type === "symbol"
    ? !isSymbol(previous, ")") && !starCompletes
    : previous.type === "word" && EXPECTS_OPERAND.has(previous.text);

  if (!expectsOperand) {
    const cases = before.filter((t) => is(t, "CASE")).length > before.filter((t) => is(t, "END")).length;
    const next = AFTER_EXPRESSION[clause] ?? [];
    return result(keywordItems([
      ...(cases ? ["WHEN", "THEN", "ELSE", "END"] : []),
      ...(clause === "SELECT" || clause === "GROUP" || clause === "ORDER" ? [...next, ...OPERATORS] : [...OPERATORS, ...next]),
    ]));
  }

  // In a join condition the other side is far more likely a column.
  const items: Completion[] = clause === "ON" ? [] : [...values];
  if (is(previous, "ON") || (clause === "ON" && is(previous, "AND"))) {
    // The join being written is the last source named before the cursor.
    const written = reader.sources(branch.filter((item) => item.end <= range.start), ctes);
    const joined = written[written.length - 1];
    for (const other of written.slice(0, -1)) {
      for (const [own, theirs] of joinColumns(joined, other)) {
        const text = `${quote(joined.name)}.${quote(own)} = ${quote(other.name)}.${quote(theirs)}`;
        items.push({ label: text, kind: "join", insertText: text, detail: "join" });
      }
    }
  }
  if (opening && is(parentWord, "OVER")) items.push(...keywordItems(["PARTITION BY", "ORDER BY"]));
  if (opening && is(parentWord, "IN", "EXISTS", "ANY", "ALL")) items.push(...keywordItems(["SELECT"]));

  if (["GROUP", "ORDER", "HAVING"].includes(clause)) {
    // Only names the SELECT list makes up: a plain column is already among the tables' own.
    const known = new Set(sources.flatMap((s) => s.columns.map((c) => c.name.toLowerCase())));
    for (const { name } of reader.selected(branch, sources)) {
      if (!known.has(name.toLowerCase())) {
        items.push({ label: name, kind: "alias", insertText: quote(name), detail: "SELECT" });
      }
    }
  }
  if (sources.length || outer.length) {
    items.push(...columnItems(sources));
    const visible = [...sources, ...outer.filter((s) => !find(sources, s.name))];
    if (visible.length > 1) {
      items.push(...visible.map((s): Completion => ({ label: s.name, kind: "alias", insertText: quote(s.name), detail: s.table && s.table !== s.name ? s.table : "table" })));
    }
  } else {
    // No FROM yet: every column once, with where it comes from.
    const tables = new Map<string, string[]>();
    for (const [table, { columns }] of Object.entries(schema)) {
      for (const { name } of columns) tables.set(name, [...(tables.get(name) ?? []), table]);
    }
    for (const [name, owners] of tables) {
      const detail = owners.length === 1 ? owners[0] : `${owners.length} tables`;
      items.push({ label: name, kind: "column", insertText: quote(name), detail });
    }
  }
  if (clause === "ON") items.push(...values);
  items.push(...functionItems);
  items.push(...keywordItems([
    ...(is(previous, "SELECT") ? ["DISTINCT"] : []),
    "CASE",
    ...(clause === "SELECT" ? [] : ["NOT", "EXISTS"]),
    "NULL",
  ]));
  return result(items);
}
