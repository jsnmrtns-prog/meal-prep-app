// The combined shopping list: the recipes you've added (each at the plan you
// picked), merged into one list by store section, ticked off as you shop.
import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { DownloadIcon, FileIcon, PlusIcon, PrintIcon, ShareIcon } from "./icons.tsx";
import {
  scaleToServings,
  withMeals,
  buildShoppingList,
  calculateRecipe,
  combineRecipes,
  optimizeRecipe,
  type MacroPreset,
  type Recipe,
  type Settings,
  type ShoppingItem,
  type ShoppingSelection,
} from "../engine/index.ts";
import { imperial, weight } from "./format.ts";
import { CookView, STATUS_TEXT, analyse, buyText, cookBlocks, cookText, issuesOf, nutritionBlocks, perPortionOf, prepared } from "./RecipeReport.tsx";
import { packagePdf, sharePdf, type Block } from "./packagePdf.ts";
import { isIOS } from "./platform.ts";
import { useUserData } from "./store.tsx";
import { BackLink, EmptyState, StatusMessage, go, toast, useEngine, type Engine } from "./ui.tsx";

const EMPTY: ShoppingSelection = { entries: [], checked: [] };

export function useShopping(): {
  selection: ShoppingSelection;
  has: (recipeId: string) => ShoppingSelection["entries"][number] | undefined;
  add: (recipeId: string, presetId: string | null, option?: string | null, meals?: number | null) => Promise<void>;
  /** Several recipes at once, each on a plan (the multi-select "Add recipes" picker). */
  addMany: (entries: { recipeId: string; presetId: string | null; meals?: number | null }[]) => Promise<void>;
  setMeals: (recipeId: string, meals: number | null) => Promise<void>;
  setOption: (recipeId: string, option: string | null) => Promise<void>;
  remove: (recipeId: string) => Promise<void>;
  toggle: (key: string) => Promise<void>;
  clearTicks: () => Promise<void>;
  clearAll: () => Promise<void>;
  addExtra: (text: string) => Promise<void>;
  removeExtra: (id: string) => Promise<void>;
} {
  const { settings, saveSettings } = useUserData();
  const selection = settings.shopping ?? EMPTY;
  const save = (s: ShoppingSelection) => saveSettings({ ...settings, shopping: s });
  return {
    selection,
    has: (id) => selection.entries.find((e) => e.recipeId === id),
    // One entry per recipe: adding it again with another plan replaces the plan.
    add: (id, presetId, option = null, meals = null) => save({ ...selection, entries: [...selection.entries.filter((e) => e.recipeId !== id), { recipeId: id, presetId, option, ...(meals ? { meals } : {}) }] }),
    addMany: (list) => {
      const ids = new Set(list.map((x) => x.recipeId));
      return save({ ...selection, entries: [...selection.entries.filter((e) => !ids.has(e.recipeId)), ...list.map((x) => ({ recipeId: x.recipeId, presetId: x.presetId, option: null, ...(x.meals ? { meals: x.meals } : {}) }))] });
    },
    setMeals: (id, meals) => {
      const e = selection.entries.find((x) => x.recipeId === id);
      if (!e || (e.meals ?? null) === meals) return Promise.resolve();
      return save({ ...selection, entries: selection.entries.map((x) => { if (x.recipeId !== id) return x; const { meals: _drop, ...rest } = x; return meals ? { ...rest, meals } : rest; }) });
    },
    setOption: (id, option) => {
      const e = selection.entries.find((x) => x.recipeId === id);
      if (!e || (e.option ?? null) === option) return Promise.resolve();
      return save({ ...selection, entries: selection.entries.map((x) => (x.recipeId === id ? { ...x, option } : x)) });
    },
    remove: (id) => save({ ...selection, entries: selection.entries.filter((e) => e.recipeId !== id) }),
    toggle: (key) => save({ ...selection, checked: selection.checked.includes(key) ? selection.checked.filter((k) => k !== key) : [...selection.checked, key] }),
    clearTicks: () => save({ ...selection, checked: [] }),
    clearAll: () => save(EMPTY),
    addExtra: (text) => {
      const t = text.trim();
      if (!t) return Promise.resolve();
      const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      return save({ ...selection, extras: [...(selection.extras ?? []), { id, text: t.slice(0, 120) }] });
    },
    removeExtra: (id) => save({ ...selection, extras: (selection.extras ?? []).filter((x) => x.id !== id), checked: selection.checked.filter((k) => k !== `extra-${id}`) }),
  };
}

