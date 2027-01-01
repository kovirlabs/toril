// Undoing what Toril before v1.1.2 did to Obsidian syntax (ROADMAP H1), on the
// real parser. The rule under test: only removals, only inside damaged syntax,
// and never one that changes what the note says.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Editor, defaultValueCtx, parserCtx, rootCtx } from "@milkdown/kit/core";
import { commonmark } from "@milkdown/kit/preset/commonmark";
import { gfm } from "@milkdown/kit/preset/gfm";
import { emoji } from "../src/editor/emoji";
import { useCanonical } from "../src/editor/canonical";
import { repairNote } from "../src/editor/serializer";

let editor: Editor;
beforeAll(async () => {
  const root = document.createElement("div");
  editor = await useCanonical(
    Editor.make().config((ctx) => {
      ctx.set(rootCtx, root);
      ctx.set(defaultValueCtx, "");
    }),
  )
    .use(commonmark)
    .use(gfm)
    .use(emoji)
    .create();
});
afterAll(() => editor.destroy());

/** [what v1.1.1 saved, what had been written] */
const damaged: Record<string, [string, string]> = {
  link: ["See \\[\\[Note]] now.\n", "See [[Note]] now.\n"],
  embed: ["!\\[\\[x.png]]\n", "![[x.png]]\n"],
  underscore: ["\\[\\[my\\_note]]\n", "[[my_note]]\n"],
  tilde: ["\\[\\[a\\~b]]\n", "[[a~b]]\n"],
  bracketInside: ["\\[\\[a \\[y]]]\n", "[[a [y]]]\n"],
  address: ["\\[\\[<https://a.b/c>]]\n", "[[https://a.b/c]]\n"],
  table: ["| a |\n| - |\n| \\[\\[x\\|y\\_z]] |\n", "| a |\n| - |\n| [[x\\|y_z]] |\n"],
  callout: ["> \\[!tip] Title\n> text\n", "> [!tip] Title\n> text\n"],
  calloutUnderscore: ["> \\[!my\\_type]-\n> text\n", "> [!my_type]-\n> text\n"],
  calloutInList: ["- a\n\n  > \\[!tip]\n", "- a\n\n  > [!tip]\n"],
  tagAtStart: ["\\#my\\_tag\n", "#my_tag\n"],
  tagInLine: ["about #my\\_tag here\n", "about #my_tag here\n"],
  highlight: ["\\==high\\_light== x\n", "==high_light== x\n"],
  blockId: ["Some text ^block\\_id\n", "Some text ^block_id\n"],
  at: ["\\[\\[user\\@host]]\n", "[[user@host]]\n"],
  backtick: ["\\[\\[x\\`y]]\n", "[[x`y]]\n"],
  star: ["\\[\\[a\\*b]]\n", "[[a*b]]\n"],
  // The old version left the opening brackets alone before "space, emoji".
  emoji: ["[[Projects 🚀 my\\_plan]]\n", "[[Projects 🚀 my_plan]]\n"],
  emojiEmbed: ["![[Folder 📁/my\\_img.png]]\n", "![[Folder 📁/my_img.png]]\n"],
  addressWithUnderscore: ["\\[\\[<https://a.b/c_d>]]\n", "[[https://a.b/c_d]]\n"],
  tagInLink: ["\\[\\[a #b\\_c]]\n", "[[a #b_c]]\n"],
  several: ["\\[\\[A]], \\[\\[B]] and \\[\\[c\\_d]]\n", "[[A]], [[B]] and [[c_d]]\n"],
  besideProse: ["figure \\[1] and \\[\\[A]], snake\\_case\n", "figure \\[1] and [[A]], snake\\_case\n"],
  afterTyped: ["\\[\\[A\\]\\] and \\[\\[B]]\n", "\\[\\[A\\]\\] and [[B]]\n"],
  besideCode: ["`\\[\\[x]]` and \\[\\[x]]\n", "`\\[\\[x]]` and [[x]]\n"],
};

