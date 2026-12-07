// One icon set: simple 24×24 line drawings that use currentColor.
import type { ReactElement } from "react";

const base = {
  width: 26,
  height: 26,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
  focusable: false,
};

const icon = (d: ReactElement) => (): ReactElement => <svg {...base}>{d}</svg>;

export const HomeIcon = icon(<path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-4.5v-6h-5v6H5a1 1 0 0 1-1-1z" />);
export const PlusIcon = icon(<path d="M12 5v14M5 12h14" />);
/** Kept for screens that still use the old name. */
export const ImportIcon = PlusIcon;
export const RecipesIcon = icon(<><path d="M5 4.5h11a3 3 0 0 1 3 3V20H8a3 3 0 0 1-3-3z" /><path d="M5 17a3 3 0 0 1 3-3h11M9 8h6" /></>);
export const ShoppingIcon = icon(<><path d="M4 5h2l2 10h10l2-7H7.2" /><circle cx="9.5" cy="19" r="1.3" /><circle cx="16.5" cy="19" r="1.3" /></>);
export const SettingsIcon = icon(<><path d="M4 7h10M18 7h2M4 17h4M12 17h8" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="17" r="2" /></>);
export const MinusIcon = icon(<path d="M5 12h14" />);
export const CheckIcon = icon(<path d="m5 12.5 4.5 4.5L19 7.5" />);
export const CrossIcon = icon(<path d="M6 6l12 12M18 6 6 18" />);
export const AlertIcon = icon(<><path d="M12 4 2.8 19.5h18.4z" /><path d="M12 10v4M12 17h.01" /></>);
export const InfoIcon = icon(<><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></>);
export const ClockIcon = icon(<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>);
export const UndoIcon = icon(<><path d="M9 14 4 9l5-5" /><path d="M4 9h10a6 6 0 0 1 0 12h-3" /></>);
export const ShareIcon = icon(<><path d="M12 3v12M8 7l4-4 4 4" /><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" /></>);
export const PrintIcon = icon(<><path d="M7 9V4h10v5" /><rect x="4" y="9" width="16" height="8" rx="2" /><path d="M7 14h10v6H7z" /></>);
export const DownloadIcon = icon(<><path d="M12 4v11M8 11l4 4 4-4" /><path d="M5 19h14" /></>);
export const FlameIcon = icon(<path d="M12 21c-3.9 0-6.5-2.6-6.5-6.2 0-3.3 2.4-5.4 3.6-8.3.6 1.7 1.5 2.7 2.6 3.2.2-2.6 1.3-4.8 3.3-6.7.1 3.3 4.5 5.7 4.5 11.3 0 4-3.2 6.7-7.5 6.7z" />);
export const MoreIcon = icon(<><circle cx="5.5" cy="12" r="1.2" /><circle cx="12" cy="12" r="1.2" /><circle cx="18.5" cy="12" r="1.2" /></>);
export const CompareIcon = icon(<><path d="M8 4v16M16 4v16" /><path d="M4 8h4M16 8h4M4 16h4M16 16h4" /></>);
export const TextSizeIcon = icon(<><path d="M3 19 8 6l5 13M5 14h6" /><path d="M14 19l3.5-8 3.5 8M15.2 16.5h4.6" /></>);
export const ListIcon = icon(<><path d="M9 6h11M9 12h11M9 18h11" /><path d="m3.5 6 1.2 1.2L7 5M3.5 12l1.2 1.2L7 11" /><circle cx="5" cy="18" r="1.2" /></>);
export const FileIcon = icon(<><path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z" /><path d="M14 3v5h5M9 13h6M9 17h6" /></>);
export const PencilIcon = icon(<><path d="M4 20h4L19 9l-4-4L4 16z" /><path d="m13.5 6.5 4 4" /></>);
export const LinkIcon = icon(<><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></>);
export const ChevronLeftIcon = icon(<path d="m15 5-7 7 7 7" />);
export const ChevronRightIcon = icon(<path d="m9 5 7 7-7 7" />);

/** A friendly drawing for empty screens: a meal-prep container with a fork. */
export function MealArt(): ReactElement {
  return (
    <svg viewBox="0 0 120 90" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="mealart" x1="0" x2="1">
          <stop offset="0" stopColor="#3ddc6e" />
          <stop offset="0.6" stopColor="#ff8c42" />
          <stop offset="1" stopColor="#ff5c52" />
        </linearGradient>
      </defs>
      <rect x="14" y="30" width="80" height="46" rx="10" fill="none" stroke="currentColor" strokeOpacity="0.35" strokeWidth="3" />
      <path d="M54 32v42" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <circle cx="34" cy="52" r="10" fill="url(#mealart)" opacity="0.9" />
      <rect x="62" y="42" width="24" height="9" rx="4" fill="#3ddc6e" opacity="0.8" />
      <rect x="62" y="56" width="18" height="9" rx="4" fill="#ff8c42" opacity="0.8" />
      <rect x="10" y="22" width="88" height="10" rx="5" fill="url(#mealart)" />
      <path d="M106 14v26M101 14v10a5 5 0 0 0 10 0V14M106 40v34" stroke="currentColor" strokeOpacity="0.5" strokeWidth="3" strokeLinecap="round" fill="none" />
    </svg>
  );
}
export const ClipboardIcon = icon(<><rect x="5" y="4.5" width="14" height="16.5" rx="2" /><path d="M9 4.5V3h6v1.5M9 10h6M9 14h6M9 18h3" /></>);
