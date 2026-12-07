import type { ReactElement } from "react";

/** How to use the app, in five plain steps. Shown at the end of setup and under Settings. */
const STEPS: { title: string; text: string }[] = [
  { title: "Bring in a recipe", text: "Tap Add a recipe and paste a recipe you copied (from a website, a post or a photo with Live Text) or open a PDF. You can also type one in." },
  { title: "Check it", text: "The app works out every ingredient on its own and only asks about the few it can't tell. Then tap Save recipe." },
  { title: "Scale it", text: "Open the recipe, set how many meals, and pick your meal plan. Every amount changes to hit your calories and protein, and the steps show the new amounts in bold. Cook mode walks you through it one step at a time." },
  { title: "Add it to your list", text: "Tap Add to list on each recipe you're making, or Add recipes on the Shopping tab. It adds them up into one list, sorted by aisle." },
  { title: "Send it", text: "On the Shopping tab, tap Recipe packet to send the list and every recipe as one PDF to whoever shops and cooks." },
];

export function Guide(): ReactElement {
  return (
    <ol className="guide" data-testid="guide">
      {STEPS.map((s, i) => (
        <li key={s.title} className="guide__step">
          <span className="guide__num" aria-hidden="true">{i + 1}</span>
          <span><strong className="guide__title">{s.title}</strong><span className="guide__text">{s.text}</span></span>
        </li>
      ))}
    </ol>
  );
}

export function GuideScreen(): ReactElement {
  return (
    <>
      <p className="lead">Five steps from a recipe to meals in containers.</p>
      <div className="card"><Guide /></div>
      <p className="footnote">Your meal plans, allergies and package sizes are all in Settings.</p>
      <p className="footnote">On a computer: open the same link in Chrome or Edge. To bring your recipes over, go to Settings → Backup on your phone, save a backup, send it to yourself, then open it under Settings → Backup on the computer. Nothing on either device is erased.</p>
    </>
  );
}
