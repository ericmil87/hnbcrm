---
paths:
  - "src/**"
---

# Frontend rules (React + Tailwind, PT-BR, mobile-first)

Detail: `STYLE_GUIDE.md`, `src/CLAUDE.md`, `docs/architecture/frontend.md`. Area rules by path: `inbox-ui.md`, `runtime-plumbing.md` (PWA, push, analytics), `agenda.md`, `dashboard.md`.

## Language and copy
- All user-facing text is Portuguese (BR); no English UI strings. Code, comments and identifiers follow the surrounding file.
- Glossary: `src/lib/vocab.ts` (`VOCAB`, `BANNED_UI_TERMS`), one name per concept; menu labels, page titles and empty states import `VOCAB` (`VOCAB.<page>.empty` = `{ title, hint }`). Only labels change: routes, `?secao=` ids, `Tab` ids, enums and function names keep code names.
- Guard `src/lib/vocabGuard.test.ts` fails with `file:line — "text" -> use "X"`. Do not add to `src/lib/vocabGuard.allowlist.ts` without a reason (max 30 punctual entries, each with `reason`; `PENDING_SCOPE` is for files not yet migrated, with `TODO(fv2-29)`). `src/lib/legacyCopyGuard.test.ts` guards legacy copy.
- Sentence case everywhere (buttons, titles, tabs, selects); only proper nouns and acronyms stay capitalized (`PROPER_NOUNS` in `src/lib/uiStrings.ts`). "E-mail" with hyphen, "…" for loading, IA is feminine, second person.
- Toasts: success = past participle without "com sucesso" or "!" ("Lead criado"); error = "Não foi possível {verbo}." (never "Falha ao…"/"Erro ao…"); a `ConvexError` message from the server wins (`mutationErrorMessage`).
- Technical terms (Webhooks, Chaves de integração, Modelo de IA, Cloud API, bridge, gateway) only in `src/components/settings/advanced/` and `/developers`.
- Icons: `lucide-react`, imported individually; never emoji. Icon-only buttons need `aria-label`. Numbers, money and counters get `tabular-nums`.

## Design tokens (token, never a raw hex)
- Defined in `src/index.css` (`:root` = Escuro palette; `[data-theme="light"|"whatsapp"|"whatsapp-dark"]` override every `--rgb-*`; no `[data-theme="dark"]` block) and `tailwind.config.js`. Default theme `whatsapp` (`DEFAULT_THEME`); the attribute is on `<html>` and always explicit (`applyTheme("dark")` sets `data-theme="dark"`). New theme = `UI_THEMES` (`convex/lib/uiTheme.ts`, deploy backend first) + CSS block + `THEME_COLOR` + `THEME_OPTIONS` + the color map in `public/theme-init.js` (its hex values must equal `THEME_COLOR`).
- Color tokens are RGB channels, so opacity works on every token (`bg-surface-base/50`). In raw CSS or `style={{}}` use the aliases (`var(--surface-base)`, `var(--text-muted)`, `var(--border-default)`, `var(--color-semantic-error)`); never `var(--rgb-*)` outside `index.css` and `tailwind.config.js`.
- Tokens: `bg-surface-base|raised|overlay|sunken`, `text-text-primary|secondary|muted`, `border-border|border-subtle|border-strong`, `brand-50..900` (primary action `bg-brand-600`, not `brand-500`; selected `border-brand-500 bg-brand-500/10`), `semantic-success|error|warning|info`, `rounded-card|field|full`, `shadow-card|card-hover|elevated|glow|bubble` (CSS variables: never combine with `shadow-<color>`).
- Chat/bubble tokens (`bg-chat-bg`, `bg-bubble-*`, `.chat-wallpaper`...) are mandatory in conversation code: see `inbox-ui.md`.
- Code display (blocks, JSON, editors) uses `bg-code-bg|code-header`, `border-code-border`, `text-code-fg|muted|key|string|number|keyword`, never a fixed dark island. `ai-*` (300..700) replaces `purple-*` (forbidden in `src`).
- `light-theme:` variant (light + whatsapp; never whatsapp-dark) only for unavoidable light/dark pairs of fixed data colors. Order: semantic token, then token with alpha, then `light-theme:`. Exception: theme thumbnails in `AppearancePicker` take hex from `THEME_OPTIONS[].preview` as data in `style={{}}` (never `[#hex]` classes).
- Guard `src/lib/rawColorsGuard.test.ts` (raw palette classes like `bg-red-500` and `[#hex]`): files outside its `ALLOWLIST` must have zero, listed files cannot exceed their ceiling, ceilings only go down (migrate to a token, never raise). Guards `src/lib/themeTokens.test.ts` (frozen dark palette, AA pairs, `DARK_KNOWN_FAILURES`, `WHATSAPP_DARK_KNOWN_FAILURES`) and `src/lib/themeLegacy.test.ts` (no `.light`, `[.light_&]`, `darkMode`). Helper: `src/lib/contrast.ts`.
- Theme logic lives in `src/lib/theme.ts` (`hnbcrm:theme`, `hnbcrm:theme-user`, `shouldPushLocalToServer`, `clearStoredTheme()`); `useUiTheme` runs only in `AuthLayout`. Public pages use `resolvePublicTheme` (`hnbcrm:public-theme`, never pushed to an account), tokens, `BrandLogo`, and every public header carries `PublicThemeButton`. `public/theme-init.js` is the only script in `public/` (CSP, no inline scripts).
- Fonts self-hosted (`public/fonts/`): `font-sans` in the app, `font-display` for public headings. `text-caption` (12px) is the minimum readable size, `text-micro` (11px) only for badges/markers. Conditional classes via `cn()` from `@/lib/utils`; a new scale in `tailwind.config.js` must be registered in `src/lib/utils.ts`.

