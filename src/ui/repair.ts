// File → Repair Damaged Notes… (ROADMAP H1): find the notes that Toril before
// v1.1.2 damaged, show every change, and write only what stays ticked.
//
// Nothing here knows what damage looks like (`src/editor/repair.ts`) or touches
// a file (`commands/repair.rs`); both are passed in, so the rules about *when*
// something is written are tested without either.
import type { SkippedFile } from "../ipc";

export interface RepairDeps {
  /** Notes worth checking, and those that could not be read. */
  find(): Promise<{ paths: string[]; skipped: SkippedFile[] }>;
  read(path: string): Promise<string>;
  /** The repaired text, or the same text if there is nothing to repair. */
  repair(content: string): string;
  /** `false`: the note no longer holds `expected`, and was not written. */
  write(path: string, expected: string, content: string): Promise<boolean>;
  hasUnsavedEdits(path: string): boolean;
  /** How to show a path. */
  label(path: string): string;
}

interface Change {
  readonly path: string;
  readonly before: string;
  readonly after: string;
}

interface Problem {
  readonly path: string;
  readonly reason: string;
}

const MAX_LINES_SHOWN = 20;
const MAX_LINE_CHARS = 300;
const UNSAVED = "it has unsaved edits";

const notes = (n: number): string => `${n} ${n === 1 ? "note" : "notes"}`;
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Lets the window draw and take clicks during a long loop. Only once a frame's
 * time has passed: a browser makes every timer wait 4 ms, which adds up.
 */
function breather(): () => Promise<void> {
  let last = performance.now();
  return async () => {
    if (performance.now() - last < 16) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
    last = performance.now();
  };
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text; // never innerHTML: this is note text (§3.3)
  return node;
}

/** A repair only removes characters inside lines, so lines still match up. */
function changedLines({ before, after }: Change): Array<[string, string]> {
  const now = after.split("\n");
  return before.split("\n").flatMap((line, i): Array<[string, string]> =>
    line === now[i] ? [] : [[line, now[i]]],
  );
}

/** A long line, cut to the part around its first change. */
function excerpt(line: string, other: string): string {
  if (line.length <= MAX_LINE_CHARS) return line;
  let at = 0;
  while (line[at] === other[at]) at++;
  const from = Math.max(0, at - 60);
  const to = from + MAX_LINE_CHARS;
  return `${from > 0 ? "…" : ""}${line.slice(from, to)}${to < line.length ? "…" : ""}`;
}

export class RepairDialog {
  private overlay: HTMLElement | null = null;
  private returnTo: HTMLElement | null = null;
  private writing = false;
  private stopped = false;

  private readonly status = el("p", "repair-status");
  private readonly list = el("div", "repair-list");
  private readonly problems = el("div", "repair-problems");
  private readonly cancel = el("button", "", "Cancel");
  private readonly action = el("button", "repair-primary");
  private onAction: () => void = () => {};

  constructor(private readonly deps: RepairDeps) {
    this.status.setAttribute("role", "status");
    for (const button of [this.cancel, this.action]) button.type = "button";
    this.action.addEventListener("click", (e) => {
      // Undo appears where Repair was, perhaps before a double-click is over.
      if (e.detail <= 1) this.onAction();
    });
    this.cancel.addEventListener("click", () => {
      if (this.writing) this.stopped = true;
      else this.close();
    });
  }

  async open(): Promise<void> {
    if (this.writing) return;
    this.close();
    const overlay = this.build();
    const open = (): boolean => this.overlay === overlay;

    this.say("Looking through your notes…");
    const changes: Change[] = [];
    const unsaved: string[] = [];
    const unread: string[] = [];
    const breathe = breather();
    try {
      const { paths, skipped } = await this.deps.find();
      unread.push(...skipped.map((s) => s.path));
      for (const [i, path] of paths.entries()) {
        if (!open()) return;
        this.say(`Checking ${i + 1} of ${notes(paths.length)}…`);
        try {
          const before = await this.deps.read(path);
          const after = this.deps.repair(before);
          if (after !== before) {
            if (this.deps.hasUnsavedEdits(path)) unsaved.push(path);
            else changes.push({ path, before, after });
          }
        } catch {
          unread.push(path);
        }
        await breathe();
      }
    } catch (e) {
      if (open()) this.say(message(e));
      return;
    }
    if (open()) this.review(changes, unsaved, unread);
  }

  close(): void {
    if (!this.overlay) return;
    this.overlay.remove();
    this.overlay = null;
    this.returnTo?.focus();
    this.returnTo = null;
  }

  private build(): HTMLElement {
    const overlay = el("div", "repair-overlay");
    const dialog = el("div", "repair-dialog");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "Repair damaged notes");
    const buttons = el("div", "repair-buttons");
    buttons.append(this.cancel, this.action);
    dialog.append(
      el("h2", "", "Repair damaged notes"),
      el("p", "repair-blurb", "Versions of Toril before 1.1.2 could break Obsidian links when saving."),
      this.status,
      this.list,
      this.problems,
      buttons,
    );
    this.list.replaceChildren();
    this.problems.replaceChildren();
    this.cancel.textContent = "Cancel";
    this.offer(null);

