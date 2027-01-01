// What a copy out of Toril puts on the clipboard.
//
// ProseMirror writes two flavours on every copy: `text/html` and `text/plain`.
// Word, mail and chat apps prefer the HTML, so copying from a *markdown* editor
// pasted as formatted text nearly everywhere. Ctrl+C now writes markdown only;
// "Copy as Rich Text" writes both.
//
// Dropping the HTML would also drop the exact copy Toril itself pastes from
// (a leading space, or literal asterisks, do not survive a trip through
// markdown). So the last copied slice is kept in memory and reused when the
// clipboard still holds the same text. It is deliberately not a custom clipboard
// type: any web page can write one of those, and it would be untrusted (§3.3).
import type { Editor } from "@milkdown/kit/core";
import { editorViewCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import { Fragment, type Node, type Schema, Slice } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, type Selection } from "@milkdown/kit/prose/state";
import { CellSelection, isInTable, selectedRect } from "@milkdown/kit/prose/tables";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { nodeToMarkdown } from "./serializer";

/** Set only while {@link copyAsRichText} runs its synchronous copy. */
let richRequested = false;

/** Windows hands clipboard text back with CRLF line endings. */
const unix = (text: string): string => text.replace(/\r\n?/g, "\n");

/** The selected content. One table cell counts as the text in it: a lone value
 *  is wanted wherever it is pasted, not a one-cell table. */
function copiedSlice(selection: Selection): Slice {
  if (selection instanceof CellSelection && selection.ranges.length === 1) {
    const cell = selection.$anchorCell.nodeAfter;
    if (cell) return new Slice(cell.content, 1, 1);
  }
  return selection.content();
}

/** Markdown for the current selection. Never empty when the selection has text. */
function selectionToMarkdown(ctx: Ctx, selection: Selection): string {
  const { $from, $to } = selection;
  if ($from.sameParent($to) && $from.parent.isTextblock) {
    const block = $from.parent;
    // All of a heading means the heading. Part of one, or the text of a list
    // item or table cell, means just those words.
    const whole = $from.parentOffset === 0 && $to.parentOffset === block.content.size;
    if (whole && block.type.name === "heading") return trimEnd(blocksToMarkdown(ctx, Fragment.from(block)));
    if (block.type.spec.code) return block.textBetween($from.parentOffset, $to.parentOffset);
    return inlineToMarkdown(ctx, block.content.cut($from.parentOffset, $to.parentOffset));
  }
  const slice = copiedSlice(selection);
  if (selection instanceof CellSelection && slice.content.firstChild?.isTextblock) {
    return inlineToMarkdown(ctx, slice.content.firstChild.content);
  }
  return sliceToMarkdown(ctx, slice);
}

function sliceToMarkdown(ctx: Ctx, slice: Slice): string {
  const md = slice.content.firstChild?.isInline
    ? inlineToMarkdown(ctx, slice.content)
    : trimEnd(blocksToMarkdown(ctx, innermostList(slice)));
  return md || slice.content.textBetween(0, slice.content.size, "\n\n");
}

/**
 * A selection inside a nested list arrives wrapped in every list around it, so
 * two inner items copied as `- - b`. Drop the wrappers that hold nothing else.
 */
function innermostList(slice: Slice): Fragment {
  let { content } = slice;
  for (let depth = Math.min(slice.openStart, slice.openEnd); depth > 2; depth -= 2) {
    const item = content.childCount === 1 ? content.firstChild?.firstChild : null;
    const inner = item?.type.name === "list_item" && item.childCount === 1 ? item.firstChild : null;
    if (content.firstChild?.childCount !== 1 || !/_list$/.test(inner?.type.name ?? "")) break;
    content = item!.content;
  }
  return content;
}

function trimEnd(md: string): string {
  return md.replace(/\n+$/, "");
}

function inlineToMarkdown(ctx: Ctx, content: Fragment): string {
  // Unformatted text is copied as it reads. Serializing it would escape things
  // like a lone "3." that only look like syntax at the start of a line.
  let plain = true;
  content.forEach((node) => {
    if (!node.isText || node.marks.length > 0) plain = false;
  });
  const text = content.textBetween(0, content.size, "", "\ufffc");
  if (plain) return text;

  // Markdown cannot hold a space at the edge of a paragraph (remark writes
  // `&#x20;`), so carry it around the conversion.
  const lead = /^[ \t\n]*/.exec(text)?.[0] ?? "";
  if (lead.length === text.length) return text;
  const trail = /[ \t\n]*$/.exec(text)?.[0] ?? "";
  const inner = content.cut(lead.length, content.size - trail.length);
  const { paragraph } = ctx.get(editorViewCtx).state.schema.nodes;
  return lead + trimEnd(blocksToMarkdown(ctx, Fragment.from(paragraph.create(null, inner)))) + trail;
}

function blocksToMarkdown(ctx: Ctx, content: Fragment): string {
  const { schema } = ctx.get(editorViewCtx).state;
  const doc = schema.topNodeType.createAndFill(null, rowsToTable(schema, content));
  return doc ? nodeToMarkdown(ctx, doc) : "";
}

/** The rows of a slice of table cells (or of a whole table), else null. */
function rowsOf(content: Fragment): Node[] | null {
  const first = content.firstChild;
  const rows: Node[] = [];
  (first?.type.name === "table" && content.childCount === 1 ? first.content : content).forEach((n) => rows.push(n));
  return first && rows.every((n) => /^table_(header_)?row$/.test(n.type.name)) ? rows : null;
}

