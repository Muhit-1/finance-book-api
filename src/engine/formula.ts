// The formula language of the table engine. Pure TypeScript, no dependencies,
// no `eval`: our own tokenizer, parser and evaluator, a whitelist of functions
// and hard limits. engine.spec.ts runs it against the table of cases in formula-cases.ts.
//
// Columns are written by name: {Subtotal} for this row, Costs[Total] for a whole
// column of another table. Errors are plain words, never #REF!.

export class FormulaError extends Error {}
const fail = (message: string): never => {
  throw new FormulaError(message);
};

export const MAX_FORMULA_LENGTH = 2000;
const MAX_DEPTH = 40;

export type Scalar = number | string | boolean | null;
export type Value = Scalar | Scalar[];

export type Ast =
  | { t: 'num'; v: number; pure: true }
  | { t: 'str'; v: string; pure: true }
  | { t: 'bool'; v: boolean; pure: true }
  | { t: 'neg'; a: Ast; pure: boolean }
  | { t: 'field'; name: string; pure: false }
  | { t: 'tref'; table: string; name: string; pure: true }
  | { t: 'bin'; op: string; a: Ast; b: Ast; pure: boolean }
  | { t: 'call'; name: string; args: Ast[]; pure: boolean };

/* ------------------------------------------------------------------ tokenizer */

type Token =
  | { k: 'num'; v: number }
  | { k: 'str'; v: string }
  | { k: 'field'; v: string }
  | { k: 'id'; v: string }
  | { k: 'tref'; table: string; v: string }
  | { k: 'op'; v: string };

function tokenize(src: string): Token[] {
  if (src.length > MAX_FORMULA_LENGTH) fail(`A formula can be up to ${MAX_FORMULA_LENGTH} characters.`);
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === '{') {
      const j = src.indexOf('}', i);
      if (j < 0) fail('A column name is missing its closing }.');
      const name = src.slice(i + 1, j).trim();
      if (!name) fail('A column name between { } is empty.');
      out.push({ k: 'field', v: name });
      i = j + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let s = '';
      for (;;) {
        if (j >= src.length) fail('A piece of text is missing its closing quote.');
        if (src[j] === '"') {
          if (src[j + 1] === '"') {
            s += '"';
            j += 2;
            continue;
          }
          break;
        }
        s += src[j++];
      }
      out.push({ k: 'str', v: s });
      i = j + 1;
      continue;
    }
    if (c === "'") {
      const j = src.indexOf("'", i + 1);
      if (j < 0 || src[j + 1] !== '[') fail("A table name in ' ' must be followed by [column].");
      const k = src.indexOf(']', j);
      if (k < 0) fail('A table reference is missing its closing ].');
      out.push({ k: 'tref', table: src.slice(i + 1, j), v: src.slice(j + 2, k).trim() });
      i = k + 1;
      continue;
    }
    if (/[0-9.]/.test(c)) {
      const m = /^(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?/.exec(src.slice(i));
      if (!m) fail(`A number looks wrong near “${src.slice(i, i + 6)}”.`);
      out.push({ k: 'num', v: parseFloat((m as RegExpExecArray)[0]) });
      i += (m as RegExpExecArray)[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const word = (/^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i)) as RegExpExecArray)[0];
      i += word.length;
      if (src[i] === '[') {
        const k = src.indexOf(']', i);
        if (k < 0) fail('A table reference is missing its closing ].');
        out.push({ k: 'tref', table: word, v: src.slice(i + 1, k).trim() });
        i = k + 1;
      } else out.push({ k: 'id', v: word });
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === '<>' || two === '<=' || two === '>=') {
      out.push({ k: 'op', v: two });
      i += 2;
      continue;
    }
    if ('+-*/^(),=<>&%'.includes(c)) {
      out.push({ k: 'op', v: c });
      i++;
      continue;
    }
    fail(`I don’t understand “${c}”.`);
  }
  return out;
}

/* ------------------------------------------------------------------ parser */

const parseCache = new Map<string, Ast>();

