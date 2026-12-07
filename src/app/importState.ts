// Hands an import from one screen to the next (Import → Review → Editor).
// Kept in memory and in browser storage so a reload doesn't lose your work. The import itself
// (the text that was read) is kept until it's saved or discarded, even if the app is closed.
import type { ParsedRecipe, Recipe, RecipeSource } from "../engine/index.ts";

export interface ImportSession {
  parsed: ParsedRecipe;
  source: RecipeSource;
}

/** An import that was started but not saved yet: what Home offers to resume. */
export function pendingImport(): { title: string; startedAt: string; lines: number } | null {
  const s = getImport();
  if (!s) return null;
  return { title: s.parsed.title?.trim() || s.source.fileName || "Recipe", startedAt: s.source.importedAt, lines: s.parsed.ingredients.length };
}

const IMPORT_KEY = "meal-prep-import";
const DRAFT_KEY = "meal-prep-draft";

const store = (key: string): Storage => (key === IMPORT_KEY ? localStorage : sessionStorage);

function put(key: string, value: unknown) {
  try {
    if (value === null) store(key).removeItem(key);
    else store(key).setItem(key, JSON.stringify(value));
  } catch {
    // Storage can be unavailable (private browsing); memory still works.
  }
}
function get<T>(key: string): T | null {
  try {
    const v = store(key).getItem(key);
    return v ? (JSON.parse(v) as T) : null;
  } catch {
    return null;
  }
}

let importSession: ImportSession | null = null;
let draft: Recipe | null = null;

export function setImport(s: ImportSession | null): void {
  importSession = s;
  put(IMPORT_KEY, s);
}
export function getImport(): ImportSession | null {
  return importSession ?? get<ImportSession>(IMPORT_KEY);
}

/** A recipe built from an import, waiting to open in the editor (not saved yet). */
export function setDraft(r: Recipe | null): void {
  draft = r;
  put(DRAFT_KEY, r);
}
export function takeDraft(): Recipe | null {
  const r = draft ?? get<Recipe>(DRAFT_KEY);
  draft = null;
  put(DRAFT_KEY, null);
  return r;
}

// ---------- drag and drop (computer) ----------

/** Something dropped on the window: a file, or text dragged from a web page. */
export type Dropped = { kind: "file"; file: File } | { kind: "text"; text: string };

let pendingDrop: Dropped | null = null;
const dropListeners = new Set<() => void>();

/** Called by the window's drop handler; the Import screen picks it up. */
export function dropForImport(d: Dropped): void {
  pendingDrop = d;
  dropListeners.forEach((f) => f());
}
export function takeDrop(): Dropped | null {
  const d = pendingDrop;
  pendingDrop = null;
  return d;
}
export function onDrop(f: () => void): () => void {
  dropListeners.add(f);
  return () => dropListeners.delete(f);
}
