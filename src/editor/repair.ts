// Undo what Toril before v1.1.2 did to Obsidian syntax when it saved a note
// (ROADMAP H1): `[[My_note]]` became `\[\[My\_note]]`, which Obsidian shows as
// plain text.
//
// This only says which characters *look* like that damage. Each removal is still
// proved by the real parser (`repairNote` in serializer.ts), and the original
// text is edited in place, never re-serialized, so nothing else in it changes.
//
// Left alone on purpose: escapes in ordinary prose (`snake\_case`), which look
// the same either way; math, where `\_` may be real LaTeX; and `\[\[Note\]\]`,
// because the old version never escaped the closing brackets, so a person did.
//
// Pure — no DOM, no Milkdown.
import { AUTOLINK, FENCE, codeSpans, removeVerified, type Candidate } from "./escapes";
import { mathRanges } from "./math";

// What may precede a block's own text: quote and list markers.
const PREFIX = String.raw`^(?:[ \t>]|[-+*][ \t]|\d{1,9}[.)][ \t])*`;

// The opening brackets may be intact: the old version left them alone when an
// emoji followed a space later in the link, but escaped the rest.
// An escaped closer or a second opener ends the search, so one unfinished link
// cannot swallow the next one.
const LINK = /(?:\\\[\\\[|\[\[)(?:\\[^[\]]|\\\[(?!\\\[)|\[(?!\[)|[^\\[\]]|\](?!\]))*\]\]+/g;
const CALLOUT = new RegExp(String.raw`(?<=${PREFIX}>[ \t>]*)\\\[!(?:\\[_~*&]|[^\\[\]])+\]`, "g");
// A tag needs a character that is not a digit; `\#1` is just "number one".
const TAG_AT_START = new RegExp(String.raw`(?<=${PREFIX})\\#(?=[\p{N}\\/-]*[\p{L}_])(?:\\_|[\p{L}\p{N}_/-])+`, "gu");
const TAG = /(?<=^|\s)#(?=[\p{N}\\/-]*[\p{L}_])(?:\\_|[\p{L}\p{N}_/-])+/gu;
const HIGHLIGHT = new RegExp(String.raw`(?<=${PREFIX})\\==(?:\\.|[^\\=])+==`, "g");
const BLOCK_ID = /(?<=^|\s)\^(?:\\_|[A-Za-z0-9_-])+(?=\s*$)/g;
const DAMAGED = [LINK, CALLOUT, TAG_AT_START, TAG, HIGHLIGHT, BLOCK_ID];

/** What may be unescaped. Not `\|`, which a table cell needs, nor `\\`. */
const ESCAPED = /[!-/:-@[\]^-`{}~]/;

/** Enough for a note full of examples; this runs once, on request. */
const MAX_PARSES = 500;

/** Removals inside damaged Obsidian syntax only, outside code and math. */
export function findDamage(body: string): Candidate[] {
  const out: Candidate[] = [];
  if (!body.includes("\\")) return out;
  const math = mathRanges(body);
  let fence: string | null = null;
  let offset = 0;
  for (const line of body.split("\n")) {
    const m = FENCE.exec(line);
    if (fence !== null) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length) fence = null;
    } else if (m) {
      fence = m[1];
    } else if (line.includes("\\")) {
      scanLine(line, offset, math, out);
    }
    offset += line.length + 1;
  }
  return out;
}

function scanLine(
  line: string,
  offset: number,
  math: ReadonlyArray<{ start: number; end: number }>,
  out: Candidate[],
): void {
  const code = codeSpans(line);
  // One candidate per span: half a repaired link is neither text nor a link.
  const spans: Array<{ start: number; end: number; drop: number[] }> = [];
  for (const pattern of DAMAGED) {
    for (const match of line.matchAll(pattern)) {
      const start = match.index;
      const end = start + match[0].length;
      let slashes = 0;
      while (line[start - 1 - slashes] === "\\") slashes++;
      if (slashes % 2 === 1) continue; // the first character is itself escaped
      if (code.some(([s, e]) => s < end && e > start)) continue;
      if (math.some((r) => r.start < offset + end && r.end > offset + start)) continue;
      // It escaped every underscore outside an address, so a bare one means that
      // a person typed this.
      if (/(?<!\\)_/.test(match[0].replace(AUTOLINK, ""))) continue;
      if (spans.some((s) => s.start < end && s.end > start)) continue;
      const drop: number[] = [];
      for (let i = start; i < end; i++) {
        if (line[i] !== "\\") continue;
        if (ESCAPED.test(line[i + 1] ?? "")) drop.push(offset + i);
        i++;
      }
      for (const link of match[0].matchAll(AUTOLINK)) {
        const open = start + link.index;
        if (line[open - 1] !== "\\") drop.push(offset + open, offset + open + link[0].length - 1);
      }
      if (drop.length > 0) spans.push({ start, end, drop });
    }
  }
  spans.sort((a, b) => a.start - b.start);
  for (const { drop } of spans) out.push({ drop });
}

/**
 * The body with every safe removal made, or the input itself if there is none.
 * `same` answers whether a changed body still parses to the same document.
 */
export function repairBody(body: string, same: (candidate: string) => boolean): string {
  return removeVerified(body, findDamage(body), same, MAX_PARSES);
}
