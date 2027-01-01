// What Toril will open. Everything it does not recognise used to be read as
// Markdown, and the next save rewrote it as Markdown: a YAML file lost its
// indentation and gained backslashes (CLAUDE.md §3).

import { describe, expect, it, vi } from "vitest";
import type { RecoveryEntry } from "../src/autosave";
import {
  UnsupportedFileError,
  detachUnsupported,
  formatForPath,
  openFailure,
  readForOpen,
  refusal,
  renameRefusal,
  saveRefusal,
} from "../src/openfile";

const MESSAGE = "Toril can't edit config.yaml yet. It opens .md, .markdown and .html files.";

describe("readForOpen", () => {
  it.each(["config.yaml", "a.txt", "a.md.exe", "noextension", ".env", "notes.md/config"])(
    "refuses %s without reading it",
    async (name) => {
      const read = vi.fn();
      await expect(readForOpen(`/v/${name}`, read)).rejects.toThrow(UnsupportedFileError);
      expect(read).not.toHaveBeenCalled();
    },
  );

  it("names the file and says what does open", async () => {
    await expect(readForOpen("C:\\v\\config.yaml", vi.fn())).rejects.toThrow(MESSAGE);
  });

  it("reads a note and says how to parse it", async () => {
    const read = async (path: string) => ({ path, content: "x" });
    expect(await readForOpen("/v/a.html", read)).toEqual({
      path: "/v/a.html",
      content: "x",
      format: "html",
    });
  });
});

describe("formatForPath", () => {
  it.each([
    ["a.md", "markdown"],
    ["a.markdown", "markdown"],
    ["A.MD", "markdown"],
    ["a.html", "html"],
    ["a.HTM", "html"],
    ["a.yaml", null],
  ])("%s -> %s", (path, format) => {
    expect(formatForPath(path)).toBe(format);
  });
});

describe("openFailure", () => {
  it("gives the refusal as it is, and introduces anything else", () => {
    expect(openFailure(new UnsupportedFileError("/v/config.yaml"))).toBe(MESSAGE);
    expect(openFailure(new Error("no"))).toBe("Open failed: no");
    expect(openFailure("No such file")).toBe("Open failed: No such file"); // how Rust rejects
  });
});

describe("names Toril would not open again", () => {
  // Saving or renaming to one of these worked, and the note was then gone at the
  // next start: not reopened, and not listed in the files pane.
  it.each(["/v/mynote", "/v/notes.txt", "C:\\v\\config.yaml"])("does not save as %s", (path) => {
    expect(saveRefusal(path)).toBe("Not saved. Use a name ending in .md, .markdown, .html or .htm.");
  });

  it("saves as anything it can open", () => {
    for (const path of ["/v/a.md", "/v/a.HTM"]) expect(saveRefusal(path)).toBeNull();
  });

  it("does not rename a note to one", () => {
    expect(renameRefusal("/v/a.md", "Ideas")).toMatch(/ending in/);
    expect(renameRefusal("/v/a.md", "Ideas.txt")).toMatch(/ending in/);
    expect(renameRefusal("/v/a.md", " Ideas.markdown ")).toBeNull();
  });

  it("does not rename Markdown to HTML, which would be read as HTML", () => {
    expect(renameRefusal("/v/a.md", "a.html")).toMatch(/Save As/);
    expect(renameRefusal("/v/a.htm", "a.html")).toBeNull();
  });
});

describe("refusal", () => {
  it("covers several files in one message, each once", () => {
    expect(refusal(["/v/a.txt", "/v/b.yaml", "/v/a.txt"])).toBe(
      "Toril can't edit a.txt, b.yaml yet. It opens .md, .markdown and .html files.",
    );
  });
});

describe("detachUnsupported", () => {
  const entry = (path: string | null): RecoveryEntry => ({
    id: "1",
    path,
    name: "config.yaml",
    content: "a: 1\n",
    format: "markdown",
  });

  it("keeps the text of a file Toril cannot edit, but not where to save it", () => {
    expect(detachUnsupported(entry("/v/config.yaml"))).toEqual(entry(null));
  });

  it("leaves notes and unsaved buffers alone", () => {
    for (const path of ["/v/a.md", null]) {
      expect(detachUnsupported(entry(path))).toEqual(entry(path));
    }
  });
});