export function parseFormula(src: string): Ast {
  const hit = parseCache.get(src);
  if (hit) return hit;
  const t = tokenize(src);
  if (!t.length) fail('Type a formula first.');
  let p = 0;
  let depth = 0;
  const peek = () => t[p];
  const eatOp = (v: string) => {
    const x = t[p];
    if (x && x.k === 'op' && x.v === v) {
      p++;
      return true;
    }
    return false;
  };
  const bin = (op: string, a: Ast, b: Ast): Ast => ({ t: 'bin', op, a, b, pure: a.pure && b.pure });

  function cmp(): Ast {
    let a = cat();
    const x = peek();
    if (x && x.k === 'op' && ['=', '<>', '<', '>', '<=', '>='].includes(x.v)) {
      p++;
      a = bin(x.v, a, cat());
    }
    return a;
  }
  function cat(): Ast {
    let a = add();
    while (eatOp('&')) a = bin('&', a, add());
    return a;
  }
  function add(): Ast {
    let a = mul();
    for (;;) {
      if (eatOp('+')) a = bin('+', a, mul());
      else if (eatOp('-')) a = bin('-', a, mul());
      else return a;
    }
  }
  function mul(): Ast {
    let a = pow();
    for (;;) {
      if (eatOp('*')) a = bin('*', a, pow());
      else if (eatOp('/')) a = bin('/', a, pow());
      else return a;
    }
  }
  function pow(): Ast {
    const a = un();
    return eatOp('^') ? bin('^', a, pow()) : a;
  }
  function un(): Ast {
    if (eatOp('-')) {
      const a = un();
      return { t: 'neg', a, pure: a.pure };
    }
    if (eatOp('+')) return un();
    return postfix();
  }
  function postfix(): Ast {
    let a = prim();
    while (eatOp('%')) a = bin('/', a, { t: 'num', v: 100, pure: true });
    return a;
  }
  function prim(): Ast {
    if (++depth > MAX_DEPTH) fail('This formula is nested too deeply.');
    try {
      const x = t[p++];
      if (!x) return fail('The formula ends too early.');
      if (x.k === 'num') return { t: 'num', v: x.v, pure: true };
      if (x.k === 'str') return { t: 'str', v: x.v, pure: true };
      if (x.k === 'field') return { t: 'field', name: x.v, pure: false };
      if (x.k === 'tref') return { t: 'tref', table: x.table, name: x.v, pure: true };
      if (x.k === 'id') {
        if (eatOp('(')) {
          const args: Ast[] = [];
          if (!eatOp(')')) {
            do args.push(cmp());
            while (eatOp(','));
            if (!eatOp(')')) fail('A bracket is missing: )');
          }
          return { t: 'call', name: x.v.toUpperCase(), args, pure: args.every((q) => q.pure) };
        }
        if (/^true$/i.test(x.v)) return { t: 'bool', v: true, pure: true };
        if (/^false$/i.test(x.v)) return { t: 'bool', v: false, pure: true };
        return fail(`“${x.v}” is not a column or a function. Put column names in { }.`);
      }
      if (x.k === 'op' && x.v === '(') {
        const a = cmp();
        if (!eatOp(')')) fail('A bracket is missing: )');
        return a;
      }
      return fail(`Unexpected “${x.v}”.`);
    } finally {
      depth--;
    }
  }
  const ast = cmp();
  if (p < t.length) {
    const x = t[p];
    fail(`There is something extra after the formula: “${'v' in x ? x.v : ''}”.`);
  }
  if (parseCache.size > 500) parseCache.clear();
  parseCache.set(src, ast);
  return ast;
}

/** What a formula refers to, for dependency checks and renames. */
export function formulaRefs(src: string): { fields: string[]; tables: { table: string; field: string }[] } {
  const fields = new Set<string>();
  const tables = new Map<string, { table: string; field: string }>();
  const walk = (n: Ast): void => {
    if (n.t === 'field') fields.add(n.name);
    else if (n.t === 'tref') tables.set(n.table + '\u0000' + n.name, { table: n.table, field: n.name });
    else if (n.t === 'neg') walk(n.a);
    else if (n.t === 'bin') {
      walk(n.a);
      walk(n.b);
    } else if (n.t === 'call') n.args.forEach(walk);
  };
  walk(parseFormula(src));
  return { fields: [...fields], tables: [...tables.values()] };
}

