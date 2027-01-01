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
import { Fragment, type Node, type Schema, type Slice } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, type Selection } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { nodeToMarkdown } from "./serializer";

/** Set only while {@link copyAsRichText} runs its synchronous copy. */
let richRequested = false;

/** Windows hands clipboard text back with CRLF line endings. */
const unix = (text: string): string => text.replace(/\r\n?/g, "\n");

/** Markdown for the current selection. Never empty when the selection has text. */
export function selectionToMarkdown(ctx: Ctx, selection: Selection): string {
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
  return sliceToMarkdown(ctx, selection.content());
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

/**
 * Selected table cells arrive as bare rows. A markdown table needs a header, so
 * the first selected row becomes one.
 */
function rowsToTable(schema: Schema, content: Fragment): Fragment {
  const first = content.firstChild;
  if (!first || !/^table_(header_)?row$/.test(first.type.name)) return content;
  const { table, table_header_row, table_header, table_row, table_cell } = schema.nodes;
  const rows: Node[] = [];
  content.forEach((row, _offset, i) => {
    const cells: Node[] = [];
    row.forEach((cell) => cells.push((i === 0 ? table_header : table_cell).create(cell.attrs, cell.content)));
    rows.push((i === 0 ? table_header_row : table_row).create(null, cells));
  });
  return Fragment.from(table.create(null, rows));
}

/** Paste a remembered slice the way ProseMirror pastes a parsed one. */
function pasteSlice(view: EditorView, copied: Slice): void {
  let slice = copied;
  view.someProp("transformPasted", (f) => {
    slice = f(slice, view, false);
  });
  const only = slice.openStart === 0 && slice.openEnd === 0 && slice.content.childCount === 1;
  const node = only ? slice.content.firstChild : null;
  const tr = node ? view.state.tr.replaceSelectionWith(node, false) : view.state.tr.replaceSelection(slice);
  view.dispatch(tr.scrollIntoView().setMeta("paste", true).setMeta("uiEvent", "paste"));
}

export const copyPlugin = $prose((ctx) => {
  let last: { text: string; slice: Slice } | null = null;

  const write = (view: EditorView, event: ClipboardEvent): boolean => {
    const { selection } = view.state;
    const data = event.clipboardData;
    if (selection.empty || !data) return false;
    const cut = event.type === "cut";
    if (cut && !view.editable) return false;

    const slice = selection.content();
    const text = selectionToMarkdown(ctx, selection);
    event.preventDefault();
    data.clearData();
    data.setData("text/plain", text);
    if (richRequested) data.setData("text/html", view.serializeForClipboard(slice).dom.innerHTML);
    last = { text: unix(text), slice };
    if (cut) view.dispatch(view.state.tr.deleteSelection().scrollIntoView().setMeta("uiEvent", "cut"));
    return true;
  };

  return new Plugin({
    key: new PluginKey("toril-copy"),
    props: {
      handleDOMEvents: { copy: write, cut: write },
      // Dragging text out still offers both flavours; keep its markdown clean too.
      clipboardTextSerializer: (slice) => sliceToMarkdown(ctx, slice),
      handlePaste: (view, event) => {
        const data = event.clipboardData;
        if (!data || !last || !view.editable) return false;
        if (view.state.selection.$from.parent.type.spec.code) return false;
        if (data.getData("text/html") || unix(data.getData("text/plain")) !== last.text) return false;
        pasteSlice(view, last.slice);
        return true;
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
