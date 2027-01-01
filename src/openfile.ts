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
  constructor(path: string) {
    const name = path.split(/[\\/]/).pop() || path;
    super(`Toril can't edit ${name} yet. It opens .md, .markdown and .html files.`);
    this.name = "UnsupportedFileError";
  }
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
 * no save can put it over the original.
 */
export function detachUnsupported(entry: RecoveryEntry): RecoveryEntry {
  if (entry.path === null || formatForPath(entry.path) !== null) return entry;
  return { ...entry, path: null };
}