/** Rewrites a formula after a column or table was renamed (names are case-insensitive). */
export function renameInFormula(src: string, change: { field?: { table: string | null; from: string; to: string }; table?: { from: string; to: string } }, ownTable: string): string {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const quoteTable = (n: string) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(n) ? n : `'${n}'`);
  let out = src;
  if (change.field) {
    const { table, from, to } = change.field;
    if (table === null || same(table, ownTable)) out = out.replace(/\{([^}]*)\}/g, (m, n: string) => (same(n.trim(), from) ? `{${to}}` : m));
    out = out.replace(/(?:'([^']+)'|([A-Za-z_][A-Za-z0-9_]*))\[([^\]]*)\]/g, (m, q: string | undefined, w: string | undefined, f: string) => {
      const tn = q ?? (w as string);
      return same(tn, table ?? ownTable) && same(f.trim(), from) ? `${quoteTable(tn)}[${to}]` : m;
    });
  }
  if (change.table) {
    const { from, to } = change.table;
    out = out.replace(/(?:'([^']+)'|([A-Za-z_][A-Za-z0-9_]*))\[([^\]]*)\]/g, (m, q: string | undefined, w: string | undefined, f: string) => (same(q ?? (w as string), from) ? `${quoteTable(to)}[${f}]` : m));
  }
  return out;
}

/* ------------------------------------------------------------------ values */

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const isIso = (v: unknown): v is string => typeof v === 'string' && ISO.test(v);
const clean = (n: number) => Math.round((n + Number.EPSILON) * 1e8) / 1e8;
export const roundCents = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const isBlank = (v: unknown) => v === null || v === undefined || v === '';

function toNumber(v: Value | undefined): number {
  if (Array.isArray(v)) return fail('A whole column can only go inside a function such as SUM( ).');
  if (isBlank(v)) return 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const n = Number(String(v).replace(/[,\s]/g, ''));
  if (Number.isNaN(n)) return fail(`“${v}” is text, not a number.`);
  return n;
}
function toText(v: Value | undefined): string {
  if (Array.isArray(v)) return v.map(toText).join(', ');
  if (isBlank(v)) return '';
  return String(v);
}
function numericLike(v: Value | undefined): boolean {
  if (typeof v === 'number') return true;
  if (typeof v !== 'string' || v.trim() === '') return false;
  return !Number.isNaN(Number(v.replace(/[,\s]/g, '')));
}
function flat(args: Value[]): Scalar[] {
  const out: Scalar[] = [];
  for (const a of args) {
    if (Array.isArray(a)) out.push(...a);
    else out.push(a);
  }
  return out;
}
function numbers(args: Value[]): number[] {
  return flat(args)
    .filter((x) => !isBlank(x) && typeof x !== 'boolean' && numericLike(x))
    .map((x) => toNumber(x));
}