interface Planned {
  recipeId: string;
  name: string;
  planLabel: string;
  containers: number;
  recipe: Recipe;
  note: string | null;
  /** Notes for following the steps, e.g. a swap ("Use chicken breast wherever the steps say thighs"). */
  stepNotes: string[];
  /** The targets this plan meets (the option's, when one was picked), for the checks in the package. */
  targets?: MacroPreset;
  /** Your notes on the recipe, printed with it in the package. */
  cookNotes?: string;
}

/** Each entry's recipe at its plan's amounts (preferences applied); the original if the plan can't be met. */
export function plannedRecipes(selection: ShoppingSelection, recipes: { id: string; recipe: Recipe; cookNotes?: string }[], settings: Settings, engine: Engine): Planned[] {
  return selection.entries.flatMap((e): Planned[] => {
    const notes = recipes.find((r) => r.id === e.recipeId)?.cookNotes;
    return plannedOne(e).map((p) => (notes ? { ...p, cookNotes: notes } : p));
  });
  function plannedOne(e: ShoppingSelection["entries"][number]): Planned[] {
    const saved = recipes.find((r) => r.id === e.recipeId);
    if (!saved) return [];
    const base = prepared(saved.recipe, settings, engine.db).recipe;
    const preset0 = e.presetId ? settings.presets.find((p) => p.id === e.presetId) : undefined;
    const preset = preset0 ? withMeals(preset0, e.meals) : undefined;
    if (!preset) {
      const r = e.meals ? scaleToServings(base, e.meals) : base;
      return [{ recipeId: saved.id, name: saved.recipe.name, planLabel: e.meals && e.meals !== base.portions ? "Original, scaled" : "Original amounts", containers: r.portions, recipe: r, note: null, stepNotes: [] }];
    }
    try {
      const r = optimizeRecipe(base, preset, engine.db, { bounds: settings.bounds });
      // The option picked on the recipe page, so the list matches what the recipe page shows.
      // An update can change an option's numbers ("Change to 845 kcal" becoming "Change to 865 kcal"):
      // the same kind of option is still the one picked.
      const opts = r.ok ? r.alternatives : r.options;
      const kind = (t: string) => t.replace(/\d+(?:\.\d+)?/g, "#");
      const picked = e.option ? opts.find((o) => o.title === e.option) ?? opts.find((o) => kind(o.title) === kind(e.option!)) : undefined;
      const plan = picked?.plan ?? (r.ok ? r.plan : r.options.find((o) => o.keepsTargets)?.plan);
      if (plan) {
        const note = picked ? `Uses the option "${picked.title}", as on the recipe page${plan.preset.kcal !== preset.kcal ? ` (your plan is ${preset.kcal} kcal)` : ""}.` : r.ok ? null : `Uses the option "${r.options.find((o) => o.plan === plan)?.title}" to meet the plan.`;
        // An option can change the calories for this recipe ("Change to 870 kcal per meal"): say so.
        const kcal = plan.preset.kcal;
        const planLabel = `${kcal} kcal`;
        return [{ recipeId: saved.id, name: saved.recipe.name, planLabel, containers: plan.recipe.portions, recipe: plan.recipe, note, stepNotes: plan.stepNotes.filter((n) => !/^Divide into /.test(n)), targets: plan.preset }];
      }
      return [{ recipeId: saved.id, name: saved.recipe.name, planLabel: "Original amounts", containers: base.portions, recipe: base, note: `Can't meet the ${preset.kcal} kcal plan, so the original amounts are used.`, stepNotes: [] }];
    } catch {
      return [{ recipeId: saved.id, name: saved.recipe.name, planLabel: "Original amounts", containers: base.portions, recipe: base, note: "Couldn't scale this one, so the original amounts are used.", stepNotes: [] }];
    }
  }
}