    overlay.append(dialog);
    overlay.addEventListener("keydown", (e) => this.onKey(e, dialog));
    // A click beside the dialog must not move focus to the note behind it.
    overlay.addEventListener("mousedown", (e) => {
      if (e.target === overlay) e.preventDefault();
    });
    this.returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.body.append(overlay);
    this.overlay = overlay;
    this.cancel.focus();
    return overlay;
  }

  private onKey(e: KeyboardEvent, dialog: HTMLElement): void {
    e.stopPropagation(); // Ctrl+S and the like belong to the note behind this
    if (e.key === "Escape") {
      e.preventDefault();
      if (!this.writing) this.close();
      return;
    }
    if (e.key !== "Tab") return;
    const items = [...dialog.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button, input")].filter(
      (item) => !item.hidden && !item.disabled,
    );
    const edge = e.shiftKey ? items[0] : items[items.length - 1];
    if (document.activeElement !== edge) return;
    e.preventDefault();
    (e.shiftKey ? items[items.length - 1] : items[0])?.focus();
  }

  private say(text: string): void {
    this.status.textContent = text;
  }

  private offer(label: string | null, run: () => void = () => {}): void {
    this.action.hidden = label === null;
    this.action.disabled = false;
    this.action.textContent = label ?? "";
    this.onAction = run;
  }

  private problem(title: string, lines: readonly string[]): void {
    if (lines.length === 0) return;
    const items = el("ul");
    for (const line of lines) items.append(el("li", "", line));
    this.problems.append(el("p", "", title), items);
  }

  private review(changes: readonly Change[], unsaved: readonly string[], unread: readonly string[]): void {
    const names = (paths: readonly string[]): string[] => paths.map((p) => this.deps.label(p));
    this.problem("Left out, because of unsaved edits. Save first, then try again:", names(unsaved));
    this.problem("These could not be checked:", names(unread));
    if (changes.length === 0) {
      this.say(unsaved.length === 0 ? "No damaged notes found." : "No other damaged notes found.");
      this.cancel.textContent = "Close";
      return;
    }

    this.say(`${notes(changes.length)} can be repaired. Nothing has been changed yet.`);
    const chosen = new Set(changes);
    const update = (): void => {
      this.offer(`Repair ${notes(chosen.size)}`, () => void this.repair(changes.filter((c) => chosen.has(c))));
      this.action.disabled = chosen.size === 0;
    };
    for (const change of changes) {
      this.list.append(
        this.row(change, (on) => {
          if (on) chosen.add(change);
          else chosen.delete(change);
          update();
        }),
      );
    }
    update();
  }

  private row(change: Change, onToggle: (on: boolean) => void): HTMLElement {
    const lines = changedLines(change);
    const row = el("section", "repair-note");
    const head = el("label", "repair-head");
    const box = el("input");
    box.type = "checkbox";
    box.checked = true;
    box.addEventListener("change", () => onToggle(box.checked));
    const count = `${lines.length} ${lines.length === 1 ? "line" : "lines"}`;
    head.append(box, el("span", "repair-name", this.deps.label(change.path)), el("span", "repair-count", count));
    row.append(head);
    for (const [before, after] of lines.slice(0, MAX_LINES_SHOWN)) {
      row.append(el("del", "", excerpt(before, after)), el("ins", "", excerpt(after, before)));
    }
    if (lines.length > MAX_LINES_SHOWN) {
      row.append(el("p", "repair-count", `and ${lines.length - MAX_LINES_SHOWN} more`));
    }
    return row;
  }

  private async repair(changes: readonly Change[]): Promise<void> {
    const done = await this.writeAll(changes, "Repairing", "repaired");
    this.offerUndo(done.map(({ path, before, after }) => ({ path, before: after, after: before })));
  }

  private offerUndo(back: readonly Change[]): void {
    if (back.length === 0) return;
    this.offer("Undo", () => {
      void this.writeAll(back, "Putting back", "put back").then((done) => {
        // Stopped halfway, or a note had unsaved edits: the rest can still go.
        this.offerUndo(back.filter((change) => !done.includes(change)));
      });
    });
  }

  /** Write each change that still applies; returns the ones written. */
  private async writeAll(changes: readonly Change[], doing: string, did: string): Promise<Change[]> {
    this.writing = true;
    this.stopped = false;
    this.cancel.textContent = "Stop";
    this.cancel.focus();
    this.offer(null);
    this.list.replaceChildren();
    this.problems.replaceChildren();

    const done: Change[] = [];
    const failed: Problem[] = [];
    let tried = 0;
    const breathe = breather();
    for (const change of changes) {
      if (this.stopped) break;
      tried++;
      this.say(`${doing} ${tried} of ${notes(changes.length)}…`);
      const { path, before, after } = change;
      try {
        if (this.deps.hasUnsavedEdits(path)) failed.push({ path, reason: UNSAVED });
        else if (await this.deps.write(path, before, after)) done.push(change);
        else failed.push({ path, reason: "it was changed in the meantime" });
      } catch (e) {
        failed.push({ path, reason: message(e) });
      }
      await breathe();
    }

    this.writing = false;
    const left = changes.length - tried;
    this.say(`${notes(done.length)} ${did}.${left > 0 ? ` Stopped with ${notes(left)} to go.` : ""}`);
    this.problem(
      "Not changed:",
      failed.map(({ path, reason }) => `${this.deps.label(path)}: ${reason}`),
    );
    this.cancel.textContent = "Close";
    return done;
  }
}
