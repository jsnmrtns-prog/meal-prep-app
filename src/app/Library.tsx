// My Recipes: your saved recipes, with search, filters and sorting.
import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { PROTEIN_GROUPS, summarizeSaved, type ProteinGroup, type RecipeSummary, type SavedRecipe } from "../engine/index.ts";
import { STATUS_TEXT, quickSummary } from "./RecipeReport.tsx";
import { useUserData } from "./store.tsx";
import { go, useEngine } from "./ui.tsx";

type SortKey = "recent" | "name" | "protein" | "kcal" | "quick" | "made";
const SORTS: { key: SortKey; label: string }[] = [
  { key: "recent", label: "Recently changed" },
  { key: "name", label: "Name (A–Z)" },
  { key: "protein", label: "Most protein" },
  { key: "kcal", label: "Fewest calories" },
  { key: "quick", label: "Quickest to cook" },
  { key: "made", label: "Not made in a while" },
];

type Filter = "all" | "favorites" | ProteinGroup;

interface Item {
  saved: SavedRecipe;
  summary: RecipeSummary;
  macros: ReturnType<typeof quickSummary>;
}

const r0 = (v: number) => Math.round(v);

/** "today", "yesterday", "5 days ago", "Mar 3". */
export function madeText(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const days = Math.floor((new Date(now.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${days} days ago`;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
}

export function RecipeLibrary(): ReactElement {
  const { recipes, settings } = useUserData();
  const { engine } = useEngine();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<SortKey>("recent");
  const searchRef = useRef<HTMLInputElement>(null);

  // "/" jumps to the search box (keyboard shortcut on a computer).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "/" && !isTyping(e)) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const items: Item[] = useMemo(
    () => recipes.map((saved) => ({ saved, summary: summarizeSaved(saved.recipe), macros: engine ? quickSummary(saved.recipe, engine, settings) : null })),
    [recipes, engine, settings],
  );
  const groups = PROTEIN_GROUPS.filter((g) => items.some((i) => i.summary.proteinGroup === g));
  const hasFavorites = items.some((i) => i.saved.favorite);

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = items
    .filter((i) => filter === "all" || (filter === "favorites" ? i.saved.favorite : i.summary.proteinGroup === filter))
    .filter((i) => {
      if (words.length === 0) return true;
      const hay = `${i.saved.recipe.name} ${i.summary.dish ?? ""} ${i.summary.style ?? ""} ${i.saved.recipe.lines.map((l) => l.name).join(" ")} ${i.saved.cookNotes ?? ""}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    })
    .sort(sorter(sort));

  const showTools = items.length > 1;
  return (
    <>
      <button className="primary-action" onClick={() => go("/recipes/new")}>New recipe</button>
      {showTools && (
        <div className="library-tools" data-testid="library-tools">
          <input ref={searchRef} className="input search library-tools__search" type="search" aria-label="Search my recipes" placeholder="Search by name or ingredient" value={query} onChange={(e) => setQuery(e.target.value)} />
          <label className="library-tools__sort">
            <span className="visually-hidden">Sort</span>
            <select className="input" aria-label="Sort recipes" value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
              {SORTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
            </select>
          </label>
          {(groups.length > 1 || hasFavorites) && (
            <div className="chips chips--scroll" role="radiogroup" aria-label="Show">
              {(["all", ...(hasFavorites ? ["favorites"] : []), ...groups] as Filter[]).map((f) => (
                <button key={f} className={`chip chip--small${filter === f ? " chip--on" : ""}`} role="radio" aria-checked={filter === f} onClick={() => setFilter(f)}>
                  {f === "all" ? "All" : f === "favorites" ? "★ Favorites" : f}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <section className="section" data-testid="library">
        <h2 className="section__title">{shown.length === items.length ? "Library" : `${shown.length} of ${items.length} recipes`}</h2>
        <div className="card library-list">
          {recipes.length === 0 && <div className="empty"><p>No recipes yet. Tap New recipe to add one.</p></div>}
          {recipes.length > 0 && shown.length === 0 && <div className="empty"><p>No recipe matches. Try another word or tap All.</p></div>}
          {shown.map((i) => <LibraryRow key={i.saved.id} item={i} calculating={!engine} />)}
        </div>
        <p className="footnote">Values are per serving at the recipe's own amounts, with your preferences applied. Open a recipe to pick how many meals and a meal plan.</p>
      </section>
    </>
  );
}

function sorter(key: SortKey): (a: Item, b: Item) => number {
  const byRecent = (a: Item, b: Item) => Number(b.saved.favorite) - Number(a.saved.favorite) || b.saved.updatedAt.localeCompare(a.saved.updatedAt);
  const num = (v: number | null | undefined, missingLast: number) => (v === null || v === undefined || Number.isNaN(v) ? missingLast : v);
  switch (key) {
    case "recent": return byRecent;
    case "name": return (a, b) => a.saved.recipe.name.localeCompare(b.saved.recipe.name);
    case "protein": return (a, b) => num(b.macros?.protein, -1) - num(a.macros?.protein, -1) || byRecent(a, b);
    case "kcal": return (a, b) => num(a.macros?.kcal, Infinity) - num(b.macros?.kcal, Infinity) || byRecent(a, b);
    case "quick": return (a, b) => num(a.summary.minutes, Infinity) - num(b.summary.minutes, Infinity) || byRecent(a, b);
    // Never made first, then the longest ago.
    case "made": return (a, b) => (a.saved.lastMadeAt ?? "").localeCompare(b.saved.lastMadeAt ?? "") || a.saved.recipe.name.localeCompare(b.saved.recipe.name);
  }
}

function LibraryRow({ item, calculating }: { item: Item; calculating: boolean }): ReactElement {
  const { saved, summary, macros } = item;
  const s = macros ? STATUS_TEXT[macros.status] : null;
  const extra = [summary.minutes ? `about ${summary.minutes} min` : null, saved.lastMadeAt ? `made ${madeText(saved.lastMadeAt)}` : null].filter(Boolean).join(" · ");
  return (
    <a className="food-row" href={`#/recipes/${encodeURIComponent(saved.id)}`}>
      <span className="food-row__name">{saved.favorite ? "★ " : ""}{saved.recipe.name}</span>
      {summary.dish && <span className="food-row__summary">{summary.dish}</span>}
      <span className="food-row__meta">
        {macros
          ? `${r0(macros.kcal)} kcal · P ${r0(macros.protein)} g · C ${r0(macros.carbs)} g · F ${r0(macros.fat)} g per serving · `
          : calculating ? "Calculating… " : "Can't calculate yet · "}
        {s && <span className={`badge badge--${s.tone}`}>{s.label}</span>}
        {saved.origin === "reference" && <span className="badge badge--muted">Reference</span>}
      </span>
      {extra && <span className="food-row__meta" data-testid="library-extra">{extra}</span>}
    </a>
  );
}

/** True when a key press is going into a text box (so shortcuts stay out of the way). */
export function isTyping(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  if (!t) return false;
  const tag = t.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || t.isContentEditable || e.metaKey || e.ctrlKey || e.altKey;
}