/** What the recipes use (raw or dry), and how much to buy before trimming when that's more. */
export function usesText(item: ShoppingItem): string {
  const uses = `uses ${weight(item.usableGrams)}${/\b(?:rice|pasta|macaroni|noodles|oats|quinoa)\b/i.test(item.name) ? " dry" : ""}`;
  return item.purchaseGrams > item.usableGrams * 1.02 ? `${uses} after trimming; buy about ${weight(item.purchaseGrams)} untrimmed` : uses;
}

/** Just your extra items, as text. */
function extrasText(selection: ShoppingSelection): string {
  return ["Shopping list", "", "Extras", ...(selection.extras ?? []).map((x) => `☐ ${x.text}`)].join("\n");
}

export function listText(planned: Planned[], items: ShoppingItem[], selection?: ShoppingSelection): string {
  const out: string[] = ["Shopping list", "", ...planned.map((p) => `• ${p.name} (${p.planLabel}, ${p.containers} containers)`), ""];
  let last = "";
  for (const i of items.filter((x) => x.buy.kind !== "pantry")) {
    if (i.category !== last) out.push("", i.category);
    last = i.category;
    out.push(`☐ ${i.name}: ${buyText(i)}`);
  }
  const pantry = items.filter((x) => x.buy.kind === "pantry");
  if (selection?.extras?.length) out.push("", "Extras", ...selection.extras.map((x) => `☐ ${x.text}`));
  if (pantry.length) out.push("", "Check you have", ...pantry.map((i) => `☐ ${i.name}`));
  return out.join("\n").replace(/\n{3,}/g, "\n\n");
}

export async function shareText(title: string, text: string): Promise<"shared" | "copied" | "failed"> {
  try {
    if (navigator.share) {
      await navigator.share({ title, text });
      return "shared";
    }
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") return "shared";
  }
  try {
    await navigator.clipboard.writeText(text);
    return "copied";
  } catch {
    return "failed";
  }
}

/** Your own items: anything else to pick up (snacks, drinks, paper towels). Not part of any recipe's nutrition. */
function ExtrasSection({ shop }: { shop: ReturnType<typeof useShopping> }): ReactElement {
  const [text, setText] = useState("");
  const extras = shop.selection.extras ?? [];
  const add = () => {
    if (!text.trim()) return;
    void shop.addExtra(text);
    setText("");
  };
  return (
    <section className="section" data-testid="shopping-extras">
      <h2 className="section__title">Extras{extras.length ? ` (${extras.length})` : ""}</h2>
      <div className="card">
        {extras.map((x) => {
          const on = shop.selection.checked.includes(`extra-${x.id}`);
          return (
            <div key={x.id} className="extras-row">
              <label className={`shop-row${on ? " shop-row--done" : ""}`}>
                <input type="checkbox" checked={on} onChange={() => void shop.toggle(`extra-${x.id}`)} aria-label={x.text} />
                <span className="shop-row__name">{x.text}</span>
              </label>
              <button className="small-button" aria-label={`Remove ${x.text}`} onClick={() => void shop.removeExtra(x.id)}>Remove</button>
            </div>
          );
        })}
        <form className="extras-add" onSubmit={(e) => { e.preventDefault(); add(); }}>
          <input className="extras-add__input" type="text" value={text} onChange={(e) => setText(e.target.value)} placeholder="Add an item, like protein bars" aria-label="Extra item" enterKeyHint="done" maxLength={120} />
          <button className="small-button" type="submit" disabled={!text.trim()}>Add</button>
        </form>
      </div>
      <p className="footnote">Snacks, drinks, anything else. They go on the list and the PDF, but not into any recipe's nutrition.</p>
    </section>
  );
}

