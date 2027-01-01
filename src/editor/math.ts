// LaTeX math is *preserved* here, not rendered (rendering is ROADMAP branch 14).
//
// Markdown has no math. It reads the `\{` in `$\{1, 2\}$` as an escape for `{`,
// so the backslash was gone as soon as a note was loaded, and the next save
// wrote `${1, 2}$` (§3.2). Two things have to agree for it to survive:
//
//   - parsing: a span of math that holds such a backslash is taken as plain
//     text, character for character (`mathAsText`);
//   - serializing: remark escapes that text again, and inside math an escape is
//     not an escape but one more character, so they are taken back out
//     (`unescapeMath`, used only by serializer.ts).
//
// Both ask `mathRanges`, the one definition of where math is. It follows
// Obsidian, and when in doubt it says "not math", which leaves plain Markdown.
import type { Editor } from "@milkdown/kit/core";
import type { Node as MdNode } from "@milkdown/kit/transformer";
import { $remark } from "@milkdown/kit/utils";
import { FENCE, codeSpans } from "./escapes";

export interface MathRange {
  /** Offset of the first `$`. */
  readonly start: number;
  /** Offset just past the last `$`. */
  readonly end: number;
  /** A `$$` block with nothing directly above or below it. */
  readonly block: boolean;
}

