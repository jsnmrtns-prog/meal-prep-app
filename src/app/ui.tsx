// Small shared building blocks for screens.
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { AlertIcon, CheckIcon, ClockIcon, CrossIcon, InfoIcon, MealArt, MinusIcon, MoreIcon, PlusIcon } from "./icons.tsx";
import type { FoodDb, YieldDb } from "../engine/index.ts";
import { loadFoodDb, loadYields } from "./foodData.ts";

export function Section({ title, children, footnote, testId }: { title: string; children: ReactNode; footnote?: ReactNode; testId?: string }): ReactElement {
  return (
    <section className="section" data-testid={testId}>
      <h2 className="section__title">{title}</h2>
      <div className="card">{children}</div>
      {footnote && <p className="footnote">{footnote}</p>}
    </section>
  );
}

export function Empty({ children, milestone }: { children: ReactNode; milestone?: string }): ReactElement {
  return (
    <div className="empty">
      <p>{children}</p>
      {milestone && <p className="empty__note">Arrives in milestone {milestone}</p>}
    </div>
  );
}

export function Row({ label, value, small = false, testId }: { label: ReactNode; value: ReactNode; small?: boolean; testId?: string }): ReactElement {
  return (
    <div className="row">
      <span className="row__label">{label}</span>
      <span className={`row__value ${small ? "row__value--small" : ""}`} data-testid={testId}>
        {value}
      </span>
    </div>
  );
}

export function LinkRow({ href, label, value }: { href: string; label: ReactNode; value?: ReactNode }): ReactElement {
  return (
    <a className="row row--link" href={href}>
      <span className="row__label">{label}</span>
      <span className="row__value row__value--small">{value}</span>
      <span className="chevron" aria-hidden="true">›</span>
    </a>
  );
}

export function BackLink({ href, children }: { href: string; children: ReactNode }): ReactElement {
  return <a className="back-link" href={href}>‹ {children}</a>;
}

/** A labelled form field; the control goes in `children`. */
export function Field({ label, hint, children, error }: { label: string; hint?: ReactNode; children: ReactNode; error?: string | null }): ReactElement {
  return (
    <label className="field">
      <span className="field__label">{label}</span>
      {children}
      {hint && <span className="field__hint">{hint}</span>}
      {error && <span className="field__error">{error}</span>}
    </label>
  );
}

