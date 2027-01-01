// GATE for what a copy puts on the clipboard. Reported by a user: copying pasted
// as HTML. Investigating found two more: the markdown flavour skipped the save
// path's escape minimization, and a partial selection lost its formatting.
import { afterEach, describe, expect, it, vi } from "vitest";
import { editorViewCtx } from "@milkdown/kit/core";
import type { Editor } from "@milkdown/kit/core";
import { CellSelection } from "@milkdown/kit/prose/tables";
import { AllSelection, NodeSelection, TextSelection, type Selection } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { copyAsRichText } from "../src/editor/copy";
import { createEditor } from "../src/editor/milkdown";
import { docToHtml, htmlToDoc } from "../src/editor/html-serializer";
import { docToMarkdown, markdownToDoc } from "../src/editor/serializer";

let editor: Editor | null = null;

afterEach(async () => {
  await editor?.destroy();
  editor = null;
  document.body.replaceChildren();
});

async function mount(initial: string): Promise<EditorView> {
  const root = document.createElement("div");
  document.body.appendChild(root);
  editor = await createEditor({ root, initial });
  return editor.action((ctx) => ctx.get(editorViewCtx));
}

/** jsdom has no DataTransfer, so carry the flavours in a map. */
function clipboardEvent(type: string, data: Map<string, string>): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      items: [],
      clearData: () => data.clear(),
      setData: (k: string, v: string) => void data.set(k, v),
      getData: (k: string) => data.get(k) ?? "",
    },
  });
  return event;
}

function select(view: EditorView, selection: Selection): void {
  view.dispatch(view.state.tr.setSelection(selection));
}

function selectText(view: EditorView, text: string): void {
  let from = -1;
  view.state.doc.descendants((node, pos) => {
    if (from < 0 && node.isTextblock && node.textContent.includes(text)) {
      from = pos + 1 + node.textContent.indexOf(text);
    }
  });
  expect(from).toBeGreaterThan(-1);
  select(view, TextSelection.create(view.state.doc, from, from + text.length));
}

function fire(view: EditorView, type: "copy" | "cut"): Map<string, string> {
  const data = new Map<string, string>();
  view.dom.dispatchEvent(clipboardEvent(type, data));
  return data;
}

async function copied(md: string, text: string): Promise<string | undefined> {
  const view = await mount(md);
  selectText(view, text);
  return fire(view, "copy").get("text/plain");
}

describe("copy", () => {
  it("puts markdown on the clipboard and no HTML", async () => {
    const md = "## Head\n\nSome **bold** text.\n\n- a\n- b\n";
    const view = await mount(md);
    select(view, new AllSelection(view.state.doc));
    const data = fire(view, "copy");
    expect([...data.keys()]).toEqual(["text/plain"]);
    expect(data.get("text/plain")).toBe(md.trimEnd());
  });

  it("matches what a save writes, with no added backslashes", async () => {
    const md = "**x** [[Wiki Link]] ![[a.png]] snake_case [1] 5 * 3\n\n> [!tip]\n> hi\n\n```js\nlet a_b = 1\n```\n";
    const view = await mount(md);
    select(view, new AllSelection(view.state.doc));
    const text = fire(view, "copy").get("text/plain");
    expect(text).toBe(docToMarkdown(editor!).trimEnd());
    expect(text).not.toContain("\\");
  });

  it("keeps formatting on part of a line", async () => {
    expect(await copied("Some **bold** text\n", "bold")).toBe("**bold**");
  });

  it("keeps the spaces around a formatted selection", async () => {
    expect(await copied("Some **bold** text\n", " bold ")).toBe(" **bold** ");
  });

  it("copies unformatted words exactly as they read", async () => {
    expect(await copied("Step 3. go\n", "3.")).toBe("3.");
    await editor?.destroy();
    expect(await copied("See [[Wiki Link]] now\n", "[[Wiki Link]]")).toBe("[[Wiki Link]]");
  });

  it("keeps # for a whole heading, not for a word of one", async () => {
    expect(await copied("## Big Head\n", "Big Head")).toBe("## Big Head");
    await editor?.destroy();
    expect(await copied("## Big Head\n", "Big")).toBe("Big");
  });

  it("copies code literally, without a fence", async () => {
    expect(await copied("```js\nlet a_b = 1\n```\n", "a_b")).toBe("a_b");
  });

  it("copies selected table cells as a table", async () => {
    const view = await mount("| x | y |\n| - | - |\n| 1 | 2 |\n| 3 | 4 |\n");
    const cells: number[] = [];
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === "table_cell") cells.push(pos);
    });
    select(view, CellSelection.create(view.state.doc, cells[0], cells[3]));
    expect(fire(view, "copy").get("text/plain")).toBe("| 1 | 2 |\n| - | - |\n| 3 | 4 |");
  });

  it("copies a selected image", async () => {
    const view = await mount("![alt](a.png)\n");
    let at = -1;
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === "image") at = pos;
    });
    select(view, NodeSelection.create(view.state.doc, at));
    expect(fire(view, "copy").get("text/plain")).toBe("![alt](a.png)");
  });

  it("leaves the clipboard alone when nothing is selected", async () => {
    const view = await mount("text\n");
    expect(fire(view, "copy").size).toBe(0);
  });
});

