import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RepairDialog, type RepairDeps } from "../src/ui/repair";

let disk: Record<string, string>;
let unsaved: Set<string>;
let deps: RepairDeps;
let writes: string[];

const fix = (text: string): string => text.replaceAll("\\[\\[", "[[");

beforeEach(() => {
  document.body.innerHTML = '<button id="before">x</button>';
  document.querySelector<HTMLButtonElement>("#before")!.focus();
  disk = { "/v/a.md": "one\n\\[\\[A]]\n\\[\\[B]]\n", "/v/b.md": "\\[\\[C]]", "/v/fine.md": "figure \\[1]" };
  unsaved = new Set();
  writes = [];
  deps = {
    find: async () => ({ paths: Object.keys(disk), skipped: [] }),
    read: async (path) => disk[path],
    repair: fix,
    write: async (path, expected, content) => {
      if (disk[path] !== expected) return false;
      disk[path] = content;
      writes.push(path);
      return true;
    },
    hasUnsavedEdits: (path) => unsaved.has(path),
    label: (path) => path.slice(3),
  };
});
afterEach(() => {
  document.body.innerHTML = "";
});

const root = (): HTMLElement => document.querySelector<HTMLElement>(".repair-dialog")!;
const text = (): string => root().textContent ?? "";
const button = (name: RegExp): HTMLButtonElement => {
  const found = [...root().querySelectorAll("button")].find((b) => !b.hidden && name.test(b.textContent ?? ""));
  if (!found) throw new Error(`no button ${name}: ${text()}`);
  return found;
};
const box = (i: number): HTMLInputElement => root().querySelectorAll<HTMLInputElement>("input[type=checkbox]")[i];
const settled = (what: RegExp): Promise<void> => vi.waitFor(() => expect(text()).toMatch(what));
const key = (name: string, shiftKey = false): boolean =>
  document.activeElement!.dispatchEvent(
    new KeyboardEvent("keydown", { key: name, shiftKey, bubbles: true, cancelable: true }),
  );