export function ShoppingScreen(): ReactElement {
  const { settings, recipes } = useUserData();
  const { engine } = useEngine();
  const shop = useShopping();
  const { selection } = shop;
  const [picking, setPicking] = useState(false);
  const built = useMemo(() => {
    if (!engine || selection.entries.length === 0) return null;
    const planned = plannedRecipes(selection, recipes, settings, engine);
    if (planned.length === 0) return null;
    const merged = combineRecipes(planned.map((p) => p.recipe));
    const list = buildShoppingList(merged, calculateRecipe(merged, engine.db), engine.db, engine.yields, settings.packages);
    return { planned, items: list.items };
  }, [engine, selection, recipes, settings]);
  const picker = picking && <AddRecipesDialog onClose={() => setPicking(false)} />;

  if (selection.entries.length === 0) {
    return (
      <>
        {picker}
        <EmptyState
          title="Nothing to shop for yet"
          testId="shopping-empty"
          action={recipes.length > 0
            ? <button className="primary-action" data-testid="add-recipes" onClick={() => setPicking(true)}><PlusIcon /> Add recipes to the list</button>
            : <a className="primary-action" href="#/import"><PlusIcon /> Add your first recipe</a>}
        >
          Pick the recipes you're prepping this week and the app combines everything into one list, grouped by aisle.
        </EmptyState>
        <ExtrasSection shop={shop} />
        {(selection.extras ?? []).length > 0 && (
          <div className="actions actions--center">
            <button className="action" onClick={() => void shareText("Shopping list", extrasText(selection))}>Share list</button>
          </div>
        )}
      </>
    );
  }
  if (!built) return <p className="lead">Making your list…</p>;
  const toBuy = built.items.filter((i) => i.buy.kind !== "pantry");
  const pantry = built.items.filter((i) => i.buy.kind === "pantry");
  const done = toBuy.filter((i) => selection.checked.includes(i.key)).length;
  const meals = built.planned.reduce((n, p) => n + p.containers, 0);
  const removeEntry = (id: string) => {
    const prev = selection.entries.find((e) => e.recipeId === id);
    void shop.remove(id).then(() => prev && toast("Removed from the list.", { label: "Undo", run: () => void shop.add(prev.recipeId, prev.presetId, prev.option ?? null, prev.meals ?? null) }));
  };
  let last = "";
  return (
    <>
    {picker}
    <div className="shop-head">
      <p className="ready" data-testid="meals-ready"><span className="ready__n">{meals}</span><span className="ready__text">meals ready to prep<span className="meals-row__sub">from {built.planned.length} {built.planned.length === 1 ? "recipe" : "recipes"} · {done} of {toBuy.length} items ticked</span></span></p>
    </div>
    <div className="shop-actions" data-testid="shop-actions">
      <a className="shop-actions__main" href="#/shopping/package" data-testid="send-to-cook"><FileIcon /> Recipe packet</a>
      <button onClick={() => void shareText("Shopping list", listText(built.planned, built.items, selection)).then((r) => r === "copied" && alertCopied())}><ShareIcon /> Share list</button>
      {!isIOS() && <button onClick={() => window.print()}><PrintIcon /> Print</button>}
    </div>
    <div className="shop-layout">
      <section className="section shop-layout__side" data-testid="shopping-recipes">
        <h2 className="section__title">Prepping ({built.planned.length})</h2>
        <div className="card">
          {built.planned.map((p) => (
            <div key={p.recipeId} className="row">
              <a className="row__label" href={`#/recipes/${encodeURIComponent(p.recipeId)}${selection.entries.find((e) => e.recipeId === p.recipeId)?.presetId ? `/${selection.entries.find((e) => e.recipeId === p.recipeId)!.presetId}` : ""}`}>
                {p.name}
                <span className="row__sub">{p.containers} meals · {p.planLabel}{p.note ? ` · ${p.note}` : ""}</span>
              </a>
              <button className="small-button" aria-label={`Remove ${p.name}`} onClick={() => removeEntry(p.recipeId)}>Remove</button>
            </div>
          ))}
          <button className="row-button" data-testid="add-recipes" onClick={() => setPicking(true)}>+ Add recipes</button>
        </div>
      </section>

      <section className="section shop-layout__main" data-testid="shopping-items">
        <h2 className="section__title">To buy, by aisle ({done} of {toBuy.length} ticked)</h2>
        <div className="card">
          {toBuy.map((item) => {
            const head = item.category !== last ? <div className="list-head">{item.category}</div> : null;
            last = item.category;
            const on = selection.checked.includes(item.key);
            const typical = (item.buy.kind === "package" || item.buy.kind === "each") && !item.buy.verified;
            return (
              <div key={item.key}>
                {head}
                <label className={`shop-row${on ? " shop-row--done" : ""}`}>
                  <input type="checkbox" checked={on} onChange={() => void shop.toggle(item.key)} aria-label={`${item.name}, ${buyText(item)}`} />
                  <span className="shop-row__name">
                    {item.name}
                    <span className="shop-row__buy-line"><strong className="shop-row__buy">{buyText(item)}</strong>{typical && <span className="tag" title="A typical U.S. size, not checked against your store">typical size</span>}</span>
                    <span className="shop-row__used">recipes use {weight(item.usableGrams)}{item.buy.kind === "package" && item.buy.leftoverGrams > 0.5 ? ` · ${imperial(item.buy.leftoverGrams)} left over` : ""}</span>
                  </span>
                </label>
              </div>
            );
          })}
        </div>
      </section>

      <div className="shop-layout__side">
      {pantry.length > 0 && (
        <section className="section" data-testid="shopping-pantry">
          <h2 className="section__title">Check you have these ({pantry.length})</h2>
          <div className="card">
            {pantry.map((item) => {
              const on = selection.checked.includes(item.key);
              return (
                <label key={item.key} className={`shop-row${on ? " shop-row--done" : ""}`}>
                  <input type="checkbox" checked={on} onChange={() => void shop.toggle(item.key)} aria-label={`Have ${item.name}`} />
                  <span className="shop-row__name">{item.name}<span className="shop-row__used">{buyText(item)}</span></span>
                </label>
              );
            })}
          </div>
        </section>
      )}

      <ExtrasSection shop={shop} />

      <div className="actions actions--center">
        {selection.checked.length > 0 && <button className="action" onClick={() => void shop.clearTicks()}>Untick all</button>}
        <button className="action action--danger" onClick={() => { if (window.confirm("Clear the shopping list? Your recipes stay saved.")) void shop.clearAll(); }}>Clear list</button>
      </div>
      <p className="footnote">Sizes marked “typical size” are common U.S. packages. Change them under Settings → Packages if your store's differ.</p>
      </div>
    </div>
    </>
  );
}