const PUNCT_ESCAPE = /\\[!-/:-@[-`{-~]/;
const QUOTE_PREFIX = /^(?:[ \t]*>)*/;

// An HTML block is raw in both directions. Lines that only *begin* with inline
// markup, such as `<mark>x</mark> and $y$`, are ordinary paragraphs.
const HTML_LINE = /^[ \t>]*<(?:[!?]|\/?([a-z][a-z0-9-]*)(?=[\s/>]))/i;
const LONE_TAG = /^[ \t>]*<[^<>]*>[ \t]*$/;
const INLINE_TAGS = new Set("a b i u s em strong mark sub sup span kbd code br small del ins font img".split(" "));

const LIST_MARKER = /^[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]+(?=\$\$)/;

const isBlank = (line: string): boolean => /^[ \t>]*$/.test(line);

function startsHtmlBlock(line: string): boolean {
  const m = HTML_LINE.exec(line);
  return m !== null && (m[1] === undefined || !INLINE_TAGS.has(m[1].toLowerCase()) || LONE_TAG.test(line));
}

/**
 * Index of the next `$` at or after `from` that no backslash precedes, or -1.
 * In remark's own output (`doubled`) the text's backslashes are written twice,
 * so there `\\$` is the text `\$` and not a backslash before a dollar.
 */
function nextDollar(line: string, from: number, doubled: boolean): number {
  for (let i = from; i < line.length; i++) {
    if (line[i] === "$") return i;
    if (line[i] !== "\\") continue;
    i++;
    if (doubled && line[i] === "\\") i += line[i + 1] === "\\" ? 2 : 1;
  }
  return -1;
}

/** Math that opens and closes on one line: `$…$` and `$$…$$`. */
function inlineRanges(line: string, offset: number, out: MathRange[], doubled: boolean): void {
  if (!line.includes("$")) return;
  const code = codeSpans(line);
  const table = /^[ \t>]*\|/.test(line);
  // A cell boundary, a code span or the target of a link ends any math.
  const broken = (from: number, to: number): boolean =>
    code.some(([s, e]) => s < to && e > from) ||
    /\]\((?:https?:|mailto:)/.test(line.slice(from, to)) ||
    (table && /(?:^|[^\\])(?:\\\\)*\|/.test(line.slice(from, to)));

  let at = nextDollar(line, 0, doubled);
  while (at !== -1) {
    const inCode = code.find(([s, e]) => at >= s && at < e);
    if (inCode) {
      at = nextDollar(line, inCode[1], doubled);
      continue;
    }
    let run = 1;
    while (line[at + run] === "$") run++;
    const body = at + run;
    // Any dollar ends the search, so this is linear however many there are.
    const close = nextDollar(line, body, doubled);
    if (close === -1) return;
    const closes =
      run === 1
        ? /\S/.test(line[body]) && /\S/.test(line[close - 1]) && !/[\d$]/.test(line[close + 1] ?? "")
        : run === 2 && line[close + 1] === "$" && line[close + 2] !== "$";
    // `\\$` reads as a backslash and a dollar. As math, it could not be written
    // back in a way that loads the same.
    if (closes && line[at - 1] !== "\\" && !broken(body, close)) {
      out.push({ start: offset + at, end: offset + close + run, block: false });
      at = nextDollar(line, close + run, doubled);
    } else {
      at = close;
    }
  }
}

/** Every span of math in `md`, in order. `doubled`: `md` is remark's own output. */
export function mathRanges(md: string, doubled = false): MathRange[] {
  const out: MathRange[] = [];
  if (!md.includes("$")) return out;
  const lines = md.split("\n");
  const starts: number[] = [];
  let length = 0;
  for (const line of lines) {
    starts.push(length);
    length += line.length + 1;
  }
  const at = (i: number): string => (lines[i] ?? "").replace(/\r$/, "");

  let fence: string | null = null;
  let html = false;
  // Past this line no `$$` is left to close anything; keeps the scan linear.
  let unclosedUntil = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = at(i);
    const f = FENCE.exec(line);
    if (fence !== null) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
      continue;
    }
    if (f) {
      fence = f[1];
      continue;
    }
    if (isBlank(line)) html = false;
    else if (startsHtmlBlock(line) && (i === 0 || isBlank(at(i - 1)))) html = true;
    if (html) continue;

    const end = i >= unclosedUntil ? displayEnd(i) : null;
    if (end === null) {
      inlineRanges(line, starts[i], out, doubled);
      continue;
    }
    if (end.column === -1) {
      unclosedUntil = end.line;
      inlineRanges(line, starts[i], out, doubled);
      continue;
    }
    const alone = at(end.line).slice(end.column).trim() === "";
    out.push({
      start: starts[i] + line.indexOf("$$"),
      end: starts[end.line] + end.column,
      block: alone && (i === 0 || isBlank(at(i - 1))) && isBlank(at(end.line + 1)),
    });
    i = end.line;
  }
  return out;

  /** Where the `$$` opening on line `i` closes; column -1 if it never does. */
  function displayEnd(i: number): { line: number; column: number } | null {
    const line = at(i);
    const quote = QUOTE_PREFIX.exec(line)?.[0] ?? "";
    // A block may start right after a list marker; it then continues at that depth.
    const rest = line.slice(quote.length).replace(LIST_MARKER, (marker) => " ".repeat(marker.length));
    const indent = rest.length - rest.trimStart().length;
    if (!/^\$\$(?!\$)/.test(rest.trimStart())) return null;
    if (nextDollar(rest, indent + 2, doubled) !== -1) return null; // closes on this line, or is not math
    const depth = quote.split(">").length;
    for (let j = i + 1; j < lines.length; j++) {
      const next = at(j);
      const nextQuote = QUOTE_PREFIX.exec(next)?.[0] ?? "";
      const inside = next.slice(nextQuote.length);
      const outdented = inside.trim() !== "" && inside.length - inside.trimStart().length < indent;
      // Left the quote or list item the block began in.
      if (nextQuote.split(">").length !== depth || outdented) return { line: j, column: -1 };
      const dollar = nextDollar(next, 0, doubled);
      if (dollar === -1) continue;
      if (next[dollar + 1] !== "$" || next[dollar + 2] === "$") return { line: j, column: -1 };
      return { line: j, column: dollar + 2 };
    }
    return { line: lines.length, column: -1 };
  }
}

/** Take remark's escapes back out of the math in its output. */
export function unescapeMath(md: string): string {
  const pieces: { before: string; escaped: string; raw: string }[] = [];
  let last = 0;
  for (const { start, end, block } of mathRanges(md, true)) {
    const lineStart = md.lastIndexOf("\n", start) + 1;
    const inTable = /^[ \t>]*\|/.test(md.slice(lineStart, Math.min(start, lineStart + 200)));
    const escaped = md.slice(start, end);
    const raw = escaped.replace(
      // In a table `\|` is how a cell holds a pipe. A `\|` in the text itself
      // arrives as `\\\|`, and one backslash does for both.
      inTable ? /\\\\(\\\|)|\\([!-/:-@[-`{}~])/g : /\\([!-/:-@[-`{-~])/g,
      (match: string, a: string, b: string | number | undefined, offset: number | string) => {
        const at = typeof offset === "number" ? offset : Number(b);
        const char = typeof b === "string" ? b : a;
        // Only a block on its own is read line by line as math. In any other, an
        // unescaped `=` or `+` at the start of a line makes a heading or a list.
        if (!block && /[-+*=#>]/.test(char)) {
          const line = escaped.lastIndexOf("\n", at);
          if (line !== -1 && /^[ \t>]*$/.test(escaped.slice(line + 1, at))) return match;
        }
        return char;
      },
    );
    pieces.push({ before: md.slice(last, start), escaped, raw });
    last = end;
  }
  if (pieces.length === 0) return md;

  const tail = md.slice(last);
  const unescaped = pieces.map((p) => p.before + p.raw).join("") + tail;
  // Keep the escapes of any span that would not be read back as the same math.
  const read = new Map(mathRanges(unescaped).map(({ start, end }) => [start, end]));
  let at = 0;
  let out = "";
  for (const { before, escaped, raw } of pieces) {
    const start = at + before.length;
    at = start + raw.length;
    out += before + (read.get(start) === at ? raw : escaped);
  }
  return out + tail;
}

// ---- Parsing ---------------------------------------------------------------
//
// A micromark extension. Its types are not a direct dependency, so the few used
// here are spelled out. Codes: null is the end, -5…-3 line endings, -2 and -1 a
// tab, anything else a character.

type Code = number | null;
type State = (code: Code) => State | undefined;
interface Effects {
  enter(type: string): unknown;
  exit(type: string): unknown;
  consume(code: Code): void;
}
interface TokenizeContext {
  now(): { offset: number };
}
type Tokenize = (this: TokenizeContext, effects: Effects, ok: State, nok: State) => State;
interface Processor {
  data(): { micromarkExtensions?: unknown[] };
  parser?: (this: unknown, document: string, file: unknown) => unknown;
}

const isLineEnding = (code: Code): boolean => code !== null && code <= -3;
const isSpace = (code: Code): boolean => code === 32 || code === -2 || code === -1;

function mathAsText(this: Processor): void {
  // Set for the duration of one (synchronous) parse.
  let source = "";
  let ranges = new Map<number, MathRange>();

  const tokenize =
    (flow: boolean): Tokenize =>
    function (effects, ok, nok) {
      const now = (): number => this.now().offset;
      let end = 0;
      let open: string | null = null;
      const token = (type: string | null): void => {
        if (open === type) return;
        if (open !== null) effects.exit(open);
        if (type !== null) effects.enter(type);
        open = type;
      };
      const finish = (code: Code): State | undefined => {
        token(null);
        if (flow) effects.exit("paragraph");
        return ok(code);
      };

      const start: State = (code) => {
        const range = ranges.get(now());
        if (!range || range.block !== flow) return nok(code);
        // Math without such a backslash already survives as Markdown.
        if (!flow && !PUNCT_ESCAPE.test(source.slice(range.start, range.end))) return nok(code);
        end = range.end;
        if (flow) effects.enter("paragraph");
        return inside(code);
      };
      const inside: State = (code) => {
        if (now() >= end) return flow && isSpace(code) ? suffix(code) : finish(code);
        if (code === null) return flow ? finish(code) : nok(code);
        if (isLineEnding(code)) {
          token(null);
          effects.enter("lineEnding");
          effects.consume(code);
          effects.exit("lineEnding");
          return indent;
        }
        if (isSpace(code) && /^[ \t]*(?:\r?\n|\r|$)/.test(source.slice(now(), now() + 200))) return suffix(code);
        token("data");
        effects.consume(code);
        return inside;
      };
      const indent: State = (code) => {
        if (!isSpace(code)) return inside(code);
        token("linePrefix");
        effects.consume(code);
        return indent;
      };
      const suffix: State = (code) => {
        if (!isSpace(code)) return code === null || now() >= end ? finish(code) : inside(code);
        token("lineSuffix");
        effects.consume(code);
        return suffix;
      };
      return start;
    };

  const data = this.data();
  (data.micromarkExtensions ??= []).push({
    flow: { 36: { name: "mathBlockAsText", tokenize: tokenize(true), concrete: true } },
    text: { 36: { name: "mathAsText", tokenize: tokenize(false) } },
  });

  const parse = this.parser;
  if (!parse) return;
  this.parser = function (document, file) {
    source = String(document).replace(/^\uFEFF/, "");
    ranges = new Map(mathRanges(source).map((range) => [range.start, range]));
    const tree = parse.call(this, document, file);
    // Here and not in a later step: once emoji are nodes, an address holding one
    // no longer looks like plain text.
    unlinkInMath(tree as MdNode);
    return tree;
  };
}

type Parent = MdNode & { children: MdNode[] };
type Literal = MdNode & { value: string };
const isParent = (node: MdNode): node is Parent => Array.isArray((node as Partial<Parent>).children);

/** The text of a link GFM made from a bare address, which has no position. */
function bareAddress(node: MdNode): string | null {
  if (node.type !== "link" || node.position || !isParent(node)) return null;
  const only = node.children.length === 1 ? node.children[0] : undefined;
  return only?.type === "text" ? (only as Literal).value : null;
}

/**
 * GFM turns bare addresses into links after parsing, in math too. Saved as
 * `[www.a.com](http://www.a.com)`, that is plain text on the next load, and
 * would be linked again, longer every time.
 */
function unlinkInMath(tree: MdNode): void {
  if (!isParent(tree)) return;
  tree.children.forEach(unlinkInMath);
  if (!tree.children.some((child) => bareAddress(child) !== null)) return;

  const parts = tree.children.map(
    (child) =>
      bareAddress(child) ??
      (child.type === "text" ? (child as Literal).value : "\uFFFC"),
  );
  const joined = parts.join("");
  const ranges = mathRanges(joined).filter(
    ({ start, end, block }) => block || PUNCT_ESCAPE.test(joined.slice(start, end)),
  );
  const out: MdNode[] = [];
  let at = 0;
  tree.children.forEach((child, i) => {
    const from = at;
    at += parts[i].length;
    const unlink = bareAddress(child) !== null && ranges.some(({ start, end }) => start <= from && at <= end);
    const node: MdNode = unlink ? ({ type: "text", value: parts[i] } as Literal) : child;
    const previous = out[out.length - 1];
    if (node.type === "text" && previous?.type === "text") (previous as Literal).value += (node as Literal).value;
    else out.push(node);
  });
  tree.children = out;
}

const remarkMath = $remark("remarkMathAsText", () => mathAsText as never);

export const useMath = (editor: Editor): Editor => editor.use(remarkMath);