describe("RepairDialog", () => {
  it("shows what would change and writes nothing until asked", async () => {
    await new RepairDialog(deps).open();
    expect(text()).toContain("2 notes can be repaired. Nothing has been changed yet.");
    expect(text()).toContain("a.md");
    expect(text()).not.toContain("fine.md");
    expect(root().querySelectorAll("del")[0].textContent).toBe("\\[\\[A]]");
    expect(root().querySelectorAll("ins")[0].textContent).toBe("[[A]]");
    expect(writes).toEqual([]);
    button(/Repair 2 notes/).click();
    await settled(/2 notes repaired\./);
    expect(disk["/v/a.md"]).toBe("one\n[[A]]\n[[B]]\n");
  });

  it("leaves out an unticked note", async () => {
    await new RepairDialog(deps).open();
    box(0).click();
    button(/Repair 1 note$/).click();
    await settled(/1 note repaired\./);
    expect(writes).toEqual(["/v/b.md"]);
  });

  it("cannot be run with nothing ticked", async () => {
    await new RepairDialog(deps).open();
    box(0).click();
    box(1).click();
    expect(button(/Repair/).disabled).toBe(true);
  });

  it("says when there is nothing to repair", async () => {
    disk = { "/v/fine.md": "figure \\[1]" };
    deps.find = async () => ({ paths: Object.keys(disk), skipped: [{ path: "/v/big.md", reason: "tooLarge" }] });
    await new RepairDialog(deps).open();
    expect(text()).toContain("No damaged notes found.");
    expect(() => button(/Repair/)).toThrow();
  });

  it("names a note with unsaved edits and leaves it out", async () => {
    unsaved.add("/v/a.md");
    await new RepairDialog(deps).open();
    expect(text()).toContain("1 note can be repaired");
    expect(text()).toMatch(/unsaved edits.*a\.md/);
  });

  it("leaves out a note edited while the dialog was open", async () => {
    await new RepairDialog(deps).open();
    unsaved.add("/v/a.md");
    button(/Repair/).click();
    await settled(/1 note repaired\./);
    expect(text()).toMatch(/a\.md.*unsaved edits/);
    expect(writes).toEqual(["/v/b.md"]);
  });

  it("reports a note that changed or failed, and carries on", async () => {
    disk["/v/c.md"] = "\\[\\[D]]";
    const write = deps.write;
    deps.write = async (path, expected, content) => {
      if (path === "/v/b.md") throw new Error("disk full");
      return write(path, expected, content);
    };
    await new RepairDialog(deps).open();
    disk["/v/a.md"] = "someone else's text";
    button(/Repair 3 notes/).click();
    await settled(/1 note repaired\./);
    expect(text()).toMatch(/a\.md.*changed/);
    expect(text()).toMatch(/b\.md.*disk full/);
    expect(disk["/v/a.md"]).toBe("someone else's text");
  });

  it("undoes only what it wrote", async () => {
    const before = { ...disk };
    await new RepairDialog(deps).open();
    box(1).click();
    button(/Repair/).click();
    await settled(/1 note repaired\./);
    button(/Undo/).click();
    await settled(/1 note put back\./);
    expect(disk).toEqual(before);
    expect(writes).toEqual(["/v/a.md", "/v/a.md"]);
  });

  it("can finish an undo that was stopped", async () => {
    const before = { ...disk };
    await new RepairDialog(deps).open();
    button(/Repair/).click();
    await settled(/2 notes repaired\./);
    const write = deps.write;
    deps.write = async (...args) => {
      button(/Stop/).click();
      return write(...args);
    };
    button(/Undo/).click();
    await settled(/1 note put back\. Stopped/);
    deps.write = write;
    button(/Undo/).click();
    await settled(/1 note put back\.$|1 note put back\.Close/);
    expect(disk).toEqual(before);
  });

  it("does not take the second half of a double-click for Undo", async () => {
    await new RepairDialog(deps).open();
    button(/Repair/).click();
    await settled(/2 notes repaired\./);
    button(/Undo/).dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
    expect(text()).toContain("2 notes repaired.");
  });

  it("does not undo over a later change", async () => {
    await new RepairDialog(deps).open();
    button(/Repair/).click();
    await settled(/2 notes repaired\./);
    disk["/v/a.md"] = "newer";
    button(/Undo/).click();
    await settled(/1 note put back\./);
    expect(disk["/v/a.md"]).toBe("newer");
    expect(text()).toMatch(/a\.md.*changed/);
  });

  it("reports notes it could not read", async () => {
    deps.find = async () => ({ paths: ["/v/a.md", "/v/gone.md"], skipped: [{ path: "/v/big.md", reason: "tooLarge" }] });
    deps.read = async (path) => {
      if (path === "/v/gone.md") throw new Error("No such file");
      return disk[path];
    };
    await new RepairDialog(deps).open();
    expect(text()).toMatch(/could not be checked.*gone\.md/s);
    expect(text()).toContain("big.md");
    expect(text()).toContain("1 note can be repaired");
  });

  it("says why the search failed", async () => {
    deps.find = async () => Promise.reject(new Error("No folder is open."));
    await new RepairDialog(deps).open();
    expect(text()).toContain("No folder is open.");
  });

  it("never treats a note's text as markup", async () => {
    disk = { "/v/<b>x.md": "\\[\\[<img src=x onerror=alert(1)>]]" };
    await new RepairDialog(deps).open();
    expect(root().querySelector("img, b")).toBeNull();
    expect(text()).toContain("<img src=x onerror=alert(1)>");
  });

  it("shows the first 20 changed lines of a note", async () => {
    disk = { "/v/a.md": "\\[\\[A]]\n".repeat(25) };
    await new RepairDialog(deps).open();
    expect(root().querySelectorAll("del").length).toBe(20);
    expect(text()).toContain("and 5 more");
  });

  it("shortens a very long line around the change", async () => {
    disk = { "/v/a.md": `${"x".repeat(5000)}\\[\\[A]]${"y".repeat(5000)}` };
    await new RepairDialog(deps).open();
    const shown = root().querySelector("del")!.textContent!;
    expect(shown.length).toBeLessThan(400);
    expect(shown).toContain("\\[\\[A]]");
  });

  it("stops searching when cancelled", async () => {
    let reads = 0;
    let release = (): void => {};
    deps.read = (path) => {
      reads++;
      return new Promise((resolve) => (release = () => resolve(disk[path])));
    };
    const opened = new RepairDialog(deps).open();
    await vi.waitFor(() => expect(reads).toBe(1));
    button(/Cancel/).click();
    release();
    await opened;
    expect(reads).toBe(1);
    expect(root()).toBeNull();
  });

  it("closes on Escape and gives focus back", async () => {
    await new RepairDialog(deps).open();
    expect(root().contains(document.activeElement)).toBe(true);
    key("Escape");
    expect(root()).toBeNull();
    expect(document.activeElement?.id).toBe("before");
  });

  it("keeps the keyboard inside, and app shortcuts out", async () => {
    await new RepairDialog(deps).open();
    const outside = vi.fn();
    window.addEventListener("keydown", outside);
    const items = [...root().querySelectorAll<HTMLElement>("button, input")].filter((e) => !e.hidden);
    items.at(-1)!.focus();
    key("Tab");
    expect(document.activeElement).toBe(items[0]);
    key("Tab", true);
    expect(document.activeElement).toBe(items.at(-1));
    expect(outside).not.toHaveBeenCalled();
    window.removeEventListener("keydown", outside);
  });

  it("does not close or restart while it is writing, and can be stopped", async () => {
    let release = (): void => {};
    const write = deps.write;
    deps.write = async (...args) => {
      await new Promise<void>((resolve) => (release = resolve));
      return write(...args);
    };
    const dialog = new RepairDialog(deps);
    await dialog.open();
    button(/Repair/).click();
    await vi.waitFor(() => button(/Stop/));
    key("Escape");
    await dialog.open();
    expect(root()).not.toBeNull();
    button(/Stop/).click();
    release();
    await settled(/1 note repaired\./);
    expect(writes).toEqual(["/v/a.md"]);
    expect(text()).toContain("Stopped");
  });
});