/** Number input that keeps what you type until it's a valid number. */
export function NumberInput({ value, onChange, label, min, step = "any", inputMode = "decimal" }: {
  value: number | null;
  onChange: (v: number | null) => void;
  label: string;
  min?: number;
  step?: string;
  inputMode?: "decimal" | "numeric";
}): ReactElement {
  const [text, setText] = useState(value === null ? "" : String(value));
  useEffect(() => {
    const parsed = text.trim() === "" ? null : Number(text);
    if (parsed !== value) setText(value === null ? "" : String(value));
    // Only react to outside changes of `value`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <input
      className="input"
      type="text"
      inputMode={inputMode}
      aria-label={label}
      value={text}
      min={min}
      step={step}
      onChange={(e) => {
        setText(e.target.value);
        const t = e.target.value.trim();
        if (t === "") onChange(null);
        else if (Number.isFinite(Number(t))) onChange(Number(t));
      }}
    />
  );
}

export interface Engine {
  db: FoodDb;
  yields: YieldDb;
}

/** USDA foods and yields, loaded once and shared. */
export function useEngine(): { engine: Engine | null; error: string | null } {
  const [engine, setEngine] = useState<Engine | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    Promise.all([loadFoodDb(), loadYields()])
      .then(([db, yields]) => setEngine({ db, yields }))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  return { engine, error };
}

export function go(hash: string): void {
  window.location.hash = hash;
  window.scrollTo(0, 0);
}

/** True on a big screen (the computer layout, 960 px and wider); updates when the window is resized. */
export function useWide(): boolean {
  const q = "(min-width: 960px)";
  const [wide, setWide] = useState(() => typeof window !== "undefined" && window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setWide(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return wide;
}

// ---------- 0.16 shared pieces ----------

export type Tone = "good" | "ok" | "warn" | "bad" | "muted";

const TONE_ICON: Record<Tone, () => ReactElement> = { good: CheckIcon, ok: InfoIcon, warn: AlertIcon, bad: AlertIcon, muted: ClockIcon };

/** A status that always says what it means in words, with an icon, not by colour alone. */
export function StatusMessage({ tone, title, children, testId, action }: { tone: Tone; title: ReactNode; children?: ReactNode; testId?: string; action?: ReactNode }): ReactElement {
  const Icon = TONE_ICON[tone];
  return (
    <div className={`status-msg status-msg--${tone}`} data-testid={testId} role={tone === "bad" ? "alert" : undefined}>
      <span className="status-msg__icon"><Icon /></span>
      <span className="status-msg__body">
        <strong className="status-msg__title">{title}</strong>
        {children && <span className="status-msg__text">{children}</span>}
        {action}
      </span>
    </div>
  );
}

/** − n + with big buttons. */
export function Stepper({ value, onChange, min = 1, max = 99, label, unit, testId }: { value: number; onChange: (n: number) => void; min?: number; max?: number; label: string; unit?: string; testId?: string }): ReactElement {
  return (
    <div className="stepper" role="group" aria-label={label} data-testid={testId}>
      <button type="button" className="stepper__btn" aria-label={`Fewer ${unit ?? ""}`.trim()} disabled={value <= min} onClick={() => onChange(Math.max(min, value - 1))}><MinusIcon /></button>
      <span className="stepper__value" aria-live="polite">
        {value}
        {unit && <span className="stepper__unit">{unit}</span>}
      </span>
      <button type="button" className="stepper__btn" aria-label={`More ${unit ?? ""}`.trim()} disabled={value >= max} onClick={() => onChange(Math.min(max, value + 1))}><PlusIcon /></button>
    </div>
  );
}

/** An empty screen with a small drawing, what it's for, and the one thing to do next. */
export function EmptyState({ title, children, action, testId }: { title: string; children?: ReactNode; action?: ReactNode; testId?: string }): ReactElement {
  return (
    <div className="empty-art card pop-in" data-testid={testId}>
      <MealArt />
      <p className="empty-art__title">{title}</p>
      {children && <p className="empty-art__text">{children}</p>}
      {action}
    </div>
  );
}

export interface Tile { key: string; label: string; value: number; unit: string; met?: boolean | undefined }

/** Per-meal numbers as four tiles. A target that's met or missed says so in words. */
export function MacroTiles({ tiles, testId }: { tiles: Tile[]; testId?: string }): ReactElement {
  return (
    <div className="tiles" data-testid={testId}>
      {tiles.map((t) => (
        <div key={t.key} className={`tile tile--${t.key}`}>
          <span className="tile__label">{t.label}</span>
          <span className="tile__value">{Math.round(t.value)}<span className="tile__unit"> {t.unit}</span></span>
          {t.met === true && <span className="tile__check tile__check--met"><CheckIcon />Met</span>}
          {t.met === false && <span className="tile__check tile__check--missed"><CrossIcon />Missed</span>}
        </div>
      ))}
    </div>
  );
}

/** A "More" menu that closes when something in it is picked or you click away. */
export function Menu({ label = "More", children, testId }: { label?: string; children: ReactNode; testId?: string }): ReactElement {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: Event) => {
      const d = ref.current;
      if (!d?.open) return;
      if (e.type === "keydown" && (e as KeyboardEvent).key !== "Escape") return;
      if (e.type === "pointerdown" && d.contains(e.target as Node)) return;
      d.open = false;
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, []);
  return (
    <details className="menu" ref={ref} data-testid={testId}>
      <summary aria-label={label}><MoreIcon />{label}</summary>
      <div className="menu__panel" onClick={(e) => { if ((e.target as HTMLElement).closest("a,button")) ref.current!.open = false; }}>{children}</div>
    </details>
  );
}

/** A short message at the bottom of the screen, with an optional action (like Undo). */
export function toast(text: string, action?: { label: string; run: () => void }, ms = 4000): void {
  document.querySelectorAll(".toast").forEach((t) => t.remove());
  const el = document.createElement("div");
  el.className = "toast";
  el.setAttribute("role", "status");
  const span = document.createElement("span");
  span.textContent = text;
  el.appendChild(span);
  if (action) {
    const b = document.createElement("button");
    b.textContent = action.label;
    b.onclick = () => { el.remove(); action.run(); };
    el.appendChild(b);
  }
  document.body.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

/** Where you are in a multi-step job ("1 Bring it in · 2 Check · 3 Save"). */
export function FlowSteps({ steps, at, testId }: { steps: string[]; at: number; testId?: string }): ReactElement {
  return (
    <ol className="flow" aria-label="Progress" data-testid={testId}>
      {steps.map((s, i) => (
        <li key={s} className={`flow__step${i < at ? " flow__step--done" : i === at ? " flow__step--now" : ""}`} aria-current={i === at ? "step" : undefined}>
          <span className="flow__num" aria-hidden="true">{i < at ? "✓" : i + 1}</span>
          <span className="flow__label">{s}<span className="visually-hidden">{i < at ? " (done)" : i === at ? " (current step)" : ""}</span></span>
        </li>
      ))}
    </ol>
  );
}

/** "3 min ago", "yesterday", "Dec 2". */
export function ago(iso: string): string {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const m = Math.round(ms / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24);
  if (d === 1) return "yesterday";
  if (d < 7) return `${d} days ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
