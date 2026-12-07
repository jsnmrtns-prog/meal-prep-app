// The combined shopping list: the recipes you've added (each at the plan you
// picked), merged into one list by store section, ticked off as you shop.
import { useEffect, useMemo, useState, type ReactElement } from "react";
import {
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
import { CookView, analyse, buyText, cookBlocks, cookText, nutritionBlocks, perPortionOf, prepared } from "./RecipeReport.tsx";
import { packagePdf, sharePdf, type Block } from "./packagePdf.ts";
import { isIOS } from "./platform.ts";
import { useUserData } from "./store.tsx";
import { BackLink, useEngine, type Engine } from "./ui.tsx";

const EMPTY: ShoppingSelection = { entries: [], checked: [] };

export function useShopping(): {
  selection: ShoppingSelection;
  has: (recipeId: string) => ShoppingSelection["entries"][number] | undefined;
  add: (recipeId: string, presetId: string | null, option?: string | null) => Promise<void>;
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
    add: (id, presetId, option = null) => save({ ...selection, entries: [...selection.entries.filter((e) => e.recipeId !== id), { recipeId: id, presetId, option }] }),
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
    const preset = e.presetId ? settings.presets.find((p) => p.id === e.presetId) : undefined;
    if (!preset) return [{ recipeId: saved.id, name: saved.recipe.name, planLabel: "Original amounts", containers: base.portions, recipe: base, note: null, stepNotes: [] }];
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
  const built = useMemo(() => {
    if (!engine || selection.entries.length === 0) return null;
    const planned = plannedRecipes(selection, recipes, settings, engine);
    if (planned.length === 0) return null;
    const merged = combineRecipes(planned.map((p) => p.recipe));
    const list = buildShoppingList(merged, calculateRecipe(merged, engine.db), engine.db, engine.yields, settings.packages);
    return { planned, items: list.items };
  }, [engine, selection, recipes, settings]);

  if (selection.entries.length === 0) {
    return (
      <>
        <div className="empty-state" data-testid="shopping-empty">
          <p className="lead">No recipes on your shopping list yet.</p>
          <p className="lead">Open a recipe, pick a plan (like 750 kcal), and tap <strong>Add to shopping list</strong>. Add as many recipes as you're prepping, and their ingredients are combined here.</p>
          <a className="primary-action" href="#/recipes">Go to My Recipes</a>
        </div>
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
  let last = "";
  return (
    <div className="shop-layout">
      <section className="section shop-layout__side" data-testid="shopping-recipes">
        <h2 className="section__title">Prepping ({built.planned.length})</h2>
        <div className="card">
          {built.planned.map((p) => (
            <div key={p.recipeId} className="row">
              <a className="row__label" href={`#/recipes/${encodeURIComponent(p.recipeId)}`}>
                {p.name}
                <span className="row__sub">{p.planLabel} · {p.containers} containers{p.note ? ` · ${p.note}` : ""}</span>
              </a>
              <button className="small-button" aria-label={`Remove ${p.name}`} onClick={() => void shop.remove(p.recipeId)}>Remove</button>
            </div>
          ))}
        </div>
      </section>

      <section className="section shop-layout__main" data-testid="shopping-items">
        <h2 className="section__title">To buy ({done} of {toBuy.length} ticked)</h2>
        <div className="card">
          {toBuy.map((item) => {
            const head = item.category !== last ? <div className="list-head">{item.category}</div> : null;
            last = item.category;
            const on = selection.checked.includes(item.key);
            return (
              <div key={item.key}>
                {head}
                <label className={`shop-row${on ? " shop-row--done" : ""}`}>
                  <input type="checkbox" checked={on} onChange={() => void shop.toggle(item.key)} aria-label={item.name} />
                  <span className="shop-row__name">{item.name}<span className="shop-row__sub">uses {weight(item.usableGrams)}{item.buy.kind === "package" && item.buy.leftoverGrams > 0.5 ? ` · ${imperial(item.buy.leftoverGrams)} left over` : ""}</span></span>
                  <span className="shop-row__buy">{buyText(item)}</span>
                </label>
              </div>
            );
          })}
        </div>
      </section>

      <div className="shop-layout__side">
      <ExtrasSection shop={shop} />

      {pantry.length > 0 && (
        <details className="more more--section fold" data-testid="shopping-pantry">
          <summary>Check you have these ({pantry.length})</summary>
          <div className="card">
            {pantry.map((item) => (
              <div key={item.key} className="row"><span className="row__label">{item.name}</span><span className="row__value">{buyText(item)}</span></div>
            ))}
          </div>
        </details>
      )}

      <a className="primary-action" href="#/shopping/package" data-testid="send-to-cook">Share recipe package</a>
      <p className="footnote footnote--tight">This shopping list plus every recipe with its amounts, in one PDF to print or send.</p>

      <div className="actions actions--center">
        <button className="action" onClick={() => void shareText("Shopping list", listText(built.planned, built.items, selection)).then((r) => r === "copied" && alertCopied())}>Share list</button>
        {!isIOS() && <button className="action" onClick={() => window.print()}>Print list</button>}
        {selection.checked.length > 0 && <button className="action" onClick={() => void shop.clearTicks()}>Untick all</button>}
        <button className="action action--danger" onClick={() => { if (window.confirm("Clear the shopping list? Your recipes stay saved.")) void shop.clearAll(); }}>Clear list</button>
      </div>
      <p className="footnote">Package sizes are typical U.S. sizes. Change them under Settings → Packages if your store's differ.</p>
      </div>
    </div>
  );
}

function alertCopied(): void {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = "Copied. Paste it into Notes or Messages.";
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2500);
}

type Built = { planned: Planned[]; items: ShoppingItem[]; extras?: { id: string; text: string }[]; cooked: { p: Planned; data: ReturnType<typeof analyse>; perMeal: ReturnType<typeof perPortionOf> }[] };

/** The package as PDF blocks: what's being prepped, the shopping list, then one recipe per page. */
export function packageBlocks(built: Built): Block[] {
  const out: Block[] = [{ t: "title", text: "Meal prep" }, { t: "heading", text: "Prepping" }];
  for (const p of built.planned) out.push({ t: "row", left: p.name, right: `${p.containers} containers`, sub: [p.planLabel !== "Original amounts" ? `${p.planLabel} each` : null, p.note].filter(Boolean).join(" · ") || undefined });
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
  for (const { data } of built.cooked) out.push({ t: "page" }, ...nutritionBlocks(data));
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
  useEffect(() => {
    if (!built) return;
    let live = true;
    setPdf(null);
    packagePdf("Recipe package", packageBlocks(built))
      .then((bytes) => live && setPdf(new File([bytes as BlobPart], "Recipe package.pdf", { type: "application/pdf" })))
      .catch(() => live && setPdf("failed"));
    return () => { live = false; };
  }, [built]);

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
  let last = "";
  return (
    <div className="package" data-testid="package">
      <div className="no-print">
        <BackLink href="#/shopping">Shopping List</BackLink>
        <p className="lead">Everything needed to shop and cook: the shopping list, then each recipe with your amounts in the steps, each on its own page.</p>
        <button className="primary-action" data-testid="package-pdf" disabled={!(pdf instanceof File)} onClick={() => { if (pdf instanceof File) void sharePdf(pdf).then((r) => { if (r !== "cancelled") void markMade(built.planned.map((p) => p.recipeId)); }); }}>
          {pdf === null ? "Getting the PDF ready…" : pdf === "failed" ? "Couldn't make the PDF" : "Share or save as PDF"}
        </button>
        <p className="footnote footnote--tight">Opens the share sheet: send the PDF in Messages, Mail or WhatsApp, Save to Files, or Print it from there.</p>
        <button className="link-button" data-testid="package-share" onClick={() => void shareText("Meal prep", text()).then((r) => { if (r === "copied") alertCopied(); void markMade(built.planned.map((p) => p.recipeId)); })}>Or send it as a text message instead</button>
        {!isIOS() && <button className="link-button" data-testid="package-print" onClick={() => { window.print(); void markMade(built.planned.map((p) => p.recipeId)); }}>Print it</button>}
        <p className="footnote footnote--left">Sharing, saving or printing the package marks its recipes as made today.</p>
      </div>

      <section className="section package__part">
        <h2 className="package__title">Prepping</h2>
        <div className="card">
          {built.planned.map((p) => (
            <div key={p.recipeId} className="row"><span className="row__label">{p.name}<span className="row__sub">{p.containers} containers{p.planLabel !== "Original amounts" ? ` · ${p.planLabel} each` : ""}{p.note ? ` · ${p.note}` : ""}</span></span></div>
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
          <CookView data={data} perMeal={perMeal} notes={p.stepNotes} forPrint />
          {p.cookNotes && (
            <div className="card package__notes" data-testid="package-notes"><div className="empty"><p className="empty__note">Notes</p>{p.cookNotes.split(/\n+/).map((l, i) => <p key={i}>{l}</p>)}</div></div>
          )}
        </section>
      ))}
    </div>
  );
}
