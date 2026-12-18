import { defineConfig } from "@lingui/cli";
import { formatter } from "@lingui/format-po";

// Portuguese is the source text: components keep their copy in PT-BR inside the macros
// (t`…`, <Trans>…</Trans>) and the es/en catalogs translate it. See docs/architecture/i18n.md.
export default defineConfig({
  sourceLocale: "pt-BR",
  locales: ["pt-BR", "es", "en"],
  fallbackLocales: { default: "pt-BR" },
  // File origins without line numbers: a line moving in one file must not touch the catalogs.
  format: formatter({ lineNumbers: false }),
  catalogs: [
    {
      path: "<rootDir>/src/i18n/locales/{locale}/messages",
      include: ["<rootDir>/src"],
      exclude: ["**/*.test.ts", "**/*.test.tsx", "**/node_modules/**"],
    },
  ],
  // <Trans> without a React context: the language never changes while the page is alive (switching
  // reloads), so the component reads the global instance and tests need no provider.
  // `i18n` also comes from src/i18n: importing it activates Portuguese and installs the message
  // compiler, so no macro can run against an instance that was never set up (tests included).
  runtimeConfigModule: { i18n: ["@/i18n", "i18n"], Trans: ["@/i18n/Trans", "Trans"] },
});
