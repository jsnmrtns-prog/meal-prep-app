// Recipe tools added in 0.14.0: compare plans side by side, adjust amounts by
// hand, your own notes, "made it", printing, and the optional "More nutrition"
// detail (fiber, sugar, sodium, saturated fat; where the macros come from;
// vitamins and minerals).
import { useEffect, useMemo, useState, type ReactElement } from "react";
import {
  calculateRecipe,
  checkTargets,
  nutritionDetail,
  optimizeRecipe,
  recipeIdFor,
  withoutPreferenceReductions,
  type CalcResult,
  type DetailRow,
  type FoodDb,
  type MacroPreset,
  type OptimizedPlan,
  type Recipe,
  type SavedRecipe,
  type Settings,
  type TargetResult,
} from "../engine/index.ts";
import { grams, imperial } from "./format.ts";
import { madeText } from "./Library.tsx";
import { isIOS } from "./platform.ts";
import { listAmount, prepared } from "./RecipeReport.tsx";
import { useShopping } from "./ShoppingScreen.tsx";
import { useUserData } from "./store.tsx";
import { BackLink, go, useEngine, type Engine } from "./ui.tsx";

const r0 = (v: number) => Math.round(v);
const r1 = (v: number) => Math.round(v * 10) / 10;
const perMealGrams = (g: number) => (g < 28 ? grams(g) : `${imperial(g)}`.replace(/\.0 oz/g, " oz"));

/** The option picked on a recipe page ("Use chicken breast instead of thighs"), so Compare and Adjust start from the same plan. */
export const pickedOption = new Map<string, string>();
const pickKey = (recipeId: string, presetId: string) => `${recipeId}|${presetId}`;

/** The plan for a preset as the recipe page shows it: the picked option, else the main plan, else the first option that keeps the targets. */
export function planFor(base: Recipe, preset: MacroPreset, db: FoodDb, bounds: Settings["bounds"], picked?: string | null): { plan: OptimizedPlan | null; label: string | null } {
  const r = optimizeRecipe(base, preset, db, { bounds });
  const opts = r.ok ? r.alternatives : r.options;
  const kind = (t: string) => t.replace(/\d+(?:\.\d+)?/g, "#");
  const chosen = picked ? opts.find((o) => o.title === picked) ?? opts.find((o) => kind(o.title) === kind(picked)) : undefined;
  if (chosen) return { plan: chosen.plan, label: chosen.title };
  if (r.ok) return { plan: r.plan, label: null };
  const keeps = r.options.find((o) => o.keepsTargets) ?? r.options[0];
  return { plan: keeps?.plan ?? null, label: keeps?.title ?? null };
}

// ---------- links on the recipe page ----------

export function RecipeTools({ saved, presetId, choice }: { saved: SavedRecipe; presetId: string | null; choice: string | null }): ReactElement {
  const { settings } = useUserData();
  const id = encodeURIComponent(saved.id);
  useEffect(() => {
    if (!presetId) return;
    if (choice) pickedOption.set(pickKey(saved.id, presetId), choice);
    else pickedOption.delete(pickKey(saved.id, presetId));
  }, [saved.id, presetId, choice]);
  return (
    <div className="tool-links" data-testid="recipe-tools">
      {settings.presets.length > 0 && <a href={`#/recipes/${id}/compare`}>Compare plans</a>}
      <a href={`#/recipes/${id}/adjust${presetId ? `/${presetId}` : ""}`}>Adjust amounts by hand</a>
      {!isIOS() && <button className="link-button link-button--inline" onClick={() => window.print()}>Print</button>}
    </div>
  );
}

export function MadeIt({ saved }: { saved: SavedRecipe }): ReactElement {
  const { markRecipe } = useUserData();
  const today = saved.lastMadeAt && madeText(saved.lastMadeAt) === "today";
  return (
    <button
      className="action"
      data-testid="made-it"
      title={saved.lastMadeAt ? `Last made ${madeText(saved.lastMadeAt)}` : "Not made yet"}
      onClick={() => void markRecipe(saved.id, { lastMadeAt: today ? null : new Date().toISOString() })}
    >
      {today ? "✓ Made today" : saved.lastMadeAt ? `Made it (last: ${madeText(saved.lastMadeAt)})` : "Made it"}
    </button>
  );
}