/** Pick several recipes at once, each with the plan to make it on. */
function AddRecipesDialog({ onClose }: { onClose: () => void }): ReactElement {
  const { recipes, settings } = useUserData();
  const shop = useShopping();
  const def = settings.presets.find((p) => p.id === settings.defaultPresetId)?.id ?? settings.presets[0]?.id ?? "";
  const [picked, setPicked] = useState<Map<string, string>>(() => new Map(shop.selection.entries.map((e) => [e.recipeId, e.presetId ?? ""])));
  const sorted = [...recipes].sort((a, b) => a.recipe.name.localeCompare(b.recipe.name));
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("input")?.focus();
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  const toggle = (id: string, on: boolean) => {
    const m = new Map(picked);
    if (on) m.set(id, m.get(id) ?? def);
    else m.delete(id);
    setPicked(m);
  };
  const save = () => {
    const keep = new Map(shop.selection.entries.map((e) => [e.recipeId, e]));
    const list = [...picked].map(([recipeId, presetId]) => {
      const was = keep.get(recipeId);
      const same = was && (was.presetId ?? "") === presetId;
      return { recipeId, presetId: presetId || null, meals: same ? was.meals ?? null : null };
    });
    const removed = shop.selection.entries.filter((e) => !picked.has(e.recipeId)).map((e) => e.recipeId);
    void (async () => {
      for (const id of removed) await shop.remove(id);
      await shop.addMany(list);
      onClose();
    })();
  };
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog card" role="dialog" aria-modal="true" aria-labelledby="pick-title" data-testid="add-recipes-dialog" ref={ref} onClick={(e) => e.stopPropagation()}>
        <h2 className="food-title" id="pick-title">What are you prepping?</h2>
        <p className="footnote footnote--left" style={{ margin: "0 8px 8px" }}>Tick each recipe and pick its meal plan. Their ingredients are combined into one list.</p>
        {sorted.length === 0 && <p className="lead">No recipes yet.</p>}
        {sorted.map((r) => {
          const on = picked.has(r.id);
          return (
            <label key={r.id} className="pick-row">
              <input type="checkbox" checked={on} onChange={(e) => toggle(r.id, e.target.checked)} />
              <span className="pick-row__name">{r.recipe.name}</span>
              <select className="input" aria-label={`Meal plan for ${r.recipe.name}`} value={picked.get(r.id) ?? def} disabled={!on} onClick={(e) => e.preventDefault()} onChange={(e) => setPicked(new Map(picked).set(r.id, e.target.value))}>
                <option value="">Original amounts</option>
                {settings.presets.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
          );
        })}
        <button className="primary-action" data-testid="add-recipes-save" disabled={picked.size === 0 && shop.selection.entries.length === 0} onClick={save}>{picked.size === 0 ? (shop.selection.entries.length ? "Take them all off the list" : "Tick a recipe above") : `Put ${picked.size} ${picked.size === 1 ? "recipe" : "recipes"} on the list`}</button>
        <button className="link-button" style={{ margin: "0 8px 6px" }} onClick={onClose}>Cancel</button>
      </div>
    </div>
  );
}

