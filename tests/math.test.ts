// LaTeX math is preserved, not rendered. Markdown reads `\{` as an escape, so
// `$\{1, 2\}$` used to load as `${1, 2}$` and the next save wrote that (§3.2).

import { describe, expect, it } from "vitest";
import { Editor, defaultValueCtx, editorViewCtx, rootCtx } from "@milkdown/kit/core";
import { commonmark } from "@milkdown/kit/preset/commonmark";
import { gfm } from "@milkdown/kit/preset/gfm";
import { emoji } from "../src/editor/emoji";
import { useCanonical } from "../src/editor/canonical";
import { mathRanges, unescapeMath } from "../src/editor/math";
import { docToMarkdown, markdownToDoc } from "../src/editor/serializer";

async function open(md: string): Promise<Editor> {
  const root = document.createElement("div");
  return useCanonical(
    Editor.make()
      .config((ctx) => {
        ctx.set(rootCtx, root);
        ctx.set(defaultValueCtx, md);
      })
      .use(commonmark)
      .use(gfm)
      .use(emoji),
  ).create();
}
const text = (e: Editor): string =>
  e.action((ctx) => ctx.get(editorViewCtx).state.doc.textBetween(0, ctx.get(editorViewCtx).state.doc.content.size, "\n", "\n"));

const preserved: Record<string, string> = {
  braces: "The set $\\{1, 2\\}$ is finite.\n",
  spacing: "$a \\, b \\; c \\! d$\n",
  percent: "About $50\\%$ of them.\n",
  norm: "$\\left\\| x \\right\\|$\n",
  lineBreakMidLine: "$$\na_1 \\\\ b_2\n$$\n",
  displayOneLine: "$$\\{x\\}$$\n",
  displayInSentence: "So $$\\{x\\}$$ holds.\n",
  aligned: "$$\n\\begin{aligned}\na &= \\{b\\} \\\\\nc &= d\n\\end{aligned}\n$$\n",
  plusAtLineStart: "$$\na\n+ \\{b\\}\n- c\n= d\n$$\n",
  plusWithoutBackslash: "$$\na\n+ b\n$$\n",
  blankLineInside: "$$\n\\{a\\}\n\n\\{b\\}\n$$\n",
  textAroundEveryLine: "Given\n$$\n\\{x\\}\n\\, y\n$$\nwe see.\n",
  textBefore: "Given\n$$\n\\{x\\}\n$$\nwe see.\n",
  inList: "- one $\\{x\\}$\n- two\n",
  displayInList: "- one\n\n  $$\n  \\{x\\}\n  + y\n  $$\n",
  inQuote: "> $\\{x\\}$\n",
  displayInQuote: "> $$\n> \\{x\\}\n> + y\n> $$\n",
  callout: "> [!note] Sets\n> Use $\\{x\\}$ here.\n",
  inHeading: "# On $\\{x\\}$\n",
  inTable: "| a           |\n| ----------- |\n| $\\{x\\}$ |\n",
  pipeInTable: "| a               |\n| --------------- |\n| $\\|x\\|$ |\n",
  twoOnALine: "$\\{a\\}$ and $\\{b\\}$\n",
  withLink: "[[my_note]] has $\\{x_1\\}$ and figure [1].\n",
  escapedStar: "$a \\* b \\* c$\n",
  afterBullet: "- $$\n  \\{x\\}\n  $$\n- $$\n  \\{y\\}\n  $$\n",
  dollarInside: "$\\$5 + \\$6$ total\n",
  dollarInsideDisplay: "$$\n\\$5\n$$\n",
  rowBreakAtEnd: "$x\\\\$\n",
  webAddressInside: "$\\text{www.a.com \\_ a@b.co}$ and https://c.com\n",
  insideLink: "[a $\\{x\\}$](https://a.b)\n",
  footnote: "$\\{x\\}$[^1]\n\n[^1]: $\\{y\\}$\n",
  html: "<div>$\\{x\\}$</div>\n",
  entity: "$\\&amp; &lt;$\n",
  comparison: "$a < \\{b\\} > c$\n",
  addressInBlock: "$$\n\\href{https://x.y/z}{a}\n$$\n",
  commentInBlock: "$$\n% see https://x.y/z\na\n$$\n",
  emailInBlock: "$$\n\\text{a@b.co}\n$$\n",
  addressInline: "$\\href{https://x.y/z}{a}$\n",
  emailInline: "$\\text{a@b.co}$\n",
  subscripts: "$x_1 + y_1$ and $x_{i}$\n",
  brackets: "$x[1]$\n",
};

// Not math: dollars in prose, and dollars in code.
const prose: Record<string, string> = {
  money: "It costs $5 and then $10.\n",
  moneyWithLink: "From $5 [here](https://a.b) to $10.\n",
  moneyNeedsEscape: "Pay $5 for *this\\* and $10.\n",
  addressBetween: "It was $5 (see https://shop.com/a) or 6$ there.\n",
  shell: "curl $BASE https://h.com/$ID\n",
  emailBetween: "Email $me or bob@x.com for 5$ off\n",
  notesBetweenDollars: "$$\n\n# Notes\n\nSee https://a.b/c\n\n- [x] done\n\n$$\n",
  windowsPath: "C:\\\\$a_b$\n",
  code: "`$\\{x\\}$` and $5\n",
  fence: "```\n$$\n\\{x\\}\n$$\n```\n",
  unclosed: "$$\n\n# Heading\n\n- a\n- b\n",
  escapedDollar: "\\$\\*a\\*\n",
};