describe("cut and paste inside Toril", () => {
  it("cut removes the text and paste restores it exactly, CRLF or not", async () => {
    const md = "Intro\n\n- one **b**\n- two\n\nEnd\n";
    const view = await mount(md);
    const before = view.state.doc;
    select(view, new AllSelection(view.state.doc));
    const data = fire(view, "cut");
    expect(docToMarkdown(editor!).trim()).toBe("");
    data.set("text/plain", data.get("text/plain")!.replace(/\n/g, "\r\n"));
    view.dom.dispatchEvent(clipboardEvent("paste", data));
    expect(view.state.doc.textContent).toBe(before.textContent);
    expect(docToMarkdown(editor!).trim()).toBe(md.trim());
  });

  it("keeps literal asterisks literal", async () => {
    const view = await mount("a \\*x\\* b\n");
    selectText(view, "*x*");
    const data = fire(view, "copy");
    select(view, TextSelection.atEnd(view.state.doc));
    view.dom.dispatchEvent(clipboardEvent("paste", data));
    expect(view.state.doc.textContent).toBe("a *x* b*x*");
  });

  it("does not reuse the remembered copy for other clipboard text", async () => {
    const view = await mount("one\n");
    selectText(view, "one");
    fire(view, "copy");
    markdownToDoc(editor!, "");
    view.dom.dispatchEvent(clipboardEvent("paste", new Map([["text/plain", "**two**"]])));
    expect(docToMarkdown(editor!).trim()).toBe("**two**");
  });
});

describe("Copy as Rich Text", () => {
  it("adds HTML, once, and the next copy is plain again", async () => {
    const view = await mount("Some **bold** text\n");
    selectText(view, "bold");
    let data = new Map<string, string>();
    const exec = vi.fn(() => {
      data = fire(view, "copy");
      return true;
    });
    Object.defineProperty(document, "execCommand", { value: exec, configurable: true });
    expect(copyAsRichText(editor!)).toBe("copied");
    expect(data.get("text/html")).toContain("<strong>bold</strong>");
    expect(data.get("text/plain")).toBe("**bold**");
    expect(fire(view, "copy").has("text/html")).toBe(false);
  });

  it("says so when there is nothing selected or the webview refuses", async () => {
    const view = await mount("text\n");
    Object.defineProperty(document, "execCommand", { value: () => false, configurable: true });
    expect(copyAsRichText(editor!)).toBe("empty");
    selectText(view, "text");
    expect(copyAsRichText(editor!)).toBe("refused");
  });
});

function paste(view: EditorView, data: Map<string, string>): void {
  view.dom.dispatchEvent(clipboardEvent("paste", data));
}

function positions(view: EditorView, type: RegExp): number[] {
  const found: number[] = [];
  view.state.doc.descendants((node, pos) => {
    if (type.test(node.type.name)) found.push(pos);
  });
  return found;
}

describe("table cells", () => {
  // Header cells are 0-2, then 1 **2** 3, then 4 5 6.
  const TABLE = "| a | b | c |\n| - | - | - |\n| 1 | **2** | 3 |\n| 4 | 5 | 6 |\n\nend\n";

  async function mountTable(): Promise<{ view: EditorView; cells: (from: number, to: number) => void }> {
    const view = await mount(TABLE);
    const at = positions(view, /^table_(cell|header)$/);
    return { view, cells: (from, to) => select(view, CellSelection.create(view.state.doc, at[from], at[to])) };
  }

  const rows = () =>
    docToMarkdown(editor!)
      .split("\n")
      .filter((line) => line.startsWith("|") && !/^[|\s:-]+$/.test(line))
      .map((line) => line.replace(/ +/g, " "));

  it("copies one cell as its text, not as a one-cell table", async () => {
    const { view, cells } = await mountTable();
    cells(3, 3);
    expect(fire(view, "copy").get("text/plain")).toBe("1");
    cells(4, 4);
    expect(fire(view, "copy").get("text/plain")).toBe("**2**");
  });

  it("pastes cells over other cells as cells, never as markdown syntax", async () => {
    const { view, cells } = await mountTable();
    cells(4, 5);
    const data = fire(view, "copy");
    cells(7, 8);
    paste(view, data);
    expect(rows()).toEqual(["| a | b | c |", "| 1 | **2** | 3 |", "| 4 | **2** | 3 |"]);
  });

  it("pastes cells from the caret's cell onward", async () => {
    const { view, cells } = await mountTable();
    cells(4, 5);
    const data = fire(view, "copy");
    select(view, TextSelection.create(view.state.doc, positions(view, /^table_cell$/)[3] + 2));
    paste(view, data);
    expect(rows()).toEqual(["| a | b | c |", "| 1 | **2** | 3 |", "| **2** | 3 | 6 |"]);
  });

  it("moves cells between the header and the body", async () => {
    const { view, cells } = await mountTable();
    cells(0, 1);
    let data = fire(view, "copy");
    cells(6, 7);
    paste(view, data);
    expect(rows()[2]).toBe("| a | b | 6 |");
    cells(4, 5);
    data = fire(view, "copy");
    cells(0, 1);
    paste(view, data);
    expect(rows()[0]).toBe("| **2** | 3 | c |");
  });

  it("fills every selected cell with a formatted phrase", async () => {
    const { view, cells } = await mountTable();
    selectText(view, "2");
    const data = fire(view, "copy");
    cells(7, 8);
    paste(view, data);
    expect(rows()[2]).toBe("| 4 | **2** | **2** |");
  });

  it("pastes cells outside a table as the table they were copied as", async () => {
    const { view, cells } = await mountTable();
    cells(4, 8);
    const data = fire(view, "copy");
    markdownToDoc(editor!, "");
    paste(view, data);
    expect(docToMarkdown(editor!).trim()).toBe(data.get("text/plain"));
  });
});