function alertCopied(): void {
  toast("Copied. Paste it into Notes or Messages.", undefined, 2500);
}

type Built = { planned: Planned[]; items: ShoppingItem[]; extras?: { id: string; text: string }[]; cooked: { p: Planned; data: ReturnType<typeof analyse>; perMeal: ReturnType<typeof perPortionOf> }[] };

/** The package as PDF blocks: what's being prepped, the shopping list, then one recipe per page. */
export function packageBlocks(built: Built, opts: { nutrition?: boolean } = {}): Block[] {
  const out: Block[] = [{ t: "title", text: "Meal prep" }, { t: "heading", text: "Prepping" }];
  for (const p of built.planned) out.push({ t: "row", left: p.name, right: `${p.containers} containers`, sub: [/kcal/.test(p.planLabel) ? `${p.planLabel} each` : p.planLabel !== "Original amounts" ? p.planLabel : null, p.note].filter(Boolean).join(" · ") || undefined });
  out.push({ t: "heading", text: "Shopping list" });
  let last = "";
  for (const item of built.items.filter((i) => i.buy.kind !== "pantry")) {
    if (item.category !== last) out.push({ t: "group", text: item.category });
    last = item.category;
    out.push({ t: "row", left: item.name, right: buyText(item), box: true, sub: usesText(item) });
  }
  if (built.extras?.length) {
    out.push({ t: "group", text: "Extras" });
    for (const x of built.extras) out.push({ t: "row", left: x.text, box: true, sub: /\d|\b(?:a|an|one|two|three|four|five|six|dozen|pack|box|bag|case)\b/i.test(x.text) ? undefined : "How many? (no amount given)" });
  }
  const typical = built.items.filter((i) => (i.buy.kind === "package" || i.buy.kind === "each") && !i.buy.verified).map((i) => i.name);
  if (typical.length) out.push({ t: "note", text: `Package sizes for ${typical.slice(0, 6).join(", ")}${typical.length > 6 ? " and others" : ""} are typical U.S. sizes, not checked against the store: buy enough for the weight shown under each item.` });
  const pantry = built.items.filter((i) => i.buy.kind === "pantry");
  if (pantry.length) {
    out.push({ t: "group", text: "Check you have these" });
    for (const item of pantry) out.push({ t: "row", left: item.name, right: buyText(item), box: true });
  }
  for (const { p, data, perMeal } of built.cooked) {
    out.push({ t: "page" }, ...cookBlocks(data, perMeal, p.stepNotes));
    if (p.cookNotes) out.push({ t: "heading", text: "Notes" }, ...p.cookNotes.split(/\n+/).filter((l) => l.trim()).map((l): Block => ({ t: "note", text: l.trim() })));
  }
  // Last: where the numbers come from, so anyone can check them.
  if (opts.nutrition !== false) for (const { data } of built.cooked) out.push({ t: "page" }, ...nutritionBlocks(data));
  return out;
}

