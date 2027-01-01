// The find bar as vault search uses it, on a real editor.
import { afterEach, beforeEach, expect, it } from "vitest";
import type { Editor } from "@milkdown/kit/core";
import { createEditor } from "../src/editor/milkdown";
import { SearchBar } from "../src/ui/search";

let editor: Editor;
let el: HTMLElement;
let bar: SearchBar;

beforeEach(async () => {
  const root = document.createElement("div");
  el = document.createElement("div");
  document.body.append(root, el);
  editor = await createEditor({ root, initial: "A cat and a **bold** word.\n" });
  bar = new SearchBar(el, editor);
});
afterEach(async () => {
  await editor.destroy();
  document.body.replaceChildren();
});

it("opens on text the note shows", () => {
  bar.openWith("cat");
  expect(el.hidden).toBe(false);
  expect(el.querySelector(".search-count")?.textContent).toBe("1 of 1");
});

it("stays shut for text the bar cannot find, even if it was open", () => {
  bar.openWith("cat");
  // In the file this is one run of text; in the editor the formatting splits it.
  bar.openWith("bold** word");
  expect(el.hidden).toBe(true);
  expect(document.querySelectorAll(".search-hit")).toHaveLength(0);
});