/** Table padding is measured before escapes are removed (CLAUDE.md §0). */
const squeeze = (md: string): string => (md.startsWith("|") ? md.replace(/ +\|/g, " |").replace(/-+/g, "-") : md);

describe("math", () => {
  for (const [name, md] of Object.entries(preserved)) {
    it(`keeps ${name}`, async () => {
      const editor = await open(md);
      const once = docToMarkdown(editor);
      expect(squeeze(once)).toBe(squeeze(md));
      markdownToDoc(editor, once);
      expect(docToMarkdown(editor)).toBe(once);
      await editor.destroy();
    });
  }

  for (const [name, md] of Object.entries(prose)) {
    it(`leaves ${name} alone`, async () => {
      const editor = await open(md);
      const once = docToMarkdown(editor);
      if (name !== "escapedDollar") expect(once).toBe(md);
      markdownToDoc(editor, once);
      expect(docToMarkdown(editor)).toBe(once);
      await editor.destroy();
    });
  }

  // Each of these once grew on every save.
  it.each(["C:\\\\$a\\_b$", "s/\\\\$/x/ and \\*y$", "\\\\$5 and \\\\$x\\_y$", "$$\nwww.x.com\n$$", "www.h.com?$a[b]", "www.$[[", "$$http://h.😀\n$$", "* |\n$$\n=\n$$"])(
    "settles after one save: %s",
    async (md) => {
      const editor = await open(md);
      const once = docToMarkdown(editor);
      markdownToDoc(editor, once);
      expect(docToMarkdown(editor)).toBe(once);
      await editor.destroy();
    },
  );

  it("saves one very long line of formulas quickly", () => {
    const line = "`a` $\\\\{x\\\\}$ ".repeat(2000);
    const start = performance.now();
    expect(unescapeMath(line)).toBe("`a` $\\{x\\}$ ".repeat(2000));
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("shows the backslash, and saves one that was typed", async () => {
    const editor = await open("a\n");
    editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.insertText("$\\{x\\}$ and [[a_b]]", 1, 2));
    });
    expect(docToMarkdown(editor)).toBe("$\\{x\\}$ and [[a_b]]\n");
    const typed = text(editor);
    markdownToDoc(editor, docToMarkdown(editor));
    expect(text(editor)).toBe(typed);
    await editor.destroy();
  });

  it("does not split a table cell on a typed pipe", async () => {
    const editor = await open("| a | b |\n| - | - |\n| x | y |\n");
    editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      let at = 0;
      view.state.doc.descendants((n, pos) => void (n.isText && n.text === "x" && (at = pos)));
      view.dispatch(view.state.tr.insertText("$|z|$", at, at + 1));
    });
    const once = docToMarkdown(editor);
    markdownToDoc(editor, once);
    expect(squeeze(docToMarkdown(editor))).toBe(squeeze(once));
    expect(once.trimEnd().split("\n").at(-1)).toMatch(/^\| \$\\\|z\\\|\$ *\| y *\|$/);
    await editor.destroy();
  });

  it("any mix of math and prose is stable, and its math is untouched", async () => {
    const pieces = ["$\\{a_1\\}$", "$a \\\\ b$", "$50\\%$", "[[n_1]]", "$5", "plain", "`$\\{`", "*em*", "x\\_y", "$a*b$", "[1]", "\\$", "$\\$4$", "$\\{www.a.co\\}$", "| x", "https://h.co/$q", "a@b.co", "\\\\$", "$\\href{https://x.y}{a}$"];
    let seed = 7;
    const next = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    const editor = await open("x\n");
    for (let i = 0; i < 200; i++) {
      const md = Array.from({ length: 1 + next(7) }, () => pieces[next(pieces.length)]).join(next(4) ? " " : "\n") + "\n";
      markdownToDoc(editor, md);
      const before = text(editor);
      const once = docToMarkdown(editor);
      markdownToDoc(editor, once);
      expect(text(editor), md).toBe(before);
      expect(docToMarkdown(editor), md).toBe(once);
    }
    await editor.destroy();
  });
});

describe("mathRanges", () => {
  const found = (md: string): string[] => mathRanges(md).map((r) => md.slice(r.start, r.end));
  it("follows Obsidian's rules for a single dollar", () => {
    expect(found("a $x$ b $5 and $10 c $ y$ \\$z$ `$w$`")).toEqual(["$x$"]);
  });
  it("is linear on a long run of dollars", () => {
    const start = performance.now();
    mathRanges("$a ".repeat(50_000));
    mathRanges("$$\n".repeat(1) + "a\n\n$$b\n".repeat(20_000));
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