describe("selections that carried the wrong markers or lost their breaks", () => {
  it("copies inner list items without the outer marker", async () => {
    const view = await mount("- a\n  - b\n  - c\n");
    const [, b, c] = positions(view, /^paragraph$/);
    select(view, TextSelection.create(view.state.doc, b + 1, c + 2));
    expect(fire(view, "copy").get("text/plain")).toBe("- b\n- c");
  });

  it("keeps a summary or a term apart from the text after it", async () => {
    const view = await mount("");
    htmlToDoc(editor!, "<details><summary>S</summary><p>body</p></details><dl><dt>t</dt><dd><p>d</p></dd></dl><p>z</p>");
    select(view, new AllSelection(view.state.doc));
    expect(fire(view, "copy").get("text/plain")).toBe("S\n\nbody\n\nt\n\nd\n\nz");
  });
});

describe("a rich copy pasted back into Toril", () => {
  it("is as exact as a plain one", async () => {
    const view = await mount("t ![x](a.png) u\n");
    select(view, new AllSelection(view.state.doc));
    const data = fire(view, "copy");
    data.set("text/html", view.serializeForClipboard(view.state.selection.content()).dom.innerHTML);
    markdownToDoc(editor!, "");
    paste(view, data);
    expect(docToMarkdown(editor!).trim()).toBe("t ![x](a.png) u");
  });

  it("still yields to HTML from another app, even when the text matches", async () => {
    const view = await mount("same\n");
    selectText(view, "same");
    const data = fire(view, "copy");
    data.set("text/html", "<p><strong>same</strong></p>");
    markdownToDoc(editor!, "");
    paste(view, data);
    expect(docToMarkdown(editor!).trim()).toBe("**same**");
  });
});

describe("other shapes a copy has to survive", () => {
  it("keeps line breaks and images inside a partial selection", async () => {
    const view = await mount("one\\\ntwo ![alt](a.png) end **b**\n");
    const [p] = positions(view, /^paragraph$/);
    select(view, TextSelection.create(view.state.doc, p + 2, p + 10));
    expect(fire(view, "copy").get("text/plain")).toBe("ne\\\ntwo ![alt](a.png)");
  });

  it.each([
    ["table", "| a | b |\n| - | - |\n| 1 | 2 |", "\n\nend\n"],
    ["image", "![x](y.png)", "\n\nend\n"],
  ])("cuts a whole %s and puts it back", async (type, md, rest) => {
    const view = await mount(md + rest);
    select(view, NodeSelection.create(view.state.doc, positions(view, new RegExp(`^${type}$`))[0]));
    const data = fire(view, "cut");
    expect(data.get("text/plain")).toBe(md);
    expect(positions(view, new RegExp(`^${type}$`))).toEqual([]);
    expect(view.state.doc.textContent).toBe("end");
    markdownToDoc(editor!, "");
    paste(view, data);
    expect(docToMarkdown(editor!).trim()).toBe(md);
  });

  it("keeps a callout and a highlight, which markdown cannot spell", async () => {
    const view = await mount("");
    const html = '<div class="callout callout-tip"><p>a <mark>lit</mark> word</p></div>';
    htmlToDoc(editor!, html);
    select(view, NodeSelection.create(view.state.doc, 0));
    const data = fire(view, "copy");
    expect(data.get("text/plain")).toBe("a lit word");
    markdownToDoc(editor!, "");
    paste(view, data);
    expect(docToHtml(editor!)).toContain(html);
  });

  it("joins a phrase into the middle of a paragraph", async () => {
    const view = await mount("some **bold** words\n\nStart end\n");
    selectText(view, "bold words");
    const data = fire(view, "copy");
    selectText(view, "Start ");
    select(view, TextSelection.create(view.state.doc, view.state.selection.to));
    paste(view, data);
    expect(docToMarkdown(editor!)).toBe("some **bold** words\n\nStart **bold** wordsend\n");
  });
});