## UI primitives (`src/components/ui/`): reuse, do not recreate
- No raw `<select>`, hand-made switch, ad-hoc tab buttons, own logo SVG or own modal in new code.
- `Button`: `primary|secondary|ghost|dark|danger`, sizes `sm|md|lg` (`lg` for mobile CTAs); `loading`; `iconOnly` requires `aria-label`.
- `Input`, `Checkbox`, `Textarea` (`autoGrow`, `maxLength`), `FormField`; inputs are `text-base md:text-sm` (16px minimum on mobile or iOS zooms). `Switch` (`role="switch"`, `hideLabel`; no inline `role="switch"` elsewhere), `Select` (native), `SegmentedControl`, `Tabs` + `TabPanel`.
- Structure: `PageHeader` (the single `<h1>`), `SectionCard`, `EmptyState`, `Stepper`, `SearchInput`, `FilterChips`, `Pagination`, `CollapsibleSection`, `FileDropZone`, `Avatar`, `Badge`, `Card`, `Skeleton`/`Spinner`, `BrandLogo` (only logo entry point), `Markdown` (never raw HTML).
- Overlays: `Popover`, `Menu`, `Tooltip` (`wrapperClassName` for block triggers), `Modal` (portal; no own z-index hacks), `SlideOver` (stacked panels: render the child as DOM sibling AFTER the parent), `ConfirmDialog` (`danger | default`) for any destructive confirmation.
- A `Popover` with an editable field passes `sheet={isMobile}`: anchored, iOS scrolls on focus and the anchor leaves the screen.
- Fields in sheets/panels stay above the iOS keyboard only through the primitives (`useKeyboardViewportBox`): never an own `fixed inset-0`/`bottom-0` layer with a field; `autoFocus` stays synchronous on tap. Scroll lock only via the counter in `src/lib/scrollLock.ts`, never `document.body.style.overflow`.
- Charts: use the primitives in `ui/charts/` (no chart library, token colors, `role="img"` with a summary label); dashboard/report cards use `components/cards/` (`CardFrame`, `registry.ts`, ids from `convex/lib/widgetCatalog.ts`).
- `title=` only on truncated text, never on a control; hint for controls goes in `Tooltip`. Guard `src/lib/a11yGuard.test.ts` (TS AST; `layout/ ui/ inbox/ funnel/ settings/`): fails on `title=` on controls and on a `<button>`/`<Button>` whose only content is a lucide icon without `aria-label`; allowlist pointwise with reason, max 15.
- `useMediaQuery` replaces manual `window.innerWidth`; touch behavior is decided by `(pointer: coarse)` (`coarse:`), not width.

## Mobile-first
- Base styles for mobile, then `md:`/`lg:` (xs 375, sm 640, md 768, lg 1024, xl 1280); verify at 375, 768, 1024. Touch targets at least 44x44px. Bottom-anchored UI uses `pb-safe` or `env(safe-area-inset-*)`.
- Guard `src/lib/uiClassGuard.test.ts`: no `text-[9|10|11px]` in `src/components` (except `campaigns/WhatsAppPreview.tsx`, `forms/renderer/`); `h-screen|min-h-screen|100vh` in `layout/`, `ui/`, `main.tsx` need `dvh` on the same line, via `supports-[height:100dvh]:` after the `vh` class (`min-h-screen supports-[height:100dvh]:min-h-[100dvh]`).
- Window scrolls; no nested scroll containers for page content. Respect `prefers-reduced-motion` (`motion-safe:`); focus ring `focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base`.