/* dates are ISO strings (YYYY-MM-DD), always UTC */
function dayNumber(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
}
function isoFromDay(n: number): string {
  const d = new Date(n * 86400000);
  return d.toISOString().slice(0, 10);
}
function needDate(v: Value | undefined, what: string): string {
  if (!isIso(v)) return fail(`${what} needs a date like 2026-10-25.`);
  return v;
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function criterion(c: Value | undefined): (v: Scalar) => boolean {
  if (Array.isArray(c)) return fail('The condition must be one value, not a column.');
  if (typeof c === 'string') {
    const m = /^(<=|>=|<>|<|>|=)?\s*([\s\S]*)$/.exec(c) as RegExpExecArray;
    const op = m[1] || '=';
    const rhs = m[2];
    const rn = numericLike(rhs) ? Number(rhs.replace(/[,\s]/g, '')) : null;
    return (v) => {
      const bothNum = rn !== null && numericLike(v);
      const a: number | string = bothNum ? Number(String(v).replace(/[,\s]/g, '')) : toText(v).toLowerCase();
      const b: number | string = bothNum ? (rn as number) : rhs.toLowerCase();
      switch (op) {
        case '=': return a === b;
        case '<>': return a !== b;
        case '<': return a < b;
        case '>': return a > b;
        case '<=': return a <= b;
        default: return a >= b;
      }
    };
  }
  if (typeof c === 'number') return (v) => numericLike(v) && Number(String(v).replace(/[,\s]/g, '')) === c;
  if (typeof c === 'boolean') return (v) => v === c;
  return (v) => isBlank(v);
}
function columnArg(v: Value | undefined): Scalar[] {
  return Array.isArray(v) ? v : [v ?? null];
}
function ifs(sumRange: Scalar[] | null, pairs: Value[]): number[] {
  if (pairs.length < 2 || pairs.length % 2 !== 0) fail('Each condition needs a column and a value, like SUMIFS(Total, Status, "Paid").');
  const tests: { col: Scalar[]; test: (v: Scalar) => boolean }[] = [];
  for (let i = 0; i < pairs.length; i += 2) tests.push({ col: columnArg(pairs[i]), test: criterion(pairs[i + 1]) });
  const n = tests[0].col.length;
  if (tests.some((t) => t.col.length !== n) || (sumRange && sumRange.length !== n)) fail('The columns in this formula need the same number of rows.');
  const hits: number[] = [];
  for (let i = 0; i < n; i++) if (tests.every((t) => t.test(t.col[i]))) hits.push(i);
  return hits;
}

type Fn = (a: Value[], ctx: EvalContext) => Value;
const FUNCTIONS: Record<string, Fn> = {
  SUM: (a) => clean(numbers(a).reduce((s, x) => s + x, 0)),
  PRODUCT: (a) => clean(numbers(a).reduce((s, x) => s * x, 1)),
  AVERAGE: (a) => {
    const n = numbers(a);
    return n.length ? clean(n.reduce((s, x) => s + x, 0) / n.length) : 0;
  },
  MIN: (a) => {
    const n = numbers(a);
    return n.length ? Math.min(...n) : 0;
  },
  MAX: (a) => {
    const n = numbers(a);
    return n.length ? Math.max(...n) : 0;
  },
  COUNT: (a) => numbers(a).length,
  COUNTA: (a) => flat(a).filter((x) => !isBlank(x)).length,
  ROUND: (a) => {
    const f = Math.pow(10, a[1] === undefined ? 0 : toNumber(a[1]));
    return Math.round((toNumber(a[0]) + Number.EPSILON) * f) / f;
  },
  ABS: (a) => Math.abs(toNumber(a[0])),
  FLOOR: (a) => Math.floor(toNumber(a[0])),
  CEILING: (a) => Math.ceil(toNumber(a[0])),
  MOD: (a) => {
    const d = toNumber(a[1]);
    if (d === 0) fail('Can’t divide by 0.');
    const x = toNumber(a[0]);
    return clean(x - d * Math.floor(x / d));
  },
  AND: (a) => flat(a).every((x) => !!x && x !== 'false'),
  OR: (a) => flat(a).some((x) => !!x && x !== 'false'),
  NOT: (a) => !a[0],
  ISBLANK: (a) => isBlank(a[0] as Scalar),
  SUMIF: (a) => {
    if (a.length < 2) fail('SUMIF needs a column and a condition: SUMIF(Status, "Paid", Total).');
    const col = columnArg(a[0]);
    const sum = a[2] === undefined ? col : columnArg(a[2]);
    if (col.length !== sum.length) fail('The columns in this formula need the same number of rows.');
    const test = criterion(a[1]);
    let s = 0;
    col.forEach((v, i) => {
      if (test(v) && numericLike(sum[i])) s += toNumber(sum[i]);
    });
    return clean(s);
  },
  SUMIFS: (a) => {
    const sum = columnArg(a[0]);
    const hits = ifs(sum, a.slice(1));
    return clean(hits.reduce((s, i) => s + (numericLike(sum[i]) ? toNumber(sum[i]) : 0), 0));
  },
  COUNTIF: (a) => {
    if (a.length < 2) fail('COUNTIF needs a column and a condition.');
    const test = criterion(a[1]);
    return columnArg(a[0]).filter((v) => test(v)).length;
  },
  COUNTIFS: (a) => ifs(null, a).length,
  AVERAGEIF: (a) => {
    const col = columnArg(a[0]);
    const avg = a[2] === undefined ? col : columnArg(a[2]);
    const test = criterion(a[1]);
    const picked = col.map((v, i) => (test(v) && numericLike(avg[i]) ? toNumber(avg[i]) : null)).filter((x): x is number => x !== null);
    return picked.length ? clean(picked.reduce((s, x) => s + x, 0) / picked.length) : 0;
  },
  CONCAT: (a) => flat(a).map(toText).join(''),
  LEFT: (a) => toText(a[0]).slice(0, a[1] === undefined ? 1 : toNumber(a[1])),
  RIGHT: (a) => {
    const t = toText(a[0]);
    const n = a[1] === undefined ? 1 : toNumber(a[1]);
    return n <= 0 ? '' : t.slice(-n);
  },
  MID: (a) => toText(a[0]).substr(Math.max(0, toNumber(a[1]) - 1), toNumber(a[2])),
  UPPER: (a) => toText(a[0]).toUpperCase(),
  LOWER: (a) => toText(a[0]).toLowerCase(),
  TRIM: (a) => toText(a[0]).trim().replace(/\s+/g, ' '),
  LEN: (a) => toText(a[0]).length,
  TEXT: (a) => {
    const v = a[0];
    const f = toText(a[1]);
    if (isIso(v)) {
      const [y, m, d] = v.split('-');
      return f.replace(/yyyy/g, y).replace(/mmm/g, MONTHS[+m - 1]).replace(/mm/g, m).replace(/dd/g, d).replace(/d/g, String(+d));
    }
    const n = toNumber(v);
    const dm = /\.(0+)/.exec(f);
    const dec = dm ? dm[1].length : 0;
    const s = n.toFixed(dec);
    return f.includes(',') ? Number(s).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec }) : s;
  },
  TODAY: (_a, ctx) => ctx.today(),
  DATE: (a) => {
    const d = new Date(Date.UTC(toNumber(a[0]), toNumber(a[1]) - 1, toNumber(a[2])));
    return d.toISOString().slice(0, 10);
  },
  YEAR: (a) => Number(needDate(a[0] as Value, 'YEAR').slice(0, 4)),
  MONTH: (a) => Number(needDate(a[0] as Value, 'MONTH').slice(5, 7)),
  DAY: (a) => Number(needDate(a[0] as Value, 'DAY').slice(8, 10)),
  DAYS: (a) => dayNumber(needDate(a[0] as Value, 'DAYS')) - dayNumber(needDate(a[1] as Value, 'DAYS')),
  EOMONTH: (a) => {
    const s = needDate(a[0] as Value, 'EOMONTH');
    const [y, m] = s.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1 + toNumber(a[1]) + 1, 0)).toISOString().slice(0, 10);
  },
};
// Evaluated lazily (only the branch that is used): IF, IFS, IFERROR, SWITCH.
const LAZY = new Set(['IF', 'IFS', 'IFERROR', 'SWITCH']);