const intact: Record<string, string> = {
  prose: "figure \\[1], snake\\_case and \\~3 cm\n",
  math: "$a\\_b$ and ${x}$\n",
  linkInMath: "$\\[\\[x]]$\n",
  typedByHand: "\\[\\[Note\\]\\]\n",
  inlineCode: "`\\[\\[x]]` and ``> \\[!tip]``\n",
  fence: "```\n\\[\\[x]]\n> \\[!tip]\n\\#tag\n```\n",
  tildeFence: "~~~md\n\\[\\[x]]\n~~~\n",
  indented: "a\n\n    \\[\\[x]]\n",
  html: "<div>\n\\[\\[x]]\n</div>\n",
  escapedBackslash: "\\\\[\\\\[x]]\n",
  number: "\\#1 fan\n",
  heading: "\\# not a heading\n",
  // Here the brackets really would become a link.
  definition: "\\[\\[Note]]\n\n[Note]: https://a.b\n",
  unfinished: "text \\[\\[figure and [[A]]\n",
  // The old version escaped every underscore, so a person wrote these.
  typedLink: "\\[\\[my_note]]\n",
  typedTag: "\\#my_tag\n",
  // Without its backslash this would read as `&`.
  entity: "\\[\\[a \\&amp;]]\n",
  clean: "[[Note]] #my_tag ==x== ^id\n",
  empty: "",
};

describe("repairNote", () => {
  it.each(Object.entries(damaged))("repairs %s", (_, [saved, written]) => {
    expect(repairNote(editor, saved)).toBe(written);
    expect(repairNote(editor, written)).toBe(written);
  });

  it.each(Object.entries(intact))("leaves %s alone", (_, md) => {
    expect(repairNote(editor, md)).toBe(md);
  });

  it("changes nothing else in the file", () => {
    const file = (link: string): string =>
      `\uFEFF---\r\ntitle: "\\\\[\\\\[Note]]"\r\nx: '\\[\\[N]]'\r\n---\r\n\r\n* one  \r\n* two\r\n\r\nTitle\r\n=====\r\n\r\n${link} end   \r\n\r\n\r\n1) x`;
    expect(repairNote(editor, file("\\[\\[a\\_b]]"))).toBe(file("[[a_b]]"));
  });

  it("repairs a long note completely, around examples it must keep", () => {
    const block = (l: string): string => `Para ${l} text.\n\n\`\\[\\[x]]\`\n\n`;
    const long = (l: string): string => block(l).repeat(300);
    expect(repairNote(editor, long("\\[\\[a\\_b]]"))).toBe(long("[[a_b]]"));
  });

  it("finishes a note full of look-alikes in one go", () => {
    const note = (l: string): string => `${l}\n\n    \\[\\[x]]\n\ntext\n\n`.repeat(40) + `${l}\n\n`.repeat(60);
    expect(repairNote(editor, note("\\[\\[a]]"))).toBe(note("[[a]]"));
  });

  it("any mix only loses characters and still says the same", () => {
    let seed = 7;
    const rnd = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    const parts = [
      ...Object.values(damaged).map(([s]) => s),
      ...Object.values(intact),
      "- item\n", "text \\[\\[", "]]", "\n", "**b** ", "\\", "$5 ", "`", "> ", "[x](y) ", "==", "\\==", "#",
    ];
    const parse = editor.ctx.get(parserCtx);
    for (let n = 0; n < 200; n++) {
      let md = "";
      for (let i = 2 + rnd(7); i > 0; i--) md += parts[rnd(parts.length)];
      const out = repairNote(editor, md);
      let at = 0;
      for (const ch of out) {
        at = md.indexOf(ch, at);
        expect(at, md).not.toBe(-1);
        at += ch.length;
      }
      if (!/^(?:---|\+\+\+|\{)/.test(md)) expect(parse(out).eq(parse(md)), md).toBe(true);
      expect(repairNote(editor, out), md).toBe(out);
    }
  });
});
