# CLAUDE.md — Frontend (React + TailwindCSS)

Rules (copy, tokens, primitives, mobile-first, anti-patterns): `.claude/rules/frontend.md` and `STYLE_GUIDE.md`. Inbox/translation/mobile chat: `.claude/rules/inbox-ui.md`. PWA/push: `.claude/rules/runtime-plumbing.md`. Agenda: `.claude/rules/agenda.md`. Architecture, build, SEO, history and the full annotated file tree: `docs/architecture/frontend.md` (area docs: `inbox.md`, `translation.md`, `onboarding.md`, `notifications.md`, `dashboard.md`, `platform-admin.md`, `support.md`, `tasks.md`, `calendar.md`, `campaigns.md`, `groups.md`, `leads-pipeline.md`).

## Layout

- `src/main.tsx`: entry; hydrates prerendered public pages or `createRoot`. `src/appRoutes.tsx`: the route table, shared by the client and the build-time prerender (`scripts/prerenderPlugin.ts`). Public pages never import Convex; `ConvexRoot` lazily wraps `/entrar`, `/comecar`, `/f/*`, `/app/*` (and `/admin`).
- `src/components/<area>/` per feature; generic primitives in `src/components/ui/`; public pages in `src/pages/` (`FeaturesPage`, `ManifestoPage`, `DevelopersPage`, `PlaygroundPage`, `PrivacyPage`, `TermsPage`, `PublicFormPage`); landing in `components/landing/` (`sections/`, `features/`, `kit/`; data in `landing/featuresCatalog.ts`).
- `src/lib/`: pure logic with a sibling `*.test.ts`. `src/hooks/`: React glue over `lib/` rules (URL state hooks pair with a `lib/*Filters.ts` codec). `src/test/`: `setup.ts` (jest-dom, `matchMedia`/`ResizeObserver` stubs) and `render.tsx` (`renderWithRouter`).
- Container + `*View` split: a container owns Convex (`useQuery`/`useMutation`), the `*View` is presentational and tested (`ComposerView`, `OnboardingChatView`, `SettingsNavView`...).
- Re-export shims: `LeadDetailPanel.tsx`, `ContactDetailPanel.tsx`, `KanbanBoard.tsx`, `TaskDetailSlideOver.tsx` re-export from `leads/detail/`, `contacts/detail/`, `funnel/FunnelPage`, `tasks/detail/` (use `export { } from`, never a second `export function`).

## Where the single sources are

- Copy/vocabulary `lib/vocab.ts`; formatting `lib/format.ts`; menu `lib/nav.ts` (+ `TAB_ROUTES` in `lib/routes.ts`); Settings registry `components/settings/registry.ts` + `lib/settingsNav.ts`; theme `lib/theme.ts`/`lib/themeDom.ts` + `index.css` + `public/theme-init.js`; URL state `lib/searchParamState.ts` + `hooks/useSearchParamState.ts`; list + modal form + delete confirm `lib/inlineCrud.ts` (`useInlineCrud`); header contribution of a page to the mobile AppShell `components/layout/pageHeader.tsx` (`usePageHeader`); contrast `lib/contrast.ts`; analytics `lib/analytics/` (only `posthogClient.ts` imports `posthog-js`).
- `AuthLayout` (`components/layout/`): auth → org → onboarding → `ScrollRestoration` → `AppShell` (Sidebar md+ / BottomTabBar mobile) + `<Outlet context={{ organizationId }}>`; pages read it with `useOutletContext<AppOutletContext>()`.
- Lazy on demand (keeps the entry small): authenticated routes (`lazy(() => import("./components/X").then(m => ({ default: m.X })))` inside `LazyRoute`, whose Suspense fallback is static), settings panels (`registry.ts`), `CommunityQr`, `xlsx` (dynamic `import()` only).

## Patterns

- Data: `useQuery(api.module.fn, ready ? { organizationId } : "skip")`; mutations via `useMutation` + `toast.promise` from `sonner`; loading = `<Spinner size="lg" />`.
- Navigation is URL-based; every menu page calls `usePageTitle(VOCAB.x.title)`; public pages render `<SEO title description keywords ogImage />` from `@/components/SEO`.
- The window scrolls (`<ScrollRestoration />` in `AuthLayout.tsx`); no nested scroll containers.
- Anti-patterns: `Date.now()` / `new Set()` / `[]` / `{}` in `useQuery` args or `useState` (use `useState(() => ...)`), setState in render, Convex queries in Suspense fallbacks.
- Styling: Estilo WhatsApp default (`data-theme` always explicit on `<html>`), mobile-first, tokens only, `cn()` from `@/lib/utils`, `lucide-react` icons, all user text PT-BR.