// ---------- your notes ----------

export function CookNotes({ saved }: { saved: SavedRecipe }): ReactElement {
  const { markRecipe } = useUserData();
  const [text, setText] = useState(saved.cookNotes ?? "");
  const [state, setState] = useState<"idle" | "saved">("idle");
  useEffect(() => setText(saved.cookNotes ?? ""), [saved.id, saved.cookNotes]);
  const save = async () => {
    if (text.trim() === (saved.cookNotes ?? "").trim()) return;
    await markRecipe(saved.id, { cookNotes: text.trim() || null });
    setState("saved");
  };
  return (
    <section className={`section${text.trim() ? "" : " no-print"}`} data-testid="cook-notes">
      <h3 className="section__title">Your notes</h3>
      <div className="card card--form">
        <textarea
          className="input input--area notes-input"
          aria-label="Your notes"
          rows={2}
          maxLength={2000}
          placeholder="Like “cook liked this one” or “double the hot sauce”"
          value={text}
          onChange={(e) => { setText(e.target.value); setState("idle"); }}
          onBlur={() => void save()}
        />
        <p className="print-only notes-print">{text}</p>
      </div>
      <p className="footnote footnote--left">{state === "saved" ? "Saved." : "Saved when you click or tap away. Printed with the recipe in the recipe package."}</p>
    </section>
  );
}

// ---------- More nutrition ----------

function pct(v: number | null): string {
  if (v === null) return "";
  return v < 1 && v > 0 ? "<1%" : `${r0(v)}%`;
}

function amount(row: DetailRow): string {
  const v = row.value;
  if (row.unit === "g") return `${v < 10 ? r1(v) : r0(v)} g`;
  return `${v < 10 ? r1(v) : r0(v)} ${row.unit}`;
}

const BAR_COLOR = { protein: "var(--accent)", carbs: "var(--orange)", fat: "var(--red)" } as const;