/* ------------------------------------------------------------------ evaluator */

export interface EvalContext {
  /** this row's value of a column of the current table, or the whole column in column mode */
  field(name: string): Value;
  /** a whole column of any table */
  column(table: string, field: string): Scalar[];
  today(): string;
  /** shared by every evaluation of one request: makes SUM(Costs[Total]) run once, not once per row */
  memo?: Map<Ast, Value>;
}

function compare(op: string, a: Value, b: Value): boolean {
  const arr = Array.isArray(a) || Array.isArray(b);
  if (arr) return fail('A whole column can only go inside a function such as SUM( ).');
  const both = numericLike(a) && numericLike(b);
  const x: number | string = both ? toNumber(a) : toText(a).toLowerCase();
  const y: number | string = both ? toNumber(b) : toText(b).toLowerCase();
  switch (op) {
    case '=': return x === y;
    case '<>': return x !== y;
    case '<': return x < y;
    case '>': return x > y;
    case '<=': return x <= y;
    default: return x >= y;
  }
}

function arithmetic(op: string, a: Value, b: Value): Value {
  if (Array.isArray(a) || Array.isArray(b)) return fail('A whole column can only go inside a function such as SUM( ).');
  if (isIso(a) && isIso(b) && op === '-') return dayNumber(a) - dayNumber(b);
  if (isIso(a) && op === '+' && !isIso(b)) return isoFromDay(dayNumber(a) + toNumber(b));
  if (isIso(a) && op === '-' && !isIso(b) && numericLike(b)) return isoFromDay(dayNumber(a) - toNumber(b));
  const x = toNumber(a);
  const y = toNumber(b);
  switch (op) {
    case '+': return clean(x + y);
    case '-': return clean(x - y);
    case '*': return clean(x * y);
    case '/':
      if (y === 0) return fail('Can’t divide by 0.');
      return clean(x / y);
    default: {
      const r = Math.pow(x, y);
      return Number.isFinite(r) ? clean(r) : fail('This power is too large.');
    }
  }
}

