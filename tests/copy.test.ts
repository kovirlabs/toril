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
import { htmlToDoc } from "../src/editor/html-serializer";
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

function positions(view: EditorView, type: RegExp): number[] {
  const found: number[] = [];
  view.state.doc.descendants((node, pos) => {
    if (type.test(node.type.name)) found.push(pos);
  });
  return found;
}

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