export function MoreNutrition({ calc, db }: { calc: CalcResult; db: FoodDb }): ReactElement {
  const d = useMemo(() => nutritionDetail(calc, db), [calc, db]);
  const missingNote = (rows: DetailRow[]) => {
    const names = [...new Set(rows.flatMap((r) => r.missing))];
    return names.length ? `USDA has no value for some nutrients in ${names.slice(0, 4).join(", ")}${names.length > 4 ? ` and ${names.length - 4} more` : ""}; those count as 0, so a total may be a little low.` : null;
  };
  return (
    <div className="more-nutrition" data-testid="more-nutrition">
      <section className="section">
        <h3 className="section__title">Per container</h3>
        <div className="card">
          {d.extras.map((r) => (
            <div key={r.key} className="row"><span className="row__label">{r.label}</span><span className="row__value">{amount(r)}{r.pctDaily !== null && <span className="dv"> · {pct(r.pctDaily)} DV</span>}</span></div>
          ))}
        </div>
        <p className="footnote footnote--left">DV = share of the Daily Value on U.S. nutrition labels (a 2,000 kcal day). {missingNote(d.extras) ?? ""}</p>
      </section>

      <section className="section" data-testid="macro-breakdown">
        <h3 className="section__title">Where the macros come from</h3>
        <div className="card breakdown">
          {d.breakdown.map((m) => (
            <div key={m.key} className="breakdown__macro">
              <p className="breakdown__title"><strong>{m.label}</strong> <span className="breakdown__total">{r0(m.total)} g per container</span></p>
              {m.parts.length === 0 && <p className="breakdown__none">None</p>}
              {m.parts.map((p) => (
                <div key={p.name} className="breakdown__row" title={`${p.name}: ${r1(p.grams)} g (${r0(p.share * 100)}%)`}>
                  <span className="breakdown__name">{p.name}</span>
                  <span className="breakdown__track" aria-hidden="true">
                    <span className="breakdown__bar" style={{ width: `${Math.max(1.5, p.share * 100)}%`, background: BAR_COLOR[m.key] }} />
                  </span>
                  <span className="breakdown__value">{r1(p.grams)} g · {r0(p.share * 100)}%</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      </section>

      {d.micros.length > 0 && (
        <section className="section" data-testid="micros">
          <h3 className="section__title">Vitamins and minerals, per container</h3>
          <div className="card">
            {d.micros.map((r) => (
              <div key={r.key} className="row"><span className="row__label">{r.label}</span><span className="row__value">{amount(r)}<span className="dv"> · {pct(r.pctDaily)} DV</span></span></div>
            ))}
          </div>
          <p className="footnote footnote--left">From USDA FoodData Central, raw/dry weights (cooking can lower some vitamins). {missingNote(d.micros) ?? ""}</p>
        </section>
      )}
    </div>
  );
}

// ---------- Compare plans ----------

interface Column {
  title: string;
  sub: string | null;
  recipe: Recipe;
  calc: CalcResult;
  targets: TargetResult[] | null;
}

export function CompareScreen({ id }: { id: string }): ReactElement {
  const { recipes, settings } = useUserData();
  const { engine, error } = useEngine();
  const saved = recipes.find((r) => r.id === id);
  const columns = useMemo((): Column[] | null => {
    if (!engine || !saved) return null;
    const base = prepared(saved.recipe, settings, engine.db).recipe;
    const cols: Column[] = [{ title: "Original", sub: `${base.portions} servings`, recipe: base, calc: calculateRecipe(base, engine.db), targets: null }];
    for (const preset of settings.presets) {
      try {
        const { plan, label } = planFor(base, preset, engine.db, settings.bounds, pickedOption.get(pickKey(saved.id, preset.id)));
        if (plan) cols.push({ title: `${preset.kcal} kcal`, sub: label ?? `${plan.recipe.portions} meals`, recipe: plan.recipe, calc: plan.calc, targets: plan.targets });
      } catch {
        /* a preset this recipe can't be scaled to is left out */
      }
    }
    return cols;
  }, [engine, saved, settings]);

  if (!saved) return <><BackLink href="#/recipes">My Recipes</BackLink><p className="lead">Recipe not found.</p></>;
  if (error) return <p className="warning">Couldn't load the nutrition data: {error}</p>;
  const back = <BackLink href={`#/recipes/${encodeURIComponent(id)}`}>{saved.recipe.name}</BackLink>;
  if (!columns) return <>{back}<p className="lead">Calculating…</p></>;

  // One row per ingredient line, in the original order; amounts per meal (per serving for the original).
  const lineIds = columns[0]!.recipe.lines.map((l) => l.id);
  const per = (c: Column, lineId: string) => {
    const g = c.calc.lines.find((l) => l.lineId === lineId)?.grams;
    return g === undefined ? null : g / c.calc.portions;
  };
  const nameIn = (c: Column, lineId: string) => c.recipe.lines.find((l) => l.id === lineId)?.name;
  const macros: { key: "kcal" | "protein" | "carbs" | "fat"; label: string; unit: string }[] = [
    { key: "kcal", label: "Calories", unit: "kcal" },
    { key: "protein", label: "Protein", unit: "g" },
    { key: "carbs", label: "Carbs", unit: "g" },
    { key: "fat", label: "Fat", unit: "g" },
  ];
  return (
    <>
      {back}
      <p className="lead">Each plan side by side, per meal (per serving for the original). Amounts in orange changed by more than 10% from the original.</p>
      <div className="compare-wrap" data-testid="compare">
        <table className="compare">
          <thead>
            <tr>
              <th scope="col" className="compare__name">Per meal</th>
              {columns.map((c) => <th key={c.title} scope="col">{c.title}<span className="compare__sub">{c.sub}</span></th>)}
            </tr>
          </thead>
          <tbody>
            {macros.map((m) => (
              <tr key={m.key} className="compare__macro">
                <th scope="row" className="compare__name">{m.label}</th>
                {columns.map((c) => {
                  const t = c.targets?.find((x) => x.key === m.key);
                  return <td key={c.title}>{r0(c.calc.perPortion[m.key].value)} {m.unit}{t ? (t.ok ? " ✓" : " ✗") : ""}</td>;
                })}
              </tr>
            ))}
            <tr className="compare__divider"><td colSpan={columns.length + 1} /></tr>
            {lineIds.map((lid) => {
              const base = per(columns[0]!, lid);
              return (
                <tr key={lid}>
                  <th scope="row" className="compare__name">{nameIn(columns[0]!, lid)}</th>
                  {columns.map((c, i) => {
                    const g = per(c, lid);
                    if (g === null) return <td key={c.title} className="compare__out">left out</td>;
                    const changed = i > 0 && base !== null && base > 0 && Math.abs(g / base - 1) > 0.1 && Math.abs(g - base) >= 1.5;
                    const swapped = i > 0 && nameIn(c, lid) !== nameIn(columns[0]!, lid);
                    return (
                      <td key={c.title} className={changed ? "compare__changed" : undefined}>
                        {perMealGrams(g)}
                        {changed && base ? <span className="compare__sub">{g > base ? "+" : "−"}{r0(Math.abs(g / base - 1) * 100)}%</span> : null}
                        {swapped ? <span className="compare__sub">→ {nameIn(c, lid)}</span> : null}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="footnote footnote--left">✓ meets that plan's target, ✗ misses it. A plan shown with an option name uses that option, as on the recipe page.</p>
    </>
  );
}

// ---------- Adjust amounts by hand ----------

export function AdjustScreen({ id, presetId }: { id: string; presetId: string | null }): ReactElement {
  const { recipes, settings } = useUserData();
  const { engine, error } = useEngine();
  const saved = recipes.find((r) => r.id === id);
  const preset = presetId ? settings.presets.find((p) => p.id === presetId) ?? null : null;
  const start = useMemo((): { recipe: Recipe; label: string } | null => {
    if (!engine || !saved) return null;
    const base = prepared(saved.recipe, settings, engine.db).recipe;
    if (!preset) return { recipe: base, label: "the original amounts" };
    try {
      const { plan, label } = planFor(base, preset, engine.db, settings.bounds, pickedOption.get(pickKey(saved.id, preset.id)));
      return plan ? { recipe: plan.recipe, label: label ? `the ${preset.kcal} kcal plan (${label})` : `the ${preset.kcal} kcal plan` } : { recipe: base, label: "the original amounts" };
    } catch {
      return { recipe: base, label: "the original amounts" };
    }
  }, [engine, saved, settings, preset]);

  if (!saved) return <><BackLink href="#/recipes">My Recipes</BackLink><p className="lead">Recipe not found.</p></>;
  if (error) return <p className="warning">Couldn't load the nutrition data: {error}</p>;
  const back = <BackLink href={`#/recipes/${encodeURIComponent(id)}${presetId ? `/${presetId}` : ""}`}>{saved.recipe.name}</BackLink>;
  if (!start || !engine) return <>{back}<p className="lead">Calculating…</p></>;
  return <>{back}<Adjuster key={`${id}|${presetId}`} saved={saved} start={start.recipe} startLabel={start.label} preset={preset} engine={engine} /></>;
}

function Adjuster({ saved, start, startLabel, preset, engine }: { saved: SavedRecipe; start: Recipe; startLabel: string; preset: MacroPreset | null; engine: Engine }): ReactElement {
  const { recipes, settings, saveRecipe } = useUserData();
  const startCalc = useMemo(() => calculateRecipe(start, engine.db), [start, engine]);
  const startGrams = useMemo(() => new Map(startCalc.lines.map((l) => [l.lineId, l.grams])), [startCalc]);
  // Typed grams for the whole batch, by line; empty = unchanged.
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [name, setName] = useState(`${saved.recipe.name} (my amounts)`);
  const [busy, setBusy] = useState(false);

  const factorOf = (lineId: string): number => {
    const t = typed[lineId];
    const g0 = startGrams.get(lineId) ?? 0;
    if (t === undefined || t.trim() === "") return 1;
    const g = Number(t);
    if (!Number.isFinite(g) || g < 0 || g0 <= 0) return 1;
    return g / g0;
  };
  // Scale each line in its own unit (cups stay cups), so the kitchen amounts still read naturally.
  const edited: Recipe = useMemo(() => ({
    ...start,
    lines: start.lines.map((l) => {
      const f = factorOf(l.id);
      return f === 1 ? l : { ...l, quantity: { ...l.quantity, amount: l.quantity.amount * f } };
    }),
  }), [start, typed]); // eslint-disable-line react-hooks/exhaustive-deps
  const calc = useMemo(() => {
    try {
      return calculateRecipe(edited, engine.db);
    } catch {
      return null;
    }
  }, [edited, engine]);
  const perMeal = calc ? { kcal: calc.perPortion.kcal.value, protein: calc.perPortion.protein.value, carbs: calc.perPortion.carbs.value, fat: calc.perPortion.fat.value } : null;
  const targets = perMeal && preset ? checkTargets(perMeal, preset) : null;
  const missed = targets?.filter((t) => !t.ok) ?? [];
  const changedCount = start.lines.filter((l) => factorOf(l.id) !== 1).length;

  const saveCopy = async () => {
    setBusy(true);
    try {
      const nm = name.trim() || `${saved.recipe.name} (my amounts)`;
      const newId = recipeIdFor(nm, new Set(recipes.map((r) => r.id)));
      // Your preferences are already in these amounts; store them so opening the copy shows what you typed.
      const recipe = withoutPreferenceReductions({ ...edited, id: newId, name: nm }, settings.profile.preferences);
      const sid = await saveRecipe(recipe, "manual");
      go(`/recipes/${encodeURIComponent(sid)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="adjust" data-testid="adjust">
      <p className="lead">Starting from {startLabel}. Type a new weight for anything (for the whole batch of {start.portions}); the numbers update as you type.</p>
      <div className="card adjust__summary" data-testid="adjust-summary">
        {perMeal ? (
          <p className="cook__macros">
            <strong>{r0(perMeal.kcal)} kcal{mark(targets, "kcal")}</strong> · P {r0(perMeal.protein)} g{mark(targets, "protein")} · C {r0(perMeal.carbs)} g{mark(targets, "carbs")} · F {r0(perMeal.fat)} g <span className="cook__per">per container</span>
          </p>
        ) : <p className="warning">Can't calculate these amounts.</p>}
        {preset && missed.length > 0 && <p className="adjust__warn">Misses your {preset.name} plan: {missed.map((t) => `${t.label.toLowerCase()} ${r0(t.value)} (${t.atLeast ? `at least ${r0(t.range.min)}` : `${r0(t.range.min)}–${r0(t.range.max)}`})`).join(", ")}.</p>}
        {preset && missed.length === 0 && perMeal && <p className="adjust__ok">Meets your {preset.name} plan.</p>}
      </div>
      <div className="card adjust__list">
        {start.lines.map((l) => {
          const g0 = startGrams.get(l.id) ?? 0;
          const f = factorOf(l.id);
          const g = g0 * f;
          const line = edited.lines.find((x) => x.id === l.id)!;
          return (
            <div key={l.id} className={`adjust__row${f !== 1 ? " adjust__row--changed" : ""}`}>
              <span className="adjust__name">{l.name}<span className="row__sub">{listAmount(line, g)} · {grams(g / start.portions)} per container</span></span>
              <label className="adjust__input">
                <input className="input" inputMode="decimal" aria-label={`Grams of ${l.name}`} placeholder={String(r0(g0))} value={typed[l.id] ?? ""} onChange={(e) => setTyped({ ...typed, [l.id]: e.target.value })} />
                <span>g</span>
              </label>
            </div>
          );
        })}
      </div>
      <p className="footnote footnote--left">Weights are for the whole batch, raw or dry as the recipe lists them. Leave a box empty to keep its amount.</p>
      <div className="card card--form">
        <label className="field">
          <span className="field__label">Save as a new recipe named</span>
          <input className="input" aria-label="New recipe name" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
      </div>
      <button className="primary-action" disabled={busy || changedCount === 0 || !calc} onClick={() => void saveCopy()}>
        {changedCount === 0 ? "Change an amount to save" : `Save as a new recipe (${changedCount} ${changedCount === 1 ? "change" : "changes"})`}
      </button>
      <p className="footnote footnote--tight footnote--left">Your original recipe stays as it is. The copy opens at these exact amounts under “Original”.</p>
      {changedCount > 0 && <button className="link-button" onClick={() => setTyped({})}>Start over</button>}
    </div>
  );
}

function mark(targets: TargetResult[] | null, key: string): string {
  const t = targets?.find((x) => x.key === key);
  return t ? (t.ok ? " ✓" : " ✗") : "";
}
