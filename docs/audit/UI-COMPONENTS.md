# UI components: inventory and design-system mapping

Date: 2026-12-14. Scope: every screen of `apps/web` moved onto the "Warm bento" design system
(`~/Desktop/logistics/vms-design-system/DESIGN-SYSTEM.md`). This file lists the components the screens
use, how often, and what each one became. Counts were taken from the code before the migration.

## How the migration is layered

1. **Tokens** (`src/styles/theme.css`, `src/app/globals.css`): the light and dark colour values, the
   radii, Urbanist for the interface and Inter for figures (`.num`). Every component that already used
   the app's token names (`bg-card`, `text-muted-foreground`, `bg-primary`, `border-border`) changed
   with no edit of its own.
2. **Shared components** (`src/components/ui/*`, `src/components/common/*`, `src/components/shell/*`,
   `src/components/charts/*`): restyled once, so every screen that uses them follows.
3. **Pages**: what the shared parts cannot reach (hand-built segmented controls, bordered tiles,
   numeric columns, one-off headers) is replaced with the shared parts page by page.

## Shared components used by the screens

| Component | Where it lives | Files using it | Uses | What it is now |
| --- | --- | ---: | ---: | --- |
| `Button` | `ui/button.tsx` | 78 | 387 | Pill. Ink primary (inverted in dark), new `brand` variant (orange, one per screen), outline, warm secondary, ghost, soft-red destructive, link. Sizes 28/36/40/48 px. |
| `Field`, `TextInput`, `NativeSelect` | `common/field.tsx` | 39 / 53 / 42 | 300 / 241 / 102 | 44 px controls, 16 px corners, 14 px label in `--ink-2`, 13 px hint and error. |
| `FormError` | `common/field.tsx` | 10 | 13 | Soft red box (`tone-critical`). |
| `Panel` | `common/page.tsx` | 35 | 109 | White card, 32 px corners, no border or shadow; 18 px header, no rule under it. |
| `EmptyState` | `common/page.tsx` | 49 | 76 | Neutral 48 px icon disc, 16 px title, one sentence, one action. |
| `Skeleton` | `common/page.tsx` | 46 | 66 | Sunken-tone block; no pulse under reduced motion. |
| `PageHeader` | `common/page.tsx` | 32 | 33 | Dense 28 px title, 14 px description, actions; optional eyebrow for overview screens. |
| `DataTable`, `TABLE_HEAD` | `common/page.tsx` | 3 (+35 native tables) | 3 | Inset header band, row rules, row hover tone. |
| `StatusPill` and its maps | `common/status.tsx` | 32 | 60 | 22 px pill, eight tones (`TONE`: good, moving, info, warning, serious, critical, neutral, ink); icon kept. |
| `FilterChips` | `common/status.tsx` | 17 | 23 | 40 px filter pills with count suffix; selected is ink. |
| `Segmented` (new) | `common/status.tsx` | replaces 9 hand-built `radiogroup`s | | Inset track, white selected pill. |
| `UnderlineTabs` / `PillTabs` | `common/tabs.tsx` | 10 | 11 | `variant="pill"` for a page's sibling views (orange active), underline inside cards. |
| `KpiCard` | `common/kpi.tsx` | 3 | 13 | Label, 32 px regular figure, baseline line. Tints and icon discs removed. |
| `SummaryStrip` | `common/kpi.tsx` | 10 | 10 | One card of inset tiles; clickable tiles filter (`aria-pressed`). Icons and tints removed. |
| `FormDialog` | `common/form-dialog.tsx` | 1 | 2 | 28 px panel, no header or footer rules, ink Save. Full screen on phones. |
| `SheetForm`, `FormRow`, `FormSection` | `common/sheet-form.tsx` | 8 / 10 / 4 | 8 / 39 / 15 | Right sheet with 32 px outer corners; sentence-case 15 px section legends. |
| `QueryError` | `common/query-error.tsx` | 33 | 38 | Uses `EmptyState`. |
| `SearchSelect` | `common/search-select.tsx` | 12 | 19 | Control styled like the 44 px inputs. |
| `BrandMark` | `common/brand.tsx` | 5 | 7 | "SMS Logistics" wordmark, ink route mark; the small uppercase tagline is gone. |
| `Dialog` | `ui/dialog.tsx` | 28 | 47 | 28 px panel, floating shadow, 32 % ink backdrop with no blur, 40 px round close. |
| `Sheet` | `ui/sheet.tsx` | 9 | 12 | 32 px corners on the open side, 320 ms ease-out. |
| `DropdownMenu`, `Popover`, `Select` | `ui/*` | 4 / 2 / 1 | 6 / 7 / 4 | 20 px popups, 12 px item corners, floating shadow, a 1 px edge in dark. |
| `Tooltip` | `ui/tooltip.tsx` | 5 | 7 | Ink, 12 px corners. |
| `Switch`, `Checkbox` | `ui/*` | 4 / 0 | 7 / 2 | Switch: orange track, white thumb. Checkbox: 20 px, ink when checked. |
| `Toaster` | `ui/sonner.tsx` | 1 | 1 | Ink toast on light pages, paper toast in dark; status in the icon colour. |
| `TrendLineChart`, `StackedBarChart`, `DonutChart` | `charts/*` | 1 / 7 / 1 | 1 / 14 / 1 | Orange main series, ink comparison; segmented Chart / Table toggle; 12 px ticks. |
| `MapView` | `map/map-view.tsx` | 3 | 3 | Rounded container; layer colours read the tokens. |
| Shell: `Sidebar`, `Topbar`, `BottomNav`, `GlobalSearch`, `SyncIndicator`, `NotificationBell` | `shell/*`, `alerts/alert-ui.tsx` | every signed-in screen | | Sidebar on the canvas with an orange active pill; 72 px top bar with no blur and a line once scrolled; 48 px round buttons; search pill; phone bar on white with a soft-orange active item. |

Unused primitives (no importers, left as they are): `ui/badge`, `ui/card`, `ui/table`, `ui/progress`,
`ui/avatar`, `ui/tabs`, `ui/scroll-area`, `ui/separator`, `ui/alert`, `ui/label`. `StatTile` had no
importers and was removed.

## Hand-built patterns found across screens, and their replacement

| Pattern | Count before | Replacement |
| --- | ---: | --- |
| Native `<table>` | 35 in 27 files | Inside cards they take the shared header band and row rules (`.vms-card thead`, `TABLE_HEAD`); numeric cells get `.num`. |
| Hand-built `role="radiogroup"` segmented controls | 9 | `Segmented`. |
| Status tints written inline (`bg-status-*/12 text-status-*`, `--series-*` tints) | about 120 | `tone-*` classes (`TONE`), which also fix contrast (green text on a pale green fill was 2.9:1). |
| Text below 12 px (`text-[10px]`, `text-[11px]`, `text-[0.65rem]` …) | 50 | `text-xs`. |
| Uppercase tracked labels | about 40 | Sentence case. |
| `vms-shine`, `vms-glow-ring`, `kpi-*` tints, `dash-*` gradients, board-group beacon animation | 30 | Retired (no shadows at rest, no gradients, glass or glow). |
| Legacy `--app-*` tokens and `html:not(.dark) .text-white` overrides in `globals.css` | 1 block | Removed; they forced white text to dark in light mode. |

## Appearance settings

The design system has one look, so the accent picker (eight accents), the sidebar style and the
effects setting are gone. The stored `vms.appearance` value is still read for density only, so a saved
density survives and an old accent or effects value is ignored: no reset of anyone's storage is needed.
Light, dark and system stay.