/** The same row as a header row, or as a body row. The two hold different node
 *  types, and a cell of the wrong one is silently dropped from a row. */
function retypeRow(schema: Schema, row: Node, header: boolean): Node {
  const { table_header_row, table_header, table_row, table_cell } = schema.nodes;
  const cells: Node[] = [];
  row.forEach((cell) => cells.push((header ? table_header : table_cell).create(cell.attrs, cell.content)));
  return (header ? table_header_row : table_row).create(null, cells);
}

/**
 * Selected table cells arrive as bare rows. A markdown table needs a header, so
 * the first selected row becomes one.
 */
function rowsToTable(schema: Schema, content: Fragment): Fragment {
  const rows = content.firstChild?.type.name === "table" ? null : rowsOf(content);
  if (!rows) return content;
  return Fragment.from(schema.nodes.table.create(null, rows.map((row, i) => retypeRow(schema, row, i === 0))));
}

/** Shape remembered table cells for where they land: cells of the right type
 *  inside a table, a complete table anywhere else. */
function fitCells(view: EditorView, slice: Slice): Slice {
  const { state } = view;
  const rows = rowsOf(slice.content);
  if (!rows) return slice;
  if (!isInTable(state)) return new Slice(rowsToTable(state.schema, slice.content), 0, 0);
  const { top, bottom } = selectedRect(state);
  // The table plugin repeats rows to fill a larger selection. Repeat them here
  // instead, or a header row would be repeated into the body.
  const height = state.selection instanceof CellSelection ? bottom - top : rows.length;
  const fitted = Array.from({ length: height }, (_, i) =>
    retypeRow(state.schema, rows[i % rows.length], top + i === 0),
  );
  return new Slice(Fragment.from(fitted), 1, 1);
}

/** Insert a remembered slice the way ProseMirror inserts a parsed one. */
function insertSlice(view: EditorView, slice: Slice): void {
  const only = slice.openStart === 0 && slice.openEnd === 0 && slice.content.childCount === 1;
  const node = only ? slice.content.firstChild : null;
  const tr = node ? view.state.tr.replaceSelectionWith(node, false) : view.state.tr.replaceSelection(slice);
  view.dispatch(tr.scrollIntoView().setMeta("paste", true).setMeta("uiEvent", "paste"));
}

export const copyPlugin = $prose((ctx) => {
  let last: { text: string; slice: Slice } | null = null;
  let replaying = false;

  const write = (view: EditorView, event: ClipboardEvent): boolean => {
    const { selection } = view.state;
    const data = event.clipboardData;
    if (selection.empty || !data) return false;
    const cut = event.type === "cut";
    if (cut && !view.editable) return false;

    const slice = copiedSlice(selection);
    const text = selectionToMarkdown(ctx, selection);
    event.preventDefault();
    data.clearData();
    data.setData("text/plain", text);
    if (richRequested) data.setData("text/html", view.serializeForClipboard(slice).dom.innerHTML);
    last = { text: unix(text), slice };
    if (cut) view.dispatch(view.state.tr.deleteSelection().scrollIntoView().setMeta("uiEvent", "cut"));
    return true;
  };

  /**
   * Paste the remembered slice when the clipboard still holds that copy.
   *
   * On the DOM event, ahead of ProseMirror's own handling, because the table
   * plugin sees a paste before this one does: given the markdown text instead of
   * the slice, it wrote `| 1 | 2 |` into the cells.
   */
  const paste = (view: EditorView, event: ClipboardEvent): boolean => {
    const data = event.clipboardData;
    if (!data || !last || !view.editable || view.composing) return false;
    if (view.state.selection.$from.parent.type.spec.code) return false; // literal text
    // Another app's HTML means it wrote the clipboard since. A rich copy of our
    // own carries ProseMirror's marker, and the slice is still the exact version.
    const html = data.getData("text/html");
    if (html && !html.includes("data-pm-slice")) return false;
    if (unix(data.getData("text/plain")) !== last.text) return false;

    event.preventDefault();
    let slice = fitCells(view, last.slice);
    // Not for cells: Milkdown's rule gives foreign rows an empty header row.
    if (slice === last.slice) {
      view.someProp("transformPasted", (f) => {
        slice = f(slice, view, false);
      });
    }
    replaying = true;
    try {
      // The table plugin places cells itself; `handlePaste` below ends the chain.
      view.someProp("handlePaste", (f) => f(view, event, slice));
    } finally {
      replaying = false;
    }
    return true;
  };

  return new Plugin({
    key: new PluginKey("toril-copy"),
    props: {
      handleDOMEvents: { copy: write, cut: write, paste },
      // Dragging text out still offers both flavours; keep its markdown clean too.
      clipboardTextSerializer: (slice) => sliceToMarkdown(ctx, slice),
      handlePaste: (view, _event, slice) => {
        if (replaying) insertSlice(view, slice);
        return replaying;
      },
    },
  });
});

/**
 * Copy the selection with its formatting. Goes through a real copy event, so it
 * needs no clipboard permission, but the webview may refuse it when it was not
 * triggered from inside the page.
 */
export function copyAsRichText(editor: Editor): "copied" | "empty" | "refused" {
  const view = editor.action((ctx) => ctx.get(editorViewCtx));
  if (view.state.selection.empty) return "empty";
  view.focus();
  richRequested = true;
  try {
    return document.execCommand("copy") ? "copied" : "refused";
  } finally {
    richRequested = false;
  }
}