export function evaluate(n: Ast, ctx: EvalContext): Value {
  const useMemo = ctx.memo && n.pure && (n.t === 'call' || n.t === 'bin' || n.t === 'neg');
  if (useMemo) {
    const hit = (ctx.memo as Map<Ast, Value>).get(n);
    if (hit !== undefined) return hit;
  }
  const out = run(n, ctx);
  if (useMemo && !(n.t === 'call' && n.name === 'TODAY')) (ctx.memo as Map<Ast, Value>).set(n, out);
  return out;
}

function run(n: Ast, ctx: EvalContext): Value {
  switch (n.t) {
    case 'num':
    case 'str':
    case 'bool':
      return n.v;
    case 'neg':
      return -toNumber(evaluate(n.a, ctx));
    case 'field':
      return ctx.field(n.name);
    case 'tref':
      return ctx.column(n.table, n.name);
    case 'bin': {
      const a = evaluate(n.a, ctx);
      const b = evaluate(n.b, ctx);
      if (n.op === '&') return toText(a) + toText(b);
      if (['=', '<>', '<', '>', '<=', '>='].includes(n.op)) return compare(n.op, a, b);
      return arithmetic(n.op, a, b);
    }
    case 'call': {
      if (LAZY.has(n.name)) return runLazy(n, ctx);
      const f = FUNCTIONS[n.name];
      if (!f) return fail(`“${n.name}” is not a function I know yet.`);
      return f(n.args.map((x) => evaluate(x, ctx)), ctx);
    }
  }
}

function truthy(v: Value): boolean {
  if (Array.isArray(v)) return fail('A whole column can only go inside a function such as SUM( ).');
  if (typeof v === 'string') return v !== '' && v.toLowerCase() !== 'false';
  return !!v;
}

function runLazy(n: Extract<Ast, { t: 'call' }>, ctx: EvalContext): Value {
  const a = n.args;
  switch (n.name) {
    case 'IF':
      if (a.length < 2) return fail('IF needs a test and a result: IF(test, yes, no).');
      return truthy(evaluate(a[0], ctx)) ? evaluate(a[1], ctx) : a[2] ? evaluate(a[2], ctx) : false;
    case 'IFERROR':
      if (a.length !== 2) return fail('IFERROR needs two parts: IFERROR(value, if it fails).');
      try {
        return evaluate(a[0], ctx);
      } catch (e) {
        if (e instanceof FormulaError) return evaluate(a[1], ctx);
        throw e;
      }
    case 'IFS':
      if (a.length < 2 || a.length % 2 !== 0) return fail('IFS needs pairs: IFS(test1, result1, test2, result2).');
      for (let i = 0; i < a.length; i += 2) if (truthy(evaluate(a[i], ctx))) return evaluate(a[i + 1], ctx);
      return null;
    default: {
      // SWITCH(value, match1, result1, match2, result2, …, else)
      if (a.length < 3) return fail('SWITCH needs a value and at least one pair: SWITCH(value, match, result, …).');
      const v = evaluate(a[0], ctx);
      let i = 1;
      for (; i + 1 < a.length; i += 2) if (compare('=', v, evaluate(a[i], ctx))) return evaluate(a[i + 1], ctx);
      return i < a.length ? evaluate(a[i], ctx) : null;
    }
  }
}

/** Parse + evaluate in one go (the caller catches FormulaError). */
/** The formula in everyday words: {Months} * {Rate} → "Months × Rate". */
export function explainFormula(src: string): string {
  return src
    .replace(/\{([^}]+)\}/g, '$1')
    .replace(/(?:'([^']+)'|([A-Za-z_][A-Za-z0-9_]*))\[([^\]]+)\]/g, (_m, q: string | undefined, w: string | undefined, f: string) => `all “${f}” in ${q ?? w}`)
    .replace(/\*/g, ' × ')
    .replace(/\//g, ' ÷ ')
    .replace(/ - /g, ' − ')
    .replace(/\s+/g, ' ')
    .trim();
}