## Data, org and permissions
- Org via `useOutletContext<AppOutletContext>()` (type from `AuthLayout.tsx`); every query takes `organizationId`; conditional queries `useQuery(api.x.y, ready ? { organizationId } : "skip")`.
- `usePermissions(organizationId)` and `<PermissionGate>` (`src/components/guards/PermissionGate.tsx`) hide/disable UI; the server is the real gate. Optional org modules (`units`, `departments`, `attribution`, `central`) via `useOrgModules`; module off = UI identical to before.
- Mutations: `useMutation` + `toast.promise`; show the PT-BR `ConvexError` text.
- Never: `Date.now()`, `new Set()`/`new Map()`/`[]`/`{}` in `useQuery` args or passed directly to `useState` (use `useState(() => ...)`); setState in render body; Convex queries in a Suspense fallback.
- Fixed JSX siblings with `key` need distinct prefixes (`header:${id}`, `composer:${id}`), at most one bare `key={id}`; guard `src/lib/siblingKeysGuard.test.ts`.

## Routing and deep links
- Menu: `src/lib/nav.ts` (`NAV_ITEMS`) is the only list. New item = one line (label from `VOCAB`, icon, group, permission, module, badge, `mobile: "primary" | "more"`) + its `TAB_ROUTES` entry in `src/lib/routes.ts`; never a second list in `Sidebar`/`BottomTabBar`; max 4 primary items. Navigate with `useNavigate`, active state from `useLocation`/`activeTabForPath`.
- Settings (`/app/configuracoes`): panel = `?secao=<id>` (push; ids are stable, backend and e-mails link to them). New panel = one entry in `SETTINGS_PANELS` (`src/components/settings/registry.ts`: id, group, label from `VOCAB`, description, icon, keywords, permission/visible, lazy `Component` or `href`). Lists with a modal form use `useInlineCrud`.
- Connecting a WhatsApp number only through `ChannelConnectCard` (`src/components/settings/channels/`; `variant="wizard"` in the setup wizard): never rebuild provider choice, ban-risk acceptance or pairing (`startBridgePairing`/`pollBridgePairing`; `getBridgeQrCode` unused). Never build `webhookUrl` on the client; never log or persist a QR or linking code. Rules in `src/lib/channelConnect.ts`.
- Authenticated routes are lazy under `AuthLayout`; public pages call `<SEO />` (`src/components/SEO.tsx`).
- URL is the source of truth for open entities and screen filters: `useSearchParamState` (`src/hooks/`, codecs in `src/lib/searchParamState.ts`): `replace` for filters, `push` for opening an entity (browser back must work); selecting something else clears stale params in the same write (`set(next, { also })`); URL → state effects call `isInFlight()` first (never a private ref). Personal preferences stay in `localStorage`. Org switch clears entity params (`src/lib/orgSwitch.ts`). Filter params live in the `lib/*Filters.ts` codecs + `use*UrlState` hooks; entity params: `?task=`, `?lead=` (+ `?leadTab=`), `?contact=` (+ `?contactTab=`), `?conversation=`, `?handoff=`, `?nova=`, `?board=`, `?secao=`, `?passo=` (setup wizard), `?member=`, `?log=`.

## Where logic goes
- Non-trivial pure logic in `src/lib/*.ts` with sibling `*.test.ts`; components stay thin. Dates/money/counts only from `src/lib/format.ts` (never `toLocale*String`, local `formatCurrency`/`timeAgo`). Rules shared with the backend are imported from `convex/lib/*`, never copied.
- Component tests (`*.test.tsx`, `componentes` vitest project, `src/test/`): presentational components fed by props, never mock `useQuery`. A test reading from disk needs `// @vitest-environment node` and a `.test.ts` name.
- New components: named export, `PascalCase.tsx`, `interface XProps`, in the feature folder (or `ui/` if generic).
- Attendant settings forms are controlled and Convex-free (`ConfigFormProps<T>`); `toPatch` (`src/lib/attendantConfig.ts`) never writes persona/knowledge unless `loaded: true`.
- Components shared by the setup wizard and Settings never call a different mutation than Settings; the caller owns the Convex call.
- Build chunks (`vite.config.ts` `manualChunks`, `vendorChunk`): `react-vendor`, `convex-vendor`, `convex-values`, `utils-vendor`, `icons-vendor`, `xlsx-vendor` (xlsx only via dynamic `import()`). Public pages must not import `convex/react`; routes needing Convex go under `ConvexRoot` in `src/appRoutes.tsx`. New origins (fonts, CDN, iframe) also need the CSP in `vercel.json`.

## Cross-area triggers (plans, agenda)

- Plan numbers, prices and limits come from `convex/lib/plans.ts` (import, never copy). Gate UI on `getMyEntitlements`; orgs without `billing`/`legacy` (`gated:false`) see no plan banner, upsell or limit warning, and VIP/legacy accounts are never nagged about plans. Never render `organizations.billing` or AI cost from non-billing queries.
- Plan-limit CTAs warn on NEW actions; never disable something an org already has ("avisar, não travar"). Read-only mode (`useAccountReadOnly`) blocks send/AI controls but never inbound or export.
- Editing billing screens (`src/components/settings/billing/**`, `src/components/billing/**`, `src/lib/pricing*.ts`): read `.claude/rules/billing.md`. Editing `src/components/agenda/**`: `.claude/rules/agenda.md` auto-loads.
