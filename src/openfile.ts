// What Toril will open, and as what. No DOM and no IPC, so the gate runs
// headlessly (the `paths.ts` precedent).
//
// Every way of opening a file goes through `readForOpen`: the sidebar, a drop,
// the command line, "Open with", the recent list and the restored session.
// Opening a file as something it is not does no harm by itself, but the next
// save writes it back that way (§3).

import type { RecoveryEntry } from "./autosave";
import type { OpenedFile } from "./ipc";
import { isOpenablePath } from "./paths";
import type { DocFormat } from "./ui/tabs";

/** A file Toril has no safe editor for. The message is for the user. */
export class UnsupportedFileError extends Error {
  constructor(readonly path: string) {
    super(refusal([path]));
    this.name = "UnsupportedFileError";
  }
}

/** Why `paths` were not opened. */
export function refusal(paths: readonly string[]): string {
  const names = new Set(paths.map((path) => path.split(/[\\/]/).pop() || path));
  return `Toril can't edit ${[...names].join(", ")} yet. It opens .md, .markdown and .html files.`;
}

const USABLE = "Use a name ending in .md, .markdown, .html or .htm.";

/**
 * Why a document may not be saved as `path`, or null if it may. Toril would not
 * open the file again, so the note would seem to be lost at the next start.
 */
export function saveRefusal(path: string): string | null {
  return formatForPath(path) === null ? `Not saved. ${USABLE}` : null;
}

/** Why the note at `path` may not be renamed to `newName`, or null if it may. */
export function renameRefusal(path: string, newName: string): string | null {
  const before = formatForPath(path);
  const after = formatForPath(newName.trim());
  if (before === null || before === after) return null;
  if (after === null) return USABLE;
  // A rename changes the name and not the text inside.
  return "Renaming does not convert a note. Use File → Save As.";
}

/** The editor format for `path`, or null if Toril has no safe editor for it. */
export function formatForPath(path: string): DocFormat | null {
  if (!isOpenablePath(path)) return null;
  return /\.html?$/i.test(path) ? "html" : "markdown";
}

/** Read `path` for editing. Rejects before reading anything Toril cannot edit. */
export async function readForOpen(
  path: string,
  read: (path: string) => Promise<OpenedFile>,
): Promise<OpenedFile & { format: DocFormat }> {
  const format = formatForPath(path);
  if (format === null) throw new UnsupportedFileError(path);
  return { ...(await read(path)), format };
}

/** What to tell the user when opening a file failed. */
export function openFailure(error: unknown): string {
  if (error instanceof UnsupportedFileError) return error.message;
  return `Open failed: ${error instanceof Error ? error.message : String(error)}`;
}

/**
 * A crash journal from an older version can hold a file Toril should never have
 * opened. Its text comes back as an unsaved document: nothing typed is lost, and
 * saving asks for a name, which cannot be the original's (`saveRefusal`).
 */
export function detachUnsupported(entry: RecoveryEntry): RecoveryEntry {
  if (entry.path === null || formatForPath(entry.path) !== null) return entry;
  return { ...entry, path: null };
}
