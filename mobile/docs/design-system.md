# FitOnus glass design system

The redesigned screens use one Premium Glassmorphism system with a dark (deep navy) and a light (frosted white) theme. The user's Appearance setting (light, dark or system) picks the theme through `useTheme()`; the glass layer never stores its own preference.

## Where things live

| Path | Contents |
| --- | --- |
| `src/shared/theme/glass.ts` | Tokens: accents, dark and light neutrals, `createGlassTheme`, layout scale, type scale, spacing and radii |
| `src/shared/theme/use-glass.ts` | `useGlass()` (active theme) and `useGlassStyles(create)` (scaled, themed StyleSheet) |
| `src/shared/components/glass/` | The component kit, exported from `index.ts` |
| `src/features/<feature>/screens/<name>.styles.ts` | Screen-specific styles built with `useGlassStyles` |

## Tokens

- **Accents** (`glassAccents`) are identical in both themes: amber `#FFB21E`, amber light `#FFC02E`, orange `#FF9414`, deep orange `#FF7A00`, blue, green, purple, peach chip, and `onAccent` (`#111111`) for text on amber.
- **Neutrals** differ per theme: `bg`, `ink`, `inkSoft`, `muted`, `card`, `cardTop`, `line`, `track`, `amberText`, `goodText`, `goodSoft`, `warnSoft`, `statusBar`.
- **Adapters** keep dark mode exact while deriving light mode:
  - `tint(darkHex)`: a dark surface tint (icon tile, tinted card fill). Unchanged in dark; a pastel of the same hue in light.
  - `fg(hex)`: a bright accent used as an icon or label colour. Unchanged in dark; a deeper shade of the same hue in light.
  - `glassWhite(a)`, `shade(a)`, `field(a)`: translucent overlays, frosted controls and inset fields.
- Use `amberText` (not `amber`) for amber text so it stays readable on light surfaces.

## Layout scale

Sizes are design units passed through `u()`. 340 units equal one point on a 340-point-wide phone; the scale follows the screen width between 0.9 and 1.35 and stops growing at 520 points, where content is centred. Widths are fluid (flex or percentages) and heights are minimums, so cards grow with text and the system font size. Two-column cards stack their icon above the text and put the chevron in the corner.

## Components

| Component | Use |
| --- | --- |
| `GlassScreen` | Scrolling screen frame: background, status bar, max width, refresh, tab-bar clearance, optional keyboard-aware footer |
| `GlassHeader` | Brand row (back, actions), title with accessory, subtitle, right-anchored photo that fades into the background |
| `BrandMark` | FitOnus logo and wordmark |
| `GlassCard`, `glassSurface` | Frosted card (optionally pressable, optional amber edge) and its base style |
| `GlassSectionHeader` | Section title with a trailing link |
| `GlassList`, `GlassRow` | Navigation rows with tinted icon tile, subtitle, status pill and chevron |
| `GlassButton` | `primary` (amber gradient), `outline` (amber), `ghost` (neutral); regular and small |
| `RoundIconButton` | Header and back buttons, optional unread dot |
| `GlassSegmented`, `GlassChip`, `GlassPill` | Segmented control, selectable chip, status pill |
| `GlassTextField` | Labelled input with icon, focus ring and error text |
| `GlassLoading`, `GlassSkeleton`, `GlassEmpty`, `GlassError` | Loading, placeholder, empty and error states |
| `GlassGradient`, `CardSheen`, `PhotoFade`, `PillGradient`, `GlassBar` | Artwork: measured SVG gradients, card sheen, photo fades, pill fills, progress bar |

Gradients are drawn at the measured pixel size of their container: percentage-sized SVG gradients do not reliably fill a card that grows on Android.

## Themed (legacy) screens

Screens built on `Screen`, `FeatureScreen` and `src/shared/components/ui` read `useTheme().colors`. Those colours come from `src/shared/theme/tokens.ts`, which mirrors the glass palette as 6-digit hex (screens append alpha suffixes such as `${colors.accent}20`): deep navy / frosted light canvases, glass card surfaces, amber `accent` with near-black `accentInk`, amber-brown `accentStrong` for text on light surfaces, and a deep navy `hero` surface in both themes. `tests/home-overview.test.ts` checks that every text/background pair meets 4.5:1 in both themes.

The shared UI components follow the glass look: pill buttons with the amber gradient for `primary`, frosted round icon buttons, glass list groups and cards with the sheen, amber-pill segmented controls, peach selected chips, amber toggles and progress fills, glass sheets and dialogs. Their props and behaviour are unchanged.

`Screen` renders the glass header for every pushed screen: a frosted back button and the FitOnus brand row (with `headerLeft` / `headerRight` actions), then the large title with its eyebrow and subtitle. `FeatureScreen` keeps its in-content title in the same glass type. Page margins come from `premium.layout.gutter` (14 pt) and content is centred at 520 pt, matching the glass screens.

Welcome and Login keep their cinematic artwork and switch palettes with the Appearance setting through `useWelcomeTheme()` and `useLoginTheme()`: the approved dark navy look, or a frosted light canvas with dark text and readable amber. Splash stays on the deep navy glass background in both themes.