/**
 * Everything someone else needs to shop and cook: what's being prepped, the
 * combined shopping list, then each recipe with its amounts written into the
 * steps. Send it as one message, or print / save it as a PDF.
 */
export function PackageScreen(): ReactElement {
  const { settings, recipes, markMade } = useUserData();
  const { engine } = useEngine();
  const { selection } = useShopping();
  const built = useMemo(() => {
    if (!engine || selection.entries.length === 0) return null;
    const planned = plannedRecipes(selection, recipes, settings, engine);
    if (planned.length === 0) return null;
    const merged = combineRecipes(planned.map((p) => p.recipe));
    const list = buildShoppingList(merged, calculateRecipe(merged, engine.db), engine.db, engine.yields, settings.packages);
    const cooked = planned.map((p) => {
      const data = analyse(p.recipe, engine, settings, p.targets);
      return { p, data, perMeal: perPortionOf(data.calc) };
    });
    return { planned, items: list.items, cooked, extras: selection.extras ?? [] };
  }, [engine, selection, recipes, settings]);

  const [pdf, setPdf] = useState<File | "failed" | null>(null);
  const [nutrition, setNutrition] = useState(() => { try { return localStorage.getItem("packet-nutrition") !== "0"; } catch { return true; } });
  useEffect(() => {
    if (!built) return;
    let live = true;
    setPdf(null);
    packagePdf("Recipe package", packageBlocks(built, { nutrition }))
      .then((bytes) => live && setPdf(new File([bytes as BlobPart], "Recipe package.pdf", { type: "application/pdf" })))
      .catch(() => live && setPdf("failed"));
    return () => { live = false; };
  }, [built, nutrition]);

  if (selection.entries.length === 0) return <><BackLink href="#/shopping">Shopping List</BackLink><p className="lead">Add recipes to your shopping list first.</p></>;
  if (!built) return <p className="lead">Putting it together…</p>;
  const text = () =>
    [
      `Meal prep: ${built.planned.length} ${built.planned.length === 1 ? "recipe" : "recipes"}`,
      "",
      listText(built.planned, built.items, selection),
      ...built.cooked.flatMap(({ p, data, perMeal }) => ["", "────────", "", cookText(data, perMeal, p.stepNotes), ...(p.cookNotes ? ["", "Notes:", p.cookNotes] : [])]),
    ].join("\n");
  const toBuy = built.items.filter((i) => i.buy.kind !== "pantry");
  const pantry = built.items.filter((i) => i.buy.kind === "pantry");
  const needs = built.cooked.filter(({ data }) => data.report.status === "needs_review");
  let last = "";
  return (
    <div className="package" data-testid="package">
      <div className="no-print">
        <BackLink href="#/shopping">Shopping list</BackLink>
        <p className="lead">Everything needed to shop and cook: the shopping list, then each recipe with your amounts in the steps, each on its own page.</p>
        {needs.length === 0
          ? <StatusMessage tone="good" title={built.cooked.length === 1 ? "The recipe passes the checks" : built.cooked.length === 2 ? "Both recipes pass the checks" : `All ${built.cooked.length} recipes pass the checks`} testId="packet-status">Each recipe's status is shown with it below.</StatusMessage>
          : <StatusMessage tone="bad" title={`${needs.length} ${needs.length === 1 ? "recipe needs" : "recipes need"} fixing first`} testId="packet-status">The packet can still be shared, but {needs.length === 1 ? "that recipe isn't" : "those recipes aren't"} verified. Each problem is shown next to the recipe below, with a link to fix it.</StatusMessage>}
        <label className="check check--row card" data-testid="packet-nutrition">
          <input type="checkbox" checked={nutrition} onChange={(e) => { setNutrition(e.target.checked); try { localStorage.setItem("packet-nutrition", e.target.checked ? "1" : "0"); } catch { /* private mode */ } }} />
          <span>Include the nutrition pages<span className="row__sub">Where every number comes from, one page per recipe, at the end.</span></span>
        </label>
        <div className="shop-actions" style={{ marginTop: 12 }}>
          <button className="shop-actions__main" data-testid="package-pdf" disabled={!(pdf instanceof File)} onClick={() => { if (pdf instanceof File) void sharePdf(pdf).then((r) => { if (r !== "cancelled") void markMade(built.planned.map((p) => p.recipeId)); }); }}>
            <DownloadIcon /> {pdf === null ? "Getting the PDF ready…" : pdf === "failed" ? "Couldn't make the PDF" : "Share or save PDF"}
          </button>
          <button data-testid="package-share" onClick={() => void shareText("Meal prep", text()).then((r) => { if (r === "copied") alertCopied(); void markMade(built.planned.map((p) => p.recipeId)); })}><ShareIcon /> Send as text</button>
          {!isIOS() && <button data-testid="package-print" onClick={() => { window.print(); void markMade(built.planned.map((p) => p.recipeId)); }}><PrintIcon /> Print</button>}
        </div>
        <p className="footnote footnote--left">The PDF opens the share sheet: send it in Messages, Mail or WhatsApp, save it to Files, or print it. Sharing, saving or printing marks these recipes as made today.</p>
      </div>

      <section className="section package__part">
        <h2 className="package__title">Prepping</h2>
        <div className="card">
          {built.planned.map((p) => (
            <div key={p.recipeId} className="row"><span className="row__label">{p.name}<span className="row__sub">{p.containers} containers{/kcal/.test(p.planLabel) ? ` · ${p.planLabel} each` : p.planLabel !== "Original amounts" ? ` · ${p.planLabel}` : ""}{p.note ? ` · ${p.note}` : ""}</span></span></div>
          ))}
        </div>
      </section>

      <section className="section package__part" data-testid="package-list">
        <h2 className="package__title">Shopping list</h2>
        <div className="card">
          {toBuy.map((item) => {
            const head = item.category !== last ? <div className="list-head">{item.category}</div> : null;
            last = item.category;
            return (
              <div key={item.key}>
                {head}
                <div className="row"><span className="row__label">☐ {item.name}</span><span className="row__value">{buyText(item)}</span></div>
              </div>
            );
          })}
          {(built.extras ?? []).length > 0 && <div className="list-head">Extras</div>}
          {(built.extras ?? []).map((x) => <div key={x.id} className="row"><span className="row__label">☐ {x.text}</span></div>)}
          {pantry.length > 0 && <div className="list-head">Check you have these</div>}
          {pantry.map((item) => <div key={item.key} className="row"><span className="row__label">☐ {item.name}</span><span className="row__value">{buyText(item)}</span></div>)}
        </div>
      </section>

      {built.cooked.map(({ p, data, perMeal }) => (
        <section key={p.recipeId} className="section package__part package__recipe" data-testid="package-recipe">
          <h2 className="package__title">{p.name}</h2>
          <div className="no-print"><PacketStatus recipeId={p.recipeId} data={data} /></div>
          <CookView data={data} perMeal={perMeal} notes={p.stepNotes} forPrint issues={issuesOf(data.report, data.recipe)} />
          {p.cookNotes && (
            <div className="card package__notes" data-testid="package-notes"><div className="empty"><p className="empty__note">Notes</p>{p.cookNotes.split(/\n+/).map((l, i) => <p key={i}>{l}</p>)}</div></div>
          )}
        </section>
      ))}
    </div>
  );
}

function PacketStatus({ recipeId, data }: { recipeId: string; data: ReturnType<typeof analyse> }): ReactElement {
  const st = STATUS_TEXT[data.report.status];
  const issues = issuesOf(data.report, data.recipe);
  return (
    <StatusMessage tone={st.tone} title={st.label} testId="packet-recipe-status">
      {issues.length === 0 ? st.detail : (
        <span className="packet-issues">
          {issues.map((x, i) => <span key={i} className="packet-issue"><strong>{x.what}:</strong> {x.text} <a href={`#/recipes/${encodeURIComponent(recipeId)}/edit`}>Fix it ›</a></span>)}
        </span>
      )}
    </StatusMessage>
  );
}
