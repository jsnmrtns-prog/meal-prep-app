import { useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import type { Block, Run } from "./packagePdf.ts";
import {
  BIG_CHANGE,
  applyPreferences,
  fitSauceToSteps,
  type FoodDb,
  auditRecipe,
  buildShoppingList,
  calculateRecipe,
  cookingSteps,
  describePreset,
  stepsDivide,
  specifiedName,
  approximateNote,
  SAUCE_GROUP,
  summarizeSaved,
  summaryDetails,
  optimizeRecipe,
  portionRecipe,
  type AuditReport,
  MAX_MEALS,
  newId,
  isScaled,
  scaleToServings,
  withMeals,
  type IngredientLine,
  type CalcResult,
  type MacroPreset,
  type OptimizedPlan,
  type Portioning,
  type PreferenceChange,
  type Quantity,
  type Recipe,
  type RecipeStatus,
  type SavedRecipe,
  type Settings,
  type ShoppingItem,
  type ShoppingList,
  type TargetResult,
  type TradeoffOption,
} from "../engine/index.ts";
import { grams, imperial, imperialAtLeast, weight } from "./format.ts";
import { shareText, useShopping } from "./ShoppingScreen.tsx";
import { useUserData } from "./store.tsx";
import { BackLink, Field, MacroTiles, Menu, NumberInput, StatusMessage, Stepper, go, toast, useEngine, type Engine } from "./ui.tsx";
import { AlertIcon, CheckIcon, CompareIcon, FlameIcon, ShoppingIcon, TextSizeIcon, UndoIcon, ChevronLeftIcon, ChevronRightIcon, CrossIcon } from "./icons.tsx";
import { CookNotes, MadeIt, MoreNutrition, RecipeTools } from "./RecipeExtras.tsx";

export const STATUS_TEXT: Record<RecipeStatus, { label: string; tone: "good" | "ok" | "warn" | "bad"; detail: string }> = {
  verified: { label: "Verified", tone: "good", detail: "Every check passed with no assumptions." },
  verified_with_assumptions: { label: "Verified with assumptions", tone: "ok", detail: "Every check passed; some amounts or sizes are assumed (listed below)." },
  checks_pending: { label: "Checks pending", tone: "ok", detail: "Nothing failed, but not every check has run yet." },
  estimate: { label: "Estimate", tone: "warn", detail: "Some ingredients use stand-in foods, so the totals can't be verified. Add product labels to fix this." },
  needs_review: { label: "Needs review", tone: "bad", detail: "A check failed. See the findings below." },
};

export interface Computed {
  recipe: Recipe;
  calc: CalcResult;
  report: AuditReport;
  shopping: ShoppingList;
  portioning: Portioning;
}

export function analyse(recipe: Recipe, { db, yields }: Engine, settings: Settings, targets?: MacroPreset, calc = calculateRecipe(recipe, db)): Computed {
  const shopping = buildShoppingList(recipe, calc, db, yields, settings.packages);
  const portioning = portionRecipe(recipe, calc, yields);
  const plan = { yields, packages: settings.packages, shopping, portioning, checkStepAmounts: !targets && !isScaled(recipe) };
  const report = auditRecipe(recipe, calc, db, settings.profile, targets ? { plan, targets } : { plan });
  return { recipe, calc, report, shopping, portioning };
}

export function prepared(recipe: Recipe, settings: Settings, db?: FoodDb): { recipe: Recipe; changes: PreferenceChange[] } {
  const p = applyPreferences(recipe, settings.profile.preferences);
  if (!db) return p;
  // Make only the sauce the steps use, so the numbers and the shopping list match what's eaten.
  const fit = fitSauceToSteps(p.recipe, db);
  const notes: PreferenceChange[] = fit.fits.map((f) => ({
    lineId: fit.recipe.lines.find((l) => l.group === f.group)!.id,
    ingredient: f.group,
    preference: "Only the sauce you eat",
    action: "reduced",
    detail: `The steps give each serving ${Math.round(f.perServingGrams)} g, so the app makes ${Math.round(f.keptGrams)} g instead of the full ${Math.round(f.madeGrams)} g batch. The macros count only the sauce that's eaten.`,
    needsAttention: false,
  }));
  return { recipe: fit.recipe, changes: [...p.changes, ...notes] };
}

/** Status and per-serving values for a library row; null while loading or if it can't be calculated. */
export function quickSummary(recipe: Recipe, engine: Engine, settings: Settings): { status: RecipeStatus; kcal: number; protein: number; carbs: number; fat: number } | null {
  try {
    const c = analyse(prepared(recipe, settings, engine.db).recipe, engine, settings);
    const pp = c.calc.perPortion;
    return { status: c.report.status, kcal: pp.kcal.value, protein: pp.protein.value, carbs: pp.carbs.value, fat: pp.fat.value };
  } catch {
    return null;
  }
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const r0 = (v: number) => Math.round(v);

/** 1.25 → "1¼", 0.5 → "½", 2 → "2", 1.3 → "1.3". */
function amountText(n: number): string {
  const whole = Math.floor(n + 1e-9);
  const frac = n - whole;
  const glyph = [[0, ""], [0.125, "⅛"], [0.25, "¼"], [1 / 3, "⅓"], [0.375, "⅜"], [0.5, "½"], [0.625, "⅝"], [2 / 3, "⅔"], [0.75, "¾"], [0.875, "⅞"]].find(([v]) => Math.abs(frac - (v as number)) < 1e-6);
  if (glyph) return whole === 0 && glyph[1] ? (glyph[1] as string) : `${whole}${glyph[1]}`;
  return `${r1(n)}`;
}

const UNIT_TEXT: Record<string, string> = { tsp: "tsp", tbsp: "Tbsp", cup: "cup", fl_oz: "fl oz", ml: "mL", l: "L" };
/** "1 cup", "4½ cups". */
const unitText = (unit: string, amount: number) => (unit === "cup" && amount > 1 + 1e-9 ? "cups" : UNIT_TEXT[unit] ?? unit);

/** How the recipe states an amount, e.g. "1¼ tsp", "4 large", "3 lb 4.5 oz (1489 g)". */
function quantityText(q: Quantity, g: number): string {
  if (q.kind === "mass") return weight(g);
  if (q.kind === "volume") return `${amountText(q.amount)} ${unitText(q.unit, q.amount)}`;
  const label = q.portionLabel.replace(/\s*\(.*$/, "");
  return `${amountText(q.amount)} ${label}`;
}

/** What the recipe is, in a sentence or two, worked out from its ingredients and steps. */
function RecipeSummaryCard({ recipe }: { recipe: Recipe }): ReactElement | null {
  const sum = useMemo(() => summarizeSaved(recipe), [recipe]);
  const details = summaryDetails(sum);
  if (!sum.dish && !details && !sum.intro) return null;
  return (
    <div className="recipe-summary" data-testid="recipe-summary">
      {sum.dish && <p className="recipe-summary__dish">{sum.dish}</p>}
      {details && <p className="recipe-summary__details">{details}</p>}
      {sum.intro && <p className="recipe-summary__intro">“{sum.intro}”</p>}
    </div>
  );
}

function RecipeActions({ saved }: { saved: SavedRecipe }): ReactElement {
  const { deleteRecipe, duplicateRecipe, toggleFavorite } = useUserData();
  const id = encodeURIComponent(saved.id);
  return (
    <div className="actions" data-testid="recipe-actions">
      <a className="action" href={`#/recipes/${id}/edit`}>Edit</a>
      <button className="action" onClick={() => void duplicateRecipe(saved.id).then((nid) => go(`/recipes/${encodeURIComponent(nid)}/edit`))}>Duplicate</button>
      <button className="action" onClick={() => void toggleFavorite(saved.id)}>{saved.favorite ? "★ Favorite" : "☆ Favorite"}</button>
      <MadeIt saved={saved} />
      {saved.versions.length > 0 && <a className="action" href={`#/recipes/${id}/versions`}>Versions ({saved.versions.length})</a>}
      <button
        className="action action--danger"
        onClick={() => {
          if (window.confirm(`Delete "${saved.recipe.name}"? This can't be undone (unless you have a backup).`)) void deleteRecipe(saved.id).then(() => go("/recipes"));
        }}
      >
        Delete
      </button>
    </div>
  );
}

export function RecipeVersionsScreen({ id }: { id: string }): ReactElement {
  const { recipes, revertRecipe } = useUserData();
  const saved = recipes.find((r) => r.id === id);
  if (!saved) return <p className="lead">Recipe not found.</p>;
  return (
    <>
      <BackLink href={`#/recipes/${encodeURIComponent(id)}`}>{saved.recipe.name}</BackLink>
      <p className="lead">Earlier versions of this recipe, newest first. Restoring one keeps the current version here too.</p>
      <section className="section">
        <div className="card">
          {saved.versions.map((v, i) => (
            <div key={v.savedAt + i} className="row">
              <span className="row__label">
                {new Date(v.savedAt).toLocaleString()}
                <span className="row__sub">{v.recipe.name} · {v.recipe.portions} servings · {v.recipe.lines.length} ingredients</span>
              </span>
              <button className="small-button" onClick={() => void revertRecipe(id, i).then(() => go(`/recipes/${encodeURIComponent(id)}`))}>Restore</button>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}

// ---------- the recipe screen ----------

type Snapshot = { presetId: string | null; meals: number; choice: number };
/** Undo history per recipe, kept while the app is open (switching plans reloads the screen). */
const undoStacks = new Map<string, Snapshot[]>();
/** What the next load of a recipe screen should open with (meal count and option), after a plan switch or undo. */
const pending = new Map<string, { meals: number; choice: number }>();
const planCache = new WeakMap<OptimizedPlan, { settings: Settings; data: Computed }>();

function planData(plan: OptimizedPlan, engine: Engine, settings: Settings): Computed {
  const hit = planCache.get(plan);
  if (hit && hit.settings === settings) return hit.data;
  const data = analyse(plan.recipe, engine, settings, plan.preset, plan.calc);
  planCache.set(plan, { settings, data });
  return data;
}

/** A finding tied to what it's about: an ingredient, a step, or the recipe as a whole. */
export interface Issue { lineId?: string; step?: number; what: string; text: string; tone: "bad" | "warn" }

/** The problems (failed checks) of a report, placed next to the ingredient or step they're about. */
export function issuesOf(report: AuditReport, recipe: Recipe): Issue[] {
  const out: Issue[] = [];
  for (const a of report.audits) {
    if (a.status !== "fail") continue;
    for (const f of a.findings.slice(0, a.problems)) {
      const quoted = /"([^"]+)"/.exec(f)?.[1];
      const line = quoted ? recipe.lines.find((l) => l.name === quoted) : undefined;
      const stepNo = /\bstep (\d+)\b/i.exec(f)?.[1];
      const text = f.replace(/^Method:\s*/, "").replace(/^Conflicting amounts:\s*/, "");
      const what = /^Conflicting amounts/.test(f) ? `Amounts don't agree${line ? `: ${line.name}` : ""}`
        : /^Method:/.test(f) ? `A step may be missing${line ? `: ${line.name}` : ""}`
        : line ? cap(line.name) : stepNo ? `Step ${stepNo}` : a.name;
      out.push({ ...(line ? { lineId: line.id } : {}), ...(stepNo ? { step: Number(stepNo) } : {}), what, text, tone: "bad" });
    }
  }
  return out;
}

function IssuesPanel({ issues, recipeId }: { issues: Issue[]; recipeId: string }): ReactElement | null {
  if (issues.length === 0) return null;
  return (
    <section className="section issues" data-testid="issues">
      <h3 className="section__title">To fix before cooking ({issues.length})</h3>
      <div className="card">
        {issues.map((x, i) => (
          <div key={i} className="issue">
            <span className="issue__icon"><AlertIcon /></span>
            <span>
              <span className="issue__what">{x.what}</span>
              <span className="issue__text">{x.text}</span>
              <a className="issue__fix" href={`#/recipes/${encodeURIComponent(recipeId)}/edit`}>Fix it in the editor ›</a>
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

function PlanChips({ recipeId, presetId, presets, onPick, customOpen, onCustom }: { recipeId: string; presetId: string | null; presets: MacroPreset[]; onPick: (id: string | null) => void; customOpen: boolean; onCustom: () => void }): ReactElement {
  const items = [{ id: null as string | null, label: "Original", sub: "recipe's own amounts" }, ...presets.map((p) => ({ id: p.id as string | null, label: p.name, sub: `${p.kcal} kcal · ${p.protein.grams} g protein` }))];
  return (
    <div className="plan-chips" role="radiogroup" aria-label="Meal plan" data-testid="preset-picker">
      {items.map((it) => (
        <a
          key={it.id ?? "original"}
          role="radio"
          aria-checked={it.id === presetId}
          className={`plan-chip${it.id === presetId ? " plan-chip--on" : ""}`}
          href={`#/recipes/${encodeURIComponent(recipeId)}${it.id ? `/${it.id}` : ""}`}
          onClick={(e) => { e.preventDefault(); if (it.id !== presetId) onPick(it.id); }}
        >
          {it.label}
          <small>{it.sub}</small>
        </a>
      ))}
      <button type="button" className={`plan-chip${customOpen ? " plan-chip--on" : ""}`} aria-expanded={customOpen} onClick={onCustom} data-testid="custom-targets-toggle">
        Custom…
        <small>your own targets</small>
      </button>
    </div>
  );
}

/** Your own targets for this recipe, saved as a new meal plan so the shopping list can use it. */
function CustomTargets({ base, meals, onSaved }: { base: MacroPreset | null; meals: number; onSaved: (id: string) => void }): ReactElement {
  const { settings, saveSettings } = useUserData();
  const [kcal, setKcal] = useState<number | null>(base?.kcal ?? 600);
  const [protein, setProtein] = useState<number | null>(base?.protein.grams ?? 45);
  const [carbs, setCarbs] = useState<number | null>(base?.carbsMin ?? null);
  const ok = kcal !== null && kcal >= 100 && kcal <= 3000 && protein !== null && protein >= 0 && (carbs === null || carbs >= 0) && 4 * protein + 4 * (carbs ?? 0) <= kcal * 1.05;
  const save = async () => {
    if (!ok) return;
    const same = settings.presets.find((p) => p.kcal === kcal && p.protein.grams === protein && (p.carbsMin ?? null) === carbs && p.protein.mode === "minimum");
    if (same) return onSaved(same.id);
    const p: MacroPreset = { id: newId("p"), name: `${kcal} kcal plan`, kcal, kcalTolerancePct: 2, protein: { grams: protein, mode: "minimum" }, meals };
    if (carbs !== null && carbs > 0) p.carbsMin = carbs;
    await saveSettings({ ...settings, presets: [...settings.presets, p] });
    onSaved(p.id);
  };
  return (
    <div className="card card--form recipe-top__full pop-in" data-testid="custom-targets">
      <Field label="Calories per meal"><NumberInput label="Calories per meal" value={kcal} onChange={setKcal} /></Field>
      <Field label="Protein per meal, at least (g)"><NumberInput label="Protein per meal" value={protein} onChange={setProtein} /></Field>
      <Field label="Carbs per meal, at least (g)" hint="Leave empty for no minimum."><NumberInput label="Carbs per meal" value={carbs} onChange={setCarbs} /></Field>
      {!ok && <p className="warning">Check the numbers: protein and carbs can't add up to more calories than the meal has.</p>}
      <button className="primary-action" disabled={!ok} onClick={() => void save()}>Use these targets</button>
      <p className="footnote">Saved as a meal plan you can pick again, rename or delete under Settings → Meal plans.</p>
    </div>
  );
}

function ChangedSummary({ moved, recipeId, canUndo, onUndo, mealsNote }: { moved: OptimizedPlan["changes"]; recipeId: string; canUndo: boolean; onUndo: () => void; mealsNote: string | null }): ReactElement | null {
  const top = [...moved].sort((a, b) => Math.abs(b.factor - 1) - Math.abs(a.factor - 1)).filter((c) => Math.round((c.factor - 1) * 100) !== 0).slice(0, 4);
  if (top.length === 0 && !mealsNote && !canUndo) return null;
  return (
    <div className="changed recipe-top__full" data-testid="what-changed">
      <span className="changed__title">What changed:</span>
      {mealsNote && <span className="changed__item">{mealsNote}</span>}
      {top.map((c) => <span key={c.lineId} className="changed__item">{cap(c.name)} {pctChange(c.factor)}</span>)}
      {top.length === 0 && !mealsNote && <span className="changed__item">nothing yet</span>}
      <a className="link-button link-button--inline" href={`#/recipes/${encodeURIComponent(recipeId)}/compare`}><CompareIcon /> Compare with original</a>
      {canUndo && <button className="link-button link-button--inline undo-btn" data-testid="undo" onClick={onUndo}><UndoIcon /> Undo</button>}
    </div>
  );
}

export function RecipeReportScreen({ id, presetId }: { id: string; presetId: string | null }): ReactElement {
  const { recipes, settings } = useUserData();
  const saved = recipes.find((r) => r.id === id);
  const recipe = saved?.recipe;
  const { engine, error } = useEngine();
  const shop = useShopping();
  const onList = id ? shop.has(id) : undefined;
  const preset0 = presetId ? settings.presets.find((p) => p.id === presetId) ?? null : null;
  const baseMeals = preset0?.meals ?? recipe?.portions ?? 1;
  const key = `${id}|${presetId}`;
  const [start] = useState(() => {
    const p = pending.get(key);
    pending.delete(key);
    return p ?? null;
  });
  const [meals, setMealsState] = useState<number>(() => start?.meals ?? (onList && onList.presetId === presetId ? onList.meals : undefined) ?? baseMeals);
  const [choice, setChoice] = useState(start?.choice ?? -1);
  const [customOpen, setCustomOpen] = useState(false);
  const [cooking, setCooking] = useState(false);
  const [, bump] = useState(0);
  const preset = preset0 ? withMeals(preset0, meals) : null;
  const prep = useMemo(() => (recipe && engine ? prepared(recipe, settings, engine.db) : null), [recipe, settings, engine]);
  const view = useMemo(() => {
    if (!engine || !prep) return null;
    try {
      if (!preset) return { kind: "original" as const, data: analyse(scaleToServings(prep.recipe, meals), engine, settings) };
      return { kind: "scaled" as const, result: optimizeRecipe(prep.recipe, preset, engine.db, { bounds: settings.bounds }) };
    } catch (e) {
      return { kind: "error" as const, message: e instanceof Error ? e.message : String(e) };
    }
    // preset is rebuilt each render; its inputs are preset0 and meals.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, prep, preset0, meals, settings]);
  // Open on the option the shopping list uses for this recipe, if one was picked before.
  const restored = useRef<string | null>(null);
  useEffect(() => {
    if (view?.kind !== "scaled" || start) return;
    if (restored.current === key) return;
    restored.current = key;
    const opt = onList?.presetId === presetId ? onList?.option : null;
    const list = view.result.ok ? view.result.alternatives : view.result.options;
    const kind = (t: string) => t.replace(/\d+(?:\.\d+)?/g, "#");
    const exact = opt ? list.findIndex((o) => o.title === opt) : -1;
    setChoice(opt ? (exact >= 0 ? exact : list.findIndex((o) => kind(o.title) === kind(opt))) : -1);
  }, [view, key, presetId, onList, start]);

  if (!saved || !recipe || !prep) return <><BackLink href="#/recipes">Recipes</BackLink><p className="lead">Recipe not found.</p></>;
  if (presetId && !preset0) return <><BackLink href={`#/recipes/${encodeURIComponent(id)}`}>{recipe.name}</BackLink><p className="lead">That meal plan was deleted. Pick another one.</p></>;
  if (error) return <p className="warning">Couldn't load the nutrition data: {error}</p>;

  const stack = undoStacks.get(id) ?? [];
  const remember = () => {
    undoStacks.set(id, [...stack, { presetId, meals, choice }].slice(-20));
  };
  const listChoices = view && view.kind === "scaled" ? (view.result.ok ? view.result.alternatives : view.result.options) : [];
  const pickedTitle = choice >= 0 ? listChoices[choice]?.title ?? null : null;
  const sameOnList = onList && onList.presetId === presetId;
  const setMeals = (n: number) => {
    if (n === meals) return;
    remember();
    setMealsState(n);
    setChoice(-1);
    if (sameOnList) void shop.setMeals(id, n === baseMeals ? null : n);
  };
  const switchPlan = (pid: string | null) => {
    remember();
    const nextBase = pid ? settings.presets.find((p) => p.id === pid)?.meals ?? meals : recipe.portions;
    // Keep the meal count you chose; a fresh screen starts at the plan's own count.
    pending.set(`${id}|${pid}`, { meals: meals !== baseMeals ? meals : nextBase, choice: -1 });
    go(`/recipes/${encodeURIComponent(id)}${pid ? `/${pid}` : ""}`);
  };
  const undo = () => {
    const prev = stack.at(-1);
    if (!prev) return;
    undoStacks.set(id, stack.slice(0, -1));
    if (prev.presetId !== presetId) {
      pending.set(`${id}|${prev.presetId}`, { meals: prev.meals, choice: prev.choice });
      go(`/recipes/${encodeURIComponent(id)}${prev.presetId ? `/${prev.presetId}` : ""}`);
      return;
    }
    setMealsState(prev.meals);
    setChoice(prev.choice);
    if (sameOnList) void shop.setMeals(id, prev.meals === baseMeals ? null : prev.meals);
    bump((x) => x + 1);
  };

  // What's shown: the plan (or original) at this meal count.
  let data: Computed | null = null;
  let plan: OptimizedPlan | undefined;
  let picked: TradeoffOption | undefined;
  let choices: TradeoffOption[] = [];
  if (view?.kind === "original") data = view.data;
  if (view?.kind === "scaled" && engine) {
    const result = view.result;
    choices = result.ok ? result.alternatives : result.options;
    picked = choice >= 0 ? choices[choice] : undefined;
    plan = result.ok && !picked ? result.plan : picked?.plan;
    if (plan) data = planData(plan, engine, settings);
  }
  const issues = data ? issuesOf(data.report, data.recipe) : [];
  const perMeal = plan ? plan.perMeal : data ? perPortionOf(data.calc) : null;
  const tiles = perMeal
    ? (["kcal", "protein", "carbs", "fat"] as const).map((k) => ({ key: k, label: k === "kcal" ? "Calories" : cap(k), value: perMeal[k], unit: k === "kcal" ? "kcal" : "g", met: plan?.targets.find((t) => t.key === k)?.ok }))
    : [];
  const s = data ? STATUS_TEXT[data.report.status] : null;
  const pick = (i: number) => {
    remember();
    setChoice(i);
    // Keep the shopping list on the same plan as this page.
    if (sameOnList) void shop.setOption(saved.id, i >= 0 ? choices[i]!.title : null);
    window.scrollTo(0, 0);
  };
  const mealsNote = meals !== baseMeals ? `${meals} meals instead of ${baseMeals}` : null;

  const header = (
    <>
      <BackLink href="#/recipes">Recipes</BackLink>
      <h2 className="food-title">{saved.favorite ? "★ " : ""}{recipe.name}</h2>
      <RecipeSummaryCard recipe={saved.recipe} />
      <div className="recipe-top" data-testid="recipe-top">
        <div className="meals-row">
          <span className="meals-row__label">
            How many meals?
            <span className="meals-row__sub">{preset0 ? `${preset0.name} makes ${preset0.meals}` : `The recipe makes ${recipe.portions}`}</span>
          </span>
          <Stepper value={meals} onChange={setMeals} min={1} max={MAX_MEALS} label="Number of meals" unit="meals" testId="meals-stepper" />
        </div>
        <div>
          <PlanChips recipeId={saved.id} presetId={presetId} presets={settings.presets} onPick={switchPlan} customOpen={customOpen} onCustom={() => setCustomOpen(!customOpen)} />
          {preset && <p className="footnote footnote--left" data-testid="preset-line">{preset.name}: {describePreset(preset)} · calories ±{preset.kcalTolerancePct}%</p>}
        </div>
        {customOpen && <CustomTargets base={preset0} meals={meals} onSaved={(pid) => { setCustomOpen(false); switchPlan(pid); }} />}
        {tiles.length > 0 && <div className="recipe-top__full"><MacroTiles tiles={tiles} testId="per-meal-tiles" /><p className="footnote footnote--left footnote--tight">Per meal, {data ? `${data.portioning.portions} containers` : ""}.</p></div>}
        <ChangedSummary moved={plan ? plan.changes.filter((c) => c.lever !== "fixed") : []} recipeId={saved.id} canUndo={stack.length > 0} onUndo={undo} mealsNote={mealsNote} />
        <div className="action-bar recipe-top__full">
          <AddToList recipeId={saved.id} presetId={presetId} option={pickedTitle} meals={meals === baseMeals ? null : meals} />
          <button className="secondary-action" data-testid="cook-mode" disabled={!data} onClick={() => setCooking(true)}><FlameIcon /> Cook mode</button>
          <Menu testId="recipe-menu">
            <RecipeActions saved={saved} />
            <hr />
            <RecipeTools saved={saved} presetId={presetId} choice={pickedTitle} />
            <a href="#/settings/preferences">Ingredient preferences (leave out, use less)</a>
          </Menu>
        </div>
      </div>
      {s && data && (
        <StatusMessage tone={s.tone} title={s.label} testId="status-top">
          {issues.length > 0 ? `${issues.length} ${issues.length === 1 ? "thing needs" : "things need"} fixing before you cook. Each is listed below with its fix.` : s.detail}
        </StatusMessage>
      )}
      {data && <IssuesPanel issues={issues} recipeId={saved.id} />}
    </>
  );
  if (!view || !engine) return <>{header}<p className="lead">Calculating…</p></>;
  if (view.kind === "error") return <>{header}<p className="warning">Couldn't calculate this recipe: {view.message}</p></>;

  const cook = (d: Computed, pm: PerMeal, notes: string[], targets?: TargetResult[]) => (
    <CookView data={d} perMeal={pm} notes={notes} targets={targets} issues={issues} cooking={cooking} onCloseCook={() => setCooking(false)} />
  );

  if (view.kind === "original") {
    const d = view.data;
    return (
      <>
        {header}
        {cook(d, perPortionOf(d.calc), [])}
        <Fold title="Shopping list" testId="shopping-fold"><ShoppingSection shopping={d.shopping} titled={false} /></Fold>
        <Fold title="Nutrition & checks" testId="details-fold">
          <p className="lead">{d.recipe.portions} servings · {r0(d.calc.batchGrams)} g of ingredients (raw/dry)</p>
          <StatusCard report={d.report} />
          <PerPortion calc={d.calc} printed={meals === recipe.portions ? recipe.printedPerServing : undefined} title="Per serving" />
          <PreferenceSection changes={prep.changes} />
          <IngredientSection data={d} />
          <ContainerSection portioning={d.portioning} calc={d.calc} />
          <AuditSection report={d.report} />
        </Fold>
        <Fold title="More nutrition" testId="more-fold"><MoreNutrition calc={d.calc} db={engine.db} /></Fold>
        <CookNotes saved={saved} />
        <NotesSection notes={recipe.notes} />
        <SourceSection recipe={recipe} />
      </>
    );
  }

  const result = view.result;
  return (
    <>
      {header}
      {!result.ok && !picked && (
        <>
          <StatusMessage tone="bad" title={`${preset!.name} can't be met with this recipe`} testId="conflict">
            {result.conflicts.join(" ")}
          </StatusMessage>
          <p className="footnote footnote--left footnote--tight">
            Why: the app only moves the main protein, the carb and the added fat, within limits that keep it the same dish, and it won't show a plan that misses your targets.
            {choices.length > 0 ? " Each option below has been fully recalculated and checked; pick one, change the meal count, or set custom targets." : " Try another meal plan or custom targets."}
          </p>
        </>
      )}
      {picked && (
        <StatusMessage tone={picked.keepsTargets ? "ok" : "warn"} title={`Option: ${picked.title}`} testId="picked-option" action={<button className="link-button" onClick={() => pick(-1)}>{result.ok ? "‹ Back to the main plan" : "‹ Back to all options"}</button>}>
          {picked.detail}{!picked.keepsTargets ? " This changes your plan for this recipe only." : ""}
        </StatusMessage>
      )}
      {!plan && choices.length > 0 && <OptionsSection options={choices} onPick={pick} heading="Options" />}
      {plan && data && (
        <PlanView
          plan={plan}
          data={data}
          engine={engine}
          recipe={recipe}
          cookView={cook(data, plan.perMeal, plan.stepNotes.filter((n) => !/^Divide into /.test(n)), plan.targets)}
          options={!picked && choices.length > 0 ? <OptionsSection options={choices} onPick={pick} heading="Other options" /> : null}
        />
      )}
      {plan && <CookNotes saved={saved} />}
      {!result.ok && choices.length === 0 && <p className="lead">No option within the app's limits works for this recipe and plan.</p>}
    </>
  );
}

function PlanView({ plan, data, engine, recipe, options, cookView }: { plan: OptimizedPlan; data: Computed; engine: Engine; recipe: Recipe; options: ReactElement | null; cookView: ReactElement }): ReactElement {
  const moved = plan.changes.filter((c) => c.lever !== "fixed");
  const big = moved.filter((c) => c.factor < BIG_CHANGE.below || c.factor > BIG_CHANGE.above);
  return (
    <>
      {big.length > 0 && (
        <StatusMessage tone="warn" title="Big change from the original" testId="big-change">
          {big.map((c) => `${cap(c.name)}: ${pctChange(c.factor)} per meal.`).join(" ")} {options ? "The options below change the dish less." : "No option that changes the dish less was found."}
        </StatusMessage>
      )}
      {options}
      {cookView}
      <Fold title="Shopping list" testId="shopping-fold"><ShoppingSection shopping={data.shopping} titled={false} /></Fold>
      <Fold title="Nutrition & checks" testId="details-fold">
        <StatusCard report={data.report} />
        <section className="section" data-testid="targets">
          <h3 className="section__title">Per meal vs. your targets</h3>
          <div className="card">
            {plan.targets.map((t) => <TargetRow key={t.key} t={t} />)}
            {!plan.targets.some((t) => t.key === "carbs") && <div className="row"><span className="row__label">Carbs</span><span className="row__value">{r1(plan.perMeal.carbs)} g</span></div>}
            <div className="row"><span className="row__label">Fat</span><span className="row__value">{r1(plan.perMeal.fat)} g</span></div>
          </div>
          <p className="footnote">Recalculated from USDA data after rounding to kitchen amounts, then re-checked by audit 4.</p>
        </section>
        <section className="section" data-testid="changes">
          <h3 className="section__title">What changed, per meal</h3>
          <div className="card">
            {moved.map((c) => (
              <div key={c.lineId} className="ingredient">
                <div className="ingredient__top">
                  <span>{cap(c.name)}</span>
                  <span className="ingredient__grams">{pctChange(c.factor)}</span>
                </div>
                <div className="ingredient__meta">
                  {c.afterGramsPerMeal < 28 && c.beforeGramsPerMeal < 28
                    ? `${grams(c.beforeGramsPerMeal)} → ${grams(c.afterGramsPerMeal)}`
                    : `${imperial(c.beforeGramsPerMeal)} → ${imperial(c.afterGramsPerMeal)} (${grams(c.beforeGramsPerMeal)} → ${grams(c.afterGramsPerMeal)})`}
                </div>
                <div className="ingredient__source">{REASON[c.lever]}{c.swappedFrom ? ` · swapped from ${c.swappedFrom}` : ""}</div>
              </div>
            ))}
          </div>
          <p className="footnote">Everything else keeps its original amount per meal, rounded to kitchen sizes. How it was solved: {plan.method}.</p>
        </section>
        <IngredientSection data={data} title={`Ingredients (${plan.recipe.portions} meals)`} />
        <ContainerSection portioning={data.portioning} calc={data.calc} />
        <AuditSection report={data.report} />
      </Fold>
      <Fold title="More nutrition" testId="more-fold"><MoreNutrition calc={data.calc} db={engine.db} /></Fold>
      <NotesSection notes={recipe.notes} />
    </>
  );
}

function AddToList({ recipeId, presetId, option, meals }: { recipeId: string; presetId: string | null; option: string | null; meals: number | null }): ReactElement {
  const shop = useShopping();
  const { settings } = useUserData();
  const on = shop.has(recipeId);
  const label = (id: string | null) => (id ? settings.presets.find((p) => p.id === id)?.name ?? "a plan" : "original amounts");
  if (on && on.presetId === presetId && (on.meals ?? null) === meals) {
    return (
      <div className="add-list add-list--on" data-testid="add-to-list">
        <span><CheckIcon /> On your shopping list</span>
        <button className="link-button" onClick={() => { const prev = on; void shop.remove(recipeId).then(() => toast("Removed from the shopping list.", { label: "Undo", run: () => void shop.add(prev.recipeId, prev.presetId, prev.option ?? null, prev.meals ?? null) })); }}>Remove</button>
      </div>
    );
  }
  return (
    <button className="primary-action add-list" data-testid="add-to-list" onClick={() => void shop.add(recipeId, presetId, option, meals).then(() => toast(on ? "Shopping list updated." : "Added to your shopping list.", { label: "View", run: () => go("/shopping") }))}>
      <ShoppingIcon /> {on ? "Update the list" : "Add to list"}
    </button>
  );
}

function Fold({ title, testId, children }: { title: string; testId: string; children: ReactNode }): ReactElement {
  return (
    <details className="more more--section fold" data-testid={testId}>
      <summary>{title}</summary>
      <div className="fold__body">{children}</div>
    </details>
  );
}

export const perPortionOf = (calc: CalcResult) => ({ kcal: calc.perPortion.kcal.value, protein: calc.perPortion.protein.value, carbs: calc.perPortion.carbs.value, fat: calc.perPortion.fat.value });

/** A count label as you'd say it: "1 lime yields" → "lime", "slice (2/3 oz)" → "slices". */
function countLabel(label: string, n: number): string {
  let l = label.replace(/\s*\(.*$/, "").replace(/^1\s+/, "").replace(/\s+yields?$/i, "").replace(/,.*$/, "").trim();
  // USDA labels like "slice 12 oz pkg" or "slice raw": just the piece.
  const first = l.match(/^(slice|piece|strip|link|patty|clove|stalk|sprig|leaf|wedge|scoop|fillet|breast|thigh|drumstick|wing|egg|tortilla|wrap|bun|can)s?\b/i);
  if (first) l = first[1]!.toLowerCase();
  // "sweetpotato" (USDA's spelling) reads as "sweet potato".
  l = l.replace(/^sweetpotato/i, "sweet potato");
  if (n > 1) {
    const words = l.split(" ");
    const last = words.at(-1)!;
    let plural = last;
    if (/^(?:slice|piece|clove|lime|lemon|orange|bun|tortilla|wrap|strip|fillet|breast|thigh|can|stalk|sprig|pepper|onion|carrot|apple|banana|avocado|egg|cucumber|zucchini|shallot|scallion|jalapeño|jalapeno|bagel|muffin|link|sausage|bunch|head|jar|box|bag|packet|block)$/i.test(last)) plural = /(?:ch|sh)$/.test(last) ? `${last}es` : `${last}s`;
    else if (/^(?:potato|tomato)$/i.test(last)) plural = `${last}es`;
    else if (/^leaf$/i.test(last)) plural = "leaves";
    else if (/^patty$/i.test(last)) plural = "patties";
    l = [...words.slice(0, -1), plural].join(" ");
  }
  return l;
}

/** The amount as written into a cooking step or the ingredient list. */
function cookAmount(line: IngredientLine, g: number, inStep = false, dryGrams?: number): string {
  const q = line.quantity;
  // "Cook rice (4½ cups)" would read as 4½ cups uncooked: say it's cooked, and how much dry rice makes it.
  if (inStep && dryGrams !== undefined && dryGrams > 0) {
    const cooked = q.kind === "volume" ? `${amountText(q.amount)} ${unitText(q.unit, q.amount)}` : g >= 100 ? `${imperial(g)} / ${grams(g)}` : grams(g);
    const isRice = /\brice\b/i.test(line.name);
    const cups = Math.round((dryGrams / 185) * 4) / 4;
    return `${cooked} cooked, from about ${isRice ? `${amountText(cups)} ${cups > 1 ? "cups" : "cup"} (${imperial(dryGrams)})` : imperial(dryGrams)} uncooked`.replace(/\.0 oz/g, " oz");
  }
  // In a step that says "cooked rice", say the amount is uncooked; the list already names it.
  const dry = inStep && /\b(?:uncooked|dry|dried)\b/i.test(line.name) && /\b(?:rice|pasta|noodles|quinoa|oats|couscous|lentils|beans)\b/i.test(line.name) ? " uncooked" : "";
  if (q.kind === "mass") return `${g >= 100 ? (inStep ? `${imperial(g)} / ${grams(g)}` : weight(g)) : grams(g)}${dry}`.replace(/\.0 oz/g, " oz");
  if (q.kind === "volume") return volumeText(q.amount, q.unit);
  // Canned food counted drained: the cans are how it's bought, the drained weight is what's counted.
  if (inStep && /\bdrained\b/i.test(q.portionLabel)) return `${amountText(q.amount)} ${countLabel(q.portionLabel, q.amount)}, drained: ${imperial(g)}`.replace(/\.0 oz/g, " oz");
  return `${amountText(q.amount)} ${countLabel(q.portionLabel, q.amount)}`;
}

/** How the cooked weight was estimated: what changes weight in cooking, and that weighing the batch is exact. */
function yieldText(p: Portioning): string {
  const changes = p.lines.filter((l) => l.rawGrams > 0 && Math.abs(l.cookedGrams - l.rawGrams) > 0.5).map((l) => {
    const pctTxt = `${Math.round((l.cookedGrams / l.rawGrams) * 100)}%`;
    return /twice/.test(l.basis) ? `${l.name} is partly taken up by the pasta or rice` : `${l.name} ${l.cookedGrams < l.rawGrams ? "cooks down" : "grows"} to ${pctTxt}`;
  });
  const rest = "everything else is assumed to keep its weight (no water added, none boiled off)";
  return `${changes.length ? `${changes.join("; ")}; ` : ""}${rest}. Weigh the finished batch for exact portions; the nutrition doesn't change, only the weight per container.`;
}

/** "about 12.6 oz each", or with add-ons "about 11 oz each, plus the cheese on top and the salsa on the side". */
export function eachText(p: Portioning): string {
  if (p.addOns.length === 0) return `about ${weight(p.perContainerGrams)} each`;
  const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
  const tops = list(p.addOns.filter((a) => a.where === "top").map((a) => a.name));
  const sides = list(p.addOns.filter((a) => a.where === "side").map((a) => a.name));
  return `about ${weight(p.perContainerMainGrams)} each, plus ${[tops ? `${tops} on top` : "", sides ? `${sides} on the side` : ""].filter(Boolean).join(" and ")}`;
}

/** "¼ Tbsp" reads as "¾ tsp", "⅛ cup" as "2 Tbsp": the spoon you'd actually use. */
function volumeText(amount: number, unit: string): string {
  if (unit === "tbsp" && amount < 1 - 1e-9) return volumeText(amount * 3, "tsp");
  if (unit === "cup" && amount < 0.25 - 1e-9) return volumeText(amount * 16, "tbsp");
  return `${amountText(amount)} ${unitText(unit, amount)}`;
}

/** The words that tell two lines apart ("red", "green" of the bell peppers). */
function shortName(name: string, others: string[]): string {
  const words = name.split(/\s+/);
  const rest = words.filter((w) => !others.every((o) => o.toLowerCase().split(/\s+/).includes(w.toLowerCase())));
  return (rest.length ? rest : words).join(" ");
}

/**
 * The text inside the brackets for an amount in a step: the amount, its share, the amount per
 * container ("Top each with cheese (2 Tbsp each)"), or the amounts of every line it names.
 */
export function stepAmountText(p: { lineId: string; share?: { at: number; of: number }; each?: number; with?: string[] }, lineOf: Map<string, IngredientLine>, gramsOf: Map<string, number>, dry: Map<string, number>): string {
  const one = (id: string) => {
    const line = lineOf.get(id)!;
    const g = gramsOf.get(id) ?? 0;
    if (p.each && p.each > 1) {
      const q = line.quantity;
      const scaled: IngredientLine = { ...line, quantity: { ...q, amount: q.amount / p.each } as IngredientLine["quantity"] };
      const g1 = g / p.each;
      const kitchen = q.kind === "mass" ? (g1 >= 28 ? imperial(g1) : grams(g1)) : `${cookAmount(scaled, g1)}${q.kind === "volume" || q.kind === "count" ? ` / ${grams(g1)}` : ""}`;
      return `${kitchen} each; ${cookAmount(line, g)} in all`.replace(/\.0 oz/g, " oz");
    }
    return cookAmount(line, g, true, dry.get(id));
  };
  if (p.with?.length) {
    const ids = [p.lineId, ...p.with];
    const names = ids.map((id) => lineOf.get(id)!.name);
    return ids.map((id, k) => `${one(id)} ${shortName(names[k]!, names.filter((_, j) => j !== k))}`).join(", ");
  }
  return shareOf(p, one(p.lineId));
}

/** An amount part of a step: the amount, or its share when the steps use one amount in several places. */
function shareOf(p: { share?: { at: number; of: number } }, amount: string): string {
  if (!p.share) return amount;
  const part = p.share.of === 2 ? "half" : p.share.of === 3 ? "a third" : p.share.of === 4 ? "a quarter" : `1/${p.share.of}`;
  if (p.share.at === 1) return `${amount} in all; about ${part} here`;
  return p.share.at === p.share.of ? "the rest" : `about ${part}`;
}

type PerMeal = { kcal: number; protein: number; carbs: number; fat: number };

/** The line's name with the detail its nutrition depends on ("97% lean ground beef"). */
const specName = (data: Computed, l: IngredientLine) => specifiedName(l.name, data.calc.lines.find((c) => c.lineId === l.id)?.food.description ?? "");

/** The recipe's steps, then the app's "divide into containers" step (if the recipe has none), then storage last. */
function ordered<T extends { added?: "prep" | "store" }>(steps: T[], divide: string | null): (T | string)[] {
  return [...steps.filter((s) => s.added !== "store"), ...(divide ? [divide] : []), ...steps.filter((s) => s.added === "store")];
}

/** For the ingredient list: cups, spoons and pieces also get their weight, so nothing is left to guess. */
export function listAmount(line: IngredientLine, g: number): string {
  const base = cookAmount(line, g);
  if (line.quantity.kind === "mass" || !(g > 0)) return base;
  const w = g >= 100 ? imperial(g) : grams(g);
  const state = line.state === "cooked" ? " cooked" : line.quantity.kind === "count" && /\bdrained\b/i.test(line.quantity.portionLabel) ? " drained" : "";
  return `${base} (${w}${state})`.replace(/\.0 oz/g, " oz");
}

/** Cooked rice and pasta lines → the dry grams that make them (from the shopping list's conversion). */
function dryOf(data: Computed): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of data.shopping.purchase) {
    const line = data.recipe.lines.find((l) => l.id === p.lineId);
    if (line && /^(?:uncooked |dry )/.test(p.name) && !/\b(?:uncooked|dry|dried|raw)\b/i.test(line.name)) out.set(p.lineId, p.usableGrams);
  }
  return out;
}

/** The cooking view as plain text, for sharing. */
export function cookText(data: Computed, perMeal: PerMeal, notes: string[] = []): string {
  const recipe = data.recipe;
  const gramsOf = new Map(data.calc.lines.map((l) => [l.lineId, l.grams]));
  const lineOf = new Map(recipe.lines.map((l) => [l.id, l]));
  const dry = dryOf(data);
  const amt = (id: string, inStep = false) => cookAmount(lineOf.get(id)!, gramsOf.get(id) ?? 0, inStep, inStep ? dry.get(id) : undefined);
  const steps = cookingSteps(recipe, data.portioning.portions, gramsOf);
  const stepText = (st: (typeof steps)[number]) =>
    st.parts.map((p) => (p.kind === "text" ? p.text : ` (${stepAmountText(p, lineOf, gramsOf, dry)})`)).join("") + (st.also.length ? ` Also: ${st.also.map((id) => `${lineOf.get(id)!.name} (${amt(id)})`).join(", ")}.` : "");
  return [
    recipe.name,
    `Makes ${data.portioning.portions} containers, ${eachText(data.portioning)} (estimated) · ${r0(perMeal.kcal)} kcal · P ${r0(perMeal.protein)} g · C ${r0(perMeal.carbs)} g · F ${r0(perMeal.fat)} g per container`,
    ...notes,
    "",
    "Ingredients",
    ...recipe.lines.map((l) => `• ${specName(data, l)}: ${listAmount(l, gramsOf.get(l.id) ?? 0)}`),
    "",
    "Steps",
    ...ordered(steps, stepsDivide(recipe) ? null : `Divide into ${data.portioning.portions} containers, ${eachText(data.portioning)} (an estimate: weigh the finished batch for exact portions).`).map((st, i) => `${i + 1}. ${typeof st === "string" ? st : stepText(st)}`),
  ].join("\n");
}

/** The cooking view as PDF blocks, for the recipe package. */
export function cookBlocks(data: Computed, perMeal: PerMeal, notes: string[] = []): Block[] {
  const recipe = data.recipe;
  const gramsOf = new Map(data.calc.lines.map((l) => [l.lineId, l.grams]));
  const lineOf = new Map(recipe.lines.map((l) => [l.id, l]));
  const dry = dryOf(data);
  const amt = (id: string, inStep = false) => cookAmount(lineOf.get(id)!, gramsOf.get(id) ?? 0, inStep, inStep ? dry.get(id) : undefined);
  const steps = cookingSteps(recipe, data.portioning.portions, gramsOf);
  const out: Block[] = [
    { t: "title", text: recipe.name },
    { t: "sub", text: `Makes ${data.portioning.portions} containers, ${eachText(data.portioning)} (estimated: weigh the finished batch)` },
    { t: "sub", text: `Per container: ${r0(perMeal.kcal)} kcal · Protein ${r0(perMeal.protein)} g · Carbs ${r0(perMeal.carbs)} g · Fat ${r0(perMeal.fat)} g` },
    { t: "heading", text: "Ingredients" },
  ];
  let lastGroup: string | undefined = "\u0000";
  for (const l of recipe.lines) {
    if (l.group !== lastGroup && l.group) out.push({ t: "group", text: l.group });
    lastGroup = l.group;
    out.push({ t: "row", left: specName(data, l), right: listAmount(l, gramsOf.get(l.id) ?? 0), sub: l.optional ? "optional" : undefined });
  }
  for (const n of notes) out.push({ t: "note", text: n });
  out.push({ t: "heading", text: "Steps" });
  ordered(steps, stepsDivide(recipe) ? null : "divide").forEach((st, i) => {
    if (typeof st === "string") {
      out.push({ t: "step", n: i + 1, runs: [{ text: "Divide into " }, { text: `${data.portioning.portions} containers`, bold: true }, { text: `, ${eachText(data.portioning)} (an estimate: weigh the finished batch for exact portions).` }] });
      return;
    }
    const runs: Run[] = st.parts.map((p) => (p.kind === "text" ? { text: p.text } : { text: ` (${stepAmountText(p, lineOf, gramsOf, dry)})`, bold: true }));
    if (st.also.length) runs.push({ text: ` Also: ${st.also.map((id) => `${lineOf.get(id)!.name} (${amt(id)})`).join(", ")}.` });
    out.push({ t: "step", n: i + 1, runs });
  });
  return out;
}

const d1 = (n: number | null | undefined) => (n === null || n === undefined ? "?" : (Math.round(n * 10) / 10).toFixed(1));

/**
 * Where every number comes from, for checking the math: each ingredient's weight,
 * its USDA record and values per 100 g, and what it adds; then the batch and
 * per-container totals, unrounded to 0.1. Anyone can redo the sums from this page.
 */
/** How well the food record fits the ingredient, said plainly for the nutrition page. */
function matchText(l: CalcResult["lines"][number], line: IngredientLine | undefined): string {
  if (l.substituteFor || (line && approximateNote(line.name))) {
    const why = line ? approximateNote(line.name)?.replace(/: the food picked is the closest stand-in.*$/, "") : null;
    return `Stand-in${why ? `: ${why}` : l.substituteFor ? ` for ${l.substituteFor}` : ""}`;
  }
  if (/Branded/.test(l.food.sourceText)) return "Brand label (USDA Branded Foods): label values are rounded per serving, so a nutrient under about 0.5 g a serving shows as 0";
  if (l.food.trust === "label") return "Your product label";
  if (l.food.trust === "builtin") return "Built-in value";
  if (line && /\bcenter[- ]cut\b/i.test(line.name) && /\bbacon\b/i.test(l.food.description)) return "Generic match: USDA has no center-cut record, so its lab-measured cooked bacon is used (brand labels run about 38–46 g protein per 100 g)";
  return "USDA generic match";
}

/**
 * Where every number comes from, for checking the math: each ingredient's weight,
 * its USDA record and values per 100 g, and what it adds; sauces made vs eaten;
 * then the batch and per-container totals, unrounded to 0.1; then the app's checks.
 * Anyone can redo the sums from this page.
 */
export function nutritionBlocks(data: Computed): Block[] {
  const c = data.calc;
  const lineOf = new Map(data.recipe.lines.map((l) => [l.id, l]));
  const out: Block[] = [
    { t: "heading", text: `Nutrition details: ${data.recipe.name}` },
    {
      t: "note",
      text: "Each ingredient as weighed for the nutrition, its USDA FoodData Central record and what it adds to the whole batch. Meat, rice and pasta are counted raw or dry (as USDA lists them), so cooking changes their weight, not these totals; fat that drips off meat as it cooks isn't subtracted, so the totals can run slightly high. Cups, spoons and pieces are weighed with USDA's own portion weights.",
    },
  ];
  for (const l of c.lines) {
    const n = l.nutrients;
    const per = l.food.per100g;
    const line = lineOf.get(l.lineId);
    out.push({
      t: "row",
      left: `${line ? specName(data, line) : l.name} — ${d1(l.grams)} g`,
      right: `${d1(n.kcal)} kcal · P ${d1(n.protein)} · C ${d1(n.carbs)} · F ${d1(n.fat)}`,
      sub: [
        `${l.food.sourceText}: ${l.food.description}`,
        `per 100 g: ${d1(per.kcal)} kcal, P ${d1(per.protein)}, C ${d1(per.carbs)}, F ${d1(per.fat)}`,
        l.gramsBasis && !/^Weighed/i.test(l.gramsBasis) ? l.gramsBasis : null,
        matchText(l, line),
      ].filter(Boolean).join(" · "),
    });
  }
  // Sauces and dressings: what's made, and that all of it is eaten.
  const groups = [...new Set(data.recipe.lines.map((l) => l.group).filter((g): g is string => !!g && SAUCE_GROUP.test(g)))];
  for (const g of groups) {
    const ls = c.lines.filter((l) => lineOf.get(l.lineId)?.group === g);
    const made = ls.reduce((s, l) => s + l.grams, 0);
    const kcal = ls.reduce((s, l) => s + (l.nutrients.kcal ?? 0), 0);
    out.push({ t: "row", left: `${g} (sauce): made ${d1(made)} g`, right: `${d1(kcal)} kcal in all`, sub: `All of it is eaten: about ${d1(made / c.portions)} g per container, so made = eaten and nothing is left over.` });
  }
  const b = c.batch;
  const pp = c.perPortion;
  const lower = (["kcal", "protein", "carbs", "fat"] as const).some((k) => !b[k].complete);
  out.push(
    { t: "row", left: "Whole batch", right: `${d1(b.kcal.value)} kcal · P ${d1(b.protein.value)} · C ${d1(b.carbs.value)} · F ${d1(b.fat.value)}` },
    { t: "row", left: `Per container (÷ ${c.portions})`, right: `${d1(pp.kcal.value)} kcal · P ${d1(pp.protein.value)} · C ${d1(pp.carbs.value)} · F ${d1(pp.fat.value)}` },
    { t: "row", left: "Cooked weight (estimate)", right: `${imperial(data.portioning.batchCookedGrams)} in all · about ${grams(data.portioning.perContainerGrams)} per container`, sub: yieldText(data.portioning) },
  );
  if (lower) out.push({ t: "note", text: "Some foods have no USDA value for a nutrient: those totals are a lower bound." });
  // The app's own checks, each one separate from the others.
  out.push({ t: "group", text: `Checks: ${STATUS_TEXT[data.report.status].label}` });
  for (const a of data.report.audits) {
    out.push({ t: "row", left: `${a.id}. ${a.name}`, right: a.status === "pass" ? "Passed" : a.status === "warn" ? "Passed, notes" : a.status === "fail" ? "Failed" : a.status, sub: a.findings.length ? a.findings.join(" ") : undefined });
  }
  return out;
}

export function CookView({ data, perMeal, notes, targets, forPrint = false, issues = [], cooking = false, onCloseCook }: { data: Computed; perMeal: PerMeal; notes: string[]; targets?: TargetResult[] | undefined; forPrint?: boolean; issues?: Issue[]; cooking?: boolean; onCloseCook?: () => void }): ReactElement {
  const recipe = data.recipe;
  const gramsOf = new Map(data.calc.lines.map((l) => [l.lineId, l.grams]));
  const lineOf = new Map(recipe.lines.map((l) => [l.id, l]));
  const dry = dryOf(data);
  const amt = (id: string) => cookAmount(lineOf.get(id)!, gramsOf.get(id) ?? 0);
  const steps = cookingSteps(recipe, data.portioning.portions, gramsOf);
  const ok = (key: string) => targets?.find((t) => t.key === key)?.ok;
  const tick = (key: string) => (ok(key) === true ? " ✓" : ok(key) === false ? " ✗" : "");
  let lastGroup: string | undefined = "\u0000";
  const flaggedLine = new Set(issues.flatMap((x) => (x.lineId ? [x.lineId] : [])));
  const flaggedStep = new Set(issues.flatMap((x) => (x.step ? [x.step] : [])));
  const flag = <span className="flag-inline"><AlertIcon />Check</span>;
  const shown = steps.filter((st) => st.added !== "store");
  let own = 0;
  const ownNo = shown.map((st) => (st.added ? 0 : ++own));
  return (
    <section className="section cook" data-testid="cook">
      {cooking && onCloseCook && <CookMode data={data} steps={shown} lineOf={lineOf} gramsOf={gramsOf} dry={dry} onClose={onCloseCook} />}
      <div className="card cook__summary" data-testid="cook-summary">
        <p className="cook__makes">Makes {data.portioning.portions} containers · {eachText(data.portioning)} (estimated)</p>
{forPrint && (
          <p className="cook__macros">
            <strong>{r0(perMeal.kcal)} kcal{tick("kcal")}</strong> · P {r0(perMeal.protein)} g{tick("protein")} · C {r0(perMeal.carbs)} g{tick("carbs")} · F {r0(perMeal.fat)} g <span className="cook__per">per container</span>
          </p>
        )}
      </div>

      <div className="cook__cols">
      <div className="cook__col cook__col--ing">
      <h3 className="section__title">Ingredients</h3>
      <div className="card" data-testid="cook-ingredients">
        {recipe.lines.map((l) => {
          const head = l.group !== lastGroup && l.group ? <div className="list-head">{l.group}</div> : null;
          lastGroup = l.group;
          return (
            <div key={l.id}>
              {head}
              <div className="row cook__ing">
                <span className="row__label">{specName(data, l)}{flaggedLine.has(l.id) && flag}{l.optional ? <span className="row__sub">optional</span> : null}</span>
                <span className="row__value">{listAmount(l, gramsOf.get(l.id) ?? 0)}</span>
              </div>
            </div>
          );
        })}
      </div>
      </div>

      <div className="cook__col cook__col--steps">
      {notes.length > 0 && <div className="cook__notes">{notes.map((n) => <p key={n} className="note">{n}</p>)}</div>}

      <h3 className="section__title">Steps</h3>
      <div className="card">
        <ol className="steps steps--card cook__steps" data-testid="cook-steps">
          {shown.map((st, i) => (
            <li key={i}>
              {flaggedStep.has(ownNo[i]!) && flag}
              {st.parts.map((p, k) => (p.kind === "text" ? <span key={k}>{p.text}</span> : <strong key={k} className="amt"> ({stepAmountText(p, lineOf, gramsOf, dry)})</strong>))}
              {st.also.length > 0 && <span className="cook__also">Also: {st.also.map((id) => `${lineOf.get(id)!.name} (${amt(id)})`).join(", ")}</span>}
            </li>
          ))}
          {!stepsDivide(recipe) && <li>Divide into <strong className="amt">{data.portioning.portions} containers</strong>, {eachText(data.portioning)} (an estimate: weigh the finished batch for exact portions).</li>}
          {steps.filter((st) => st.added === "store").map((st, i) => <li key={`s${i}`}>{st.parts.map((p) => (p.kind === "text" ? p.text : "")).join("")}</li>)}
        </ol>
      </div>
      </div>
      </div>
      {!forPrint && (
        <div className="actions actions--center">
          <button className="action" data-testid="share-recipe" onClick={() => void shareText(recipe.name, cookText(data, perMeal))}>Share recipe</button>
        </div>
      )}
    </section>
  );
}

/** Cook mode: one step at a time, big text, the amounts it needs, and the screen kept on. */
function CookMode({ data, steps, lineOf, gramsOf, dry, onClose }: { data: Computed; steps: ReturnType<typeof cookingSteps>; lineOf: Map<string, IngredientLine>; gramsOf: Map<string, number>; dry: Map<string, number>; onClose: () => void }): ReactElement {
  const all = [...steps.map((st) => ({ st, text: null as string | null })), ...(!stepsDivide(data.recipe) ? [{ st: null, text: `Divide into ${data.portioning.portions} containers, ${eachText(data.portioning)}.` }] : [])];
  const [i, setI] = useState(0);
  const [big, setBig] = useState(() => { try { return localStorage.getItem("cook-big") === "1"; } catch { return false; } });
  const [done, setDone] = useState<Set<number>>(new Set());
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Keep the screen on while cooking, where the browser allows it.
    let lock: { release: () => Promise<void> } | null = null;
    const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } };
    const get = () => void nav.wakeLock?.request("screen").then((l) => (lock = l)).catch(() => undefined);
    get();
    const vis = () => document.visibilityState === "visible" && get();
    document.addEventListener("visibilitychange", vis);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    ref.current?.focus();
    return () => { document.removeEventListener("visibilitychange", vis); void lock?.release().catch(() => undefined); document.body.style.overflow = prevOverflow; };
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight") setI((x) => Math.min(all.length - 1, x + 1));
      if (e.key === "ArrowLeft") setI((x) => Math.max(0, x - 1));
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [all.length, onClose]);
  const cur = all[i]!;
  const uses = cur.st ? [...new Set([...cur.st.parts.flatMap((p) => (p.kind === "text" ? [] : [p.lineId])), ...cur.st.also])] : [];
  const next = () => { setDone(new Set(done).add(i)); if (i < all.length - 1) setI(i + 1); else onClose(); };
  return (
    <div className={`cook-mode${big ? " cook-mode--big" : ""}`} role="dialog" aria-modal="true" aria-label={`Cook mode: ${data.recipe.name}`} data-testid="cook-mode-view" ref={ref} tabIndex={-1}>
      <div className="cook-mode__head">
        <button className="icon-btn" aria-label="Close cook mode" onClick={onClose}><CrossIcon /></button>
        <h2 className="cook-mode__title">{data.recipe.name}</h2>
        <button className="icon-btn" aria-label="Larger text" aria-pressed={big} onClick={() => { setBig(!big); try { localStorage.setItem("cook-big", big ? "0" : "1"); } catch { /* private mode */ } }}><TextSizeIcon /></button>
      </div>
      <div className="cook-mode__progress" aria-hidden="true"><span style={{ width: `${((i + 1) / all.length) * 100}%` }} /></div>
      <div className="cook-mode__body" aria-live="polite">
        <p className="cook-mode__count">Step {i + 1} of {all.length}{done.has(i) ? " · done" : ""}</p>
        <p className="cook-mode__step">
          {cur.st ? cur.st.parts.map((p, k) => (p.kind === "text" ? <span key={k}>{p.text}</span> : <strong key={k} className="amt"> ({stepAmountText(p, lineOf, gramsOf, dry)})</strong>)) : cur.text}
        </p>
        {uses.length > 0 && (
          <div className="card cook-mode__uses">
            {uses.map((id) => <div key={id} className="row"><span className="row__label">{lineOf.get(id)?.name}</span><span className="row__value">{listAmount(lineOf.get(id)!, gramsOf.get(id) ?? 0)}</span></div>)}
          </div>
        )}
      </div>
      <div className="cook-mode__foot">
        <button className="secondary-action" disabled={i === 0} onClick={() => setI(i - 1)}><ChevronLeftIcon /> Back</button>
        <button className="primary-action" data-testid="cook-next" onClick={next}>{i < all.length - 1 ? <>Done, next <ChevronRightIcon /></> : <>Finished <CheckIcon /></>}</button>
      </div>
    </div>
  );
}

const REASON: Record<string, string> = {
  protein: "Main protein: adjusted first, to reach your protein target",
  carb: "Carb: adjusted to land on your calories",
  fat: "Added fat: adjusted only when the carbs alone can't land on your calories",
};

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function pctChange(f: number): string {
  const p = Math.round((f - 1) * 100);
  return p === 0 ? "same" : `${p > 0 ? "+" : "−"}${Math.abs(p)}%`;
}

function TargetRow({ t }: { t: TargetResult }): ReactElement {
  const unit = t.key === "kcal" ? "kcal" : "g";
  const v = t.key === "kcal" ? r0(t.value) : r1(t.value);
  return (
    <div className="row" data-testid={`target-${t.key}`}>
      <span className="row__label">
        {t.label}
        <span className="row__sub">{t.atLeast ? `At least ${r1(t.range.min)} ${unit}` : `Target ${r1(t.range.min)}–${r1(t.range.max)} ${unit}`}</span>
      </span>
      <span className="row__value">
        {v} {unit} <span className={`badge badge--${t.ok ? "good" : "bad"}`}>{t.ok ? "Met" : "Missed"}</span>
      </span>
    </div>
  );
}

function OptionsSection({ options, onPick, heading }: { options: TradeoffOption[]; onPick: (i: number) => void; heading: string }): ReactElement {
  return (
    <section className="section" data-testid="options">
      <h3 className="section__title">{heading}</h3>
      <div className="card">
        {options.map((o, i) => (
          <button key={o.title} className="option" onClick={() => onPick(i)}>
            <span className="option__title">{o.title}</span>
            <span className="option__detail">{o.detail}</span>
            <span className="option__meta">
              {r0(o.plan.perMeal.kcal)} kcal · P {r1(o.plan.perMeal.protein)} · C {r1(o.plan.perMeal.carbs)} · F {r1(o.plan.perMeal.fat)} per meal
              {" "}<span className={`badge badge--${o.keepsTargets ? "good" : "warn"}`}>{o.keepsTargets ? "Meets your targets" : "Changes your plan"}</span>
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

function StatusCard({ report }: { report: AuditReport }): ReactElement {
  const s = STATUS_TEXT[report.status];
  return (
    <div className={`status status--${s.tone}`} data-testid="recipe-status">
      <strong>{s.label}</strong>
      <span>{s.detail}</span>
    </div>
  );
}

function PerPortion({ calc, printed, title }: { calc: CalcResult; printed: Recipe["printedPerServing"]; title: string }): ReactElement {
  const pp = calc.perPortion;
  return (
    <section className="section">
      <h3 className="section__title">{title}</h3>
      <div className="card">
        <div className="row row--head"><span className="row__label" /><span className="cols"><span>Calculated</span><span>Recipe says</span></span></div>
        <MacroRow label="Calories" unit="kcal" value={pp.kcal.value} printed={printed?.kcal} digits={0} />
        <MacroRow label="Protein" unit="g" value={pp.protein.value} printed={printed?.protein} />
        <MacroRow label="Carbs" unit="g" value={pp.carbs.value} printed={printed?.carbs} />
        <MacroRow label="Fat" unit="g" value={pp.fat.value} printed={printed?.fat} />
      </div>
      <p className="footnote">Calculated from USDA data with full precision; rounded only for display.</p>
    </section>
  );
}

function PreferenceSection({ changes }: { changes: PreferenceChange[] }): ReactElement | null {
  if (changes.length === 0) return null;
  return (
    <section className="section">
      <h3 className="section__title">Your preferences applied</h3>
      <div className="card">
        {changes.map((c) => <div key={c.lineId} className="row"><span className="row__label">{c.ingredient}</span><span className="row__value">{c.action === "removed" ? "Left out" : c.detail}</span></div>)}
      </div>
    </section>
  );
}

function IngredientSection({ data, title = "Ingredients (batch)" }: { data: Computed; title?: string }): ReactElement {
  return (
    <section className="section" data-testid="ingredients">
      <h3 className="section__title">{title}</h3>
      <div className="card">
        {data.calc.lines.map((l, i) => {
          const line = data.recipe.lines[i]!;
          return (
            <div key={l.lineId} className="ingredient">
              <div className="ingredient__top">
                <span>{l.name}</span>
                <span className="ingredient__grams">{line.quantity.kind === "mass" ? `${r1(l.grams)} g` : quantityText(line.quantity, l.grams)}</span>
              </div>
              <div className="ingredient__meta">
                {line.quantity.kind === "mass" ? `${imperial(l.grams)} · ` : `${r1(l.grams)} g · `}
                {r0(l.nutrients.kcal ?? 0)} kcal · P {r1(l.nutrients.protein ?? 0)} · C {r1(l.nutrients.carbs ?? 0)} · F {r1(l.nutrients.fat ?? 0)}
              </div>
              <div className="ingredient__source">
                {l.substituteFor ? `Stand-in: ${l.food.description} for ${l.substituteFor}` : l.food.description}
                {l.food.fdcId ? ` · ${l.food.sourceText}` : ` · ${l.food.trust === "builtin" ? "App assumption" : l.food.sourceText}`}
                {` · ${l.gramsBasis}`}
              </div>
              {l.assumptions.map((a) => <div key={a} className="ingredient__assumption">Assumed: {a}</div>)}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function AuditSection({ report }: { report: AuditReport }): ReactElement {
  return (
    <section className="section">
      <h3 className="section__title">Verification checks</h3>
      <div className="card">
        {report.audits.map((a) => (
          <div key={a.id} className="row" data-testid={`audit-${a.id}`}>
            <span className="row__label">{a.id}. {a.name}</span>
            <span className={`badge badge--${a.status === "pass" ? "good" : a.status === "warn" ? "ok" : a.status === "pending" ? "muted" : "bad"}`}>
              {a.status === "pass" ? "Passed" : a.status === "warn" ? "Passed, notes" : a.status === "pending" ? "Not run" : "Failed"}
            </span>
          </div>
        ))}
        {report.audits.filter((a) => a.status === "fail").flatMap((a) => a.findings.slice(0, a.problems).map((f) => <div key={`${a.id}-${f}`} className="ingredient__assumption finding">{a.id}: {f}</div>))}
      </div>
      <p className="footnote">USDA data releases: Foundation Foods and SR Legacy · engine {report.engineVersion}</p>
    </section>
  );
}

function SourceSection({ recipe }: { recipe: Recipe }): ReactElement | null {
  const src = recipe.source;
  if (!src) return null;
  const how = { paste: "Pasted", pdf: "From a PDF", docx: "From a Word file", "text-file": "From a text file", ai: "From the AI shortcut" }[src.kind];
  return (
    <details className="more more--section" data-testid="source">
      <summary>Original recipe ({how}{src.fileName ? `: ${src.fileName}` : ""}, {new Date(src.importedAt).toLocaleDateString()})</summary>
      <pre className="prompt">{src.text}</pre>
    </details>
  );
}

function NotesSection({ notes }: { notes: string[] | undefined }): ReactElement | null {
  if (!notes || notes.length === 0) return null;
  return (
    <section className="section">
      <h3 className="section__title">Notes</h3>
      <div className="card"><div className="empty">{notes.map((n) => <p key={n} className="note">{n}</p>)}</div></div>
    </section>
  );
}

function MacroRow({ label, unit, value, printed, digits = 1 }: { label: string; unit: string; value: number; printed: number | undefined; digits?: number }): ReactElement {
  const shown = digits === 0 ? r0(value) : r1(value);
  return (
    <div className="row">
      <span className="row__label">{label}</span>
      <span className="cols">
        <span>{shown} {unit}</span>
        <span className="cols__muted">{printed === undefined ? "—" : `${printed} ${unit}`}</span>
      </span>
    </div>
  );
}

export function buyText(item: ShoppingItem): string {
  const b = item.buy;
  switch (b.kind) {
    case "package":
      return `${b.count} × ${b.label}`;
    case "each": {
      const n = `${b.count} ${countLabel(b.label, b.count)}`;
      // Produce varies in size: the weight tells the shopper how much, whatever the size.
      if (item.category === "Produce" && b.count > 1 && item.usableGrams >= 200) return `${n} (about ${imperial(item.purchaseGrams)} in all)`.replace(/\.0 oz/g, " oz");
      // A can or jar says its net weight, so the shopper picks the right size.
      if (/^(?:can|jar|bottle|carton|box|bag|tub)$/i.test(b.label) && b.eachGrams > 0 && !item.drained) return `${n} (about ${imperial(b.eachGrams)} each)`.replace(/\.0 oz/g, " oz");
      if (item.drained) return `${n} (enough for ${imperialAtLeast(item.usableGrams)} drained)`;
      if (/^slice$/i.test(b.label)) return `${n} (packs vary: check the count)`;
      return n;
    }
    case "by_weight":
      return (b.grams - item.usableGrams > 1 ? `about ${imperial(b.grams)} (the recipe uses ${imperial(item.usableGrams)})` : `${imperial(b.grams)} by weight`).replace(/\.0 oz/g, " oz");
    case "pantry":
      // Kitchen units for the shopper; the grams stay in the nutrition details.
      return b.grams >= 28 ? `about ${imperial(b.grams)} used`.replace(/\.0 oz/g, " oz") : `${grams(b.grams)} used`;
    case "unknown_package":
      return `at least ${imperialAtLeast(b.grams)}`;
  }
}

function ShoppingSection({ shopping, titled = true }: { shopping: ShoppingList; titled?: boolean }): ReactElement {
  const toBuy = shopping.items.filter((i) => i.buy.kind !== "pantry");
  const pantry = shopping.items.filter((i) => i.buy.kind === "pantry");
  const unverified = toBuy.some((i) => (i.buy.kind === "package" || i.buy.kind === "each" || i.buy.kind === "by_weight") && !i.buy.verified);
  let lastCategory = "";
  return (
    <section className="section" data-testid="shopping">
      {titled && <h3 className="section__title">Shopping list</h3>}
      <div className="card">
        {toBuy.map((item) => {
          const header = item.category !== lastCategory ? <div className="list-head">{item.category}</div> : null;
          lastCategory = item.category;
          const differs = Math.abs(item.purchaseGrams - item.usableGrams) > 0.05;
          return (
            <div key={item.key}>
              {header}
              <div className="ingredient">
                <div className="ingredient__top">
                  <span>{item.name}</span>
                  <span className="ingredient__grams">{buyText(item)}</span>
                </div>
                <div className="ingredient__meta">
                  Uses {weight(item.usableGrams)}
                  {differs ? ` · buy ${weight(item.purchaseGrams)} before prep` : ""}
                  {item.buy.kind === "package" && item.buy.leftoverGrams > 0.5 ? ` · ${imperial(item.buy.leftoverGrams)} left over` : ""}
                </div>
                {item.notes.map((n) => <div key={n} className="ingredient__assumption">{n}</div>)}
              </div>
            </div>
          );
        })}
        {pantry.length > 0 && <div className="list-head">Pantry: check you have these</div>}
        {pantry.map((item) => (
          <div key={item.key} className="row">
            <span className="row__label">{item.name}</span>
            <span className="row__value">{buyText(item)}</span>
          </div>
        ))}
      </div>
      {unverified && <p className="footnote">Package sizes are typical U.S. sizes. Change them under Settings → Packages if your store's differ.</p>}
    </section>
  );
}

function ContainerSection({ portioning: p, calc }: { portioning: Portioning; calc?: CalcResult }): ReactElement {
  // A weighed batch gives real cooked-food values: the batch's nutrients ÷ its finished weight.
  const per100 = p.measured && calc ? (k: "kcal" | "protein" | "carbs" | "fat") => (calc.batch[k].value / (p.perContainerGrams * p.portions)) * 100 : null;
  return (
    <section className="section" data-testid="containers">
      <h3 className="section__title">Containers</h3>
      <div className="card">
        <div className="row"><span className="row__label">{p.measured ? "Weighed batch" : "Expected cooked batch"}</span><span className="row__value">{weight(p.measured ? p.perContainerGrams * p.portions : p.batchCookedGrams)}</span></div>
        {!p.measured && <div className="row"><span className="row__label">Likely range</span><span className="row__value">{imperial(p.batchLow)} – {imperial(p.batchHigh)}</span></div>}
        <div className="row"><span className="row__label">Per container ({p.portions})</span><span className="row__value" data-testid="per-container">{weight(p.perContainerGrams)}</span></div>
        {per100 && <div className="row"><span className="row__label">Per 100 g cooked (from your weighed batch)</span><span className="row__value">{r0(per100("kcal"))} kcal · P {r1(per100("protein"))} · C {r1(per100("carbs"))} · F {r1(per100("fat"))}</span></div>}
        <div className="empty">
          <p className="empty__note">Weigh the finished batch, then divide it by {p.portions} for exact containers. Cooked weights vary with pans, heat and time; nutrition per container doesn't, as long as the batch is split evenly.</p>
          {p.assumptions.length > 0 && <p className="empty__note">Assumed unchanged by cooking: {p.lines.filter((l) => l.assumed && l.basis.startsWith("Weight assumed")).map((l) => l.name).join(", ")}.</p>}
          {p.lines.filter((l) => !l.basis.startsWith("Weight assumed") && l.rawGrams > 0).map((l) => (
            <p key={l.lineId} className="empty__note">{l.name}: {grams(l.rawGrams)} → {grams(l.cookedGrams)}. {l.basis}.</p>
          ))}
        </div>
      </div>
    </section>
  );
}
