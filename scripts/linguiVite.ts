// Lingui macro wiring shared by every Vite pipeline of the repo: the client build (vite.config.ts),
// the nested SSR build of the prerender (scripts/prerenderPlugin.ts) and the two Vitest projects
// (vitest.config.mts). One place on purpose: a pipeline that forgets the macro plugin fails at
// runtime with "The macro you imported was not transpiled" only in that pipeline.
//
// `stripMessageField: false` keeps the Portuguese source text inside the bundle in production too.
// Consequences (docs/architecture/i18n.md): pt-BR needs no catalog at all (zero extra download, the
// text stays code-split with its route, exactly as before i18n), and a message missing from the es/en
// catalog shows its Portuguese source instead of a hash.
import react from "@vitejs/plugin-react";
import { transformAsync } from "@babel/core";
import type { Plugin } from "vite";

const MACRO_PLUGIN: [string, { stripMessageField: boolean }] = [
  "@lingui/babel-plugin-lingui-macro",
  { stripMessageField: false },
];

/** `@vitejs/plugin-react` with the Lingui macros expanded (JSX and plain TS files). */
export function reactWithLingui() {
  return react({ babel: { plugins: [MACRO_PLUGIN] } });
}

const USES_MACRO = /@lingui\/(core|react)\/macro/;

/**
 * Macro expansion for a pipeline WITHOUT the React plugin (the `backend-e-lib` Vitest project, which
 * runs `src/**\/*.test.ts` in edge-runtime). Only files that import a macro go through Babel.
 */
export function linguiMacroOnly(): Plugin {
  return {
    name: "hnbcrm:lingui-macro",
    enforce: "pre",
    async transform(code, id) {
      const file = id.split("?")[0];
      if (!/\.[cm]?tsx?$/.test(file) || file.includes("/node_modules/") || !USES_MACRO.test(code)) return null;
      const out = await transformAsync(code, {
        filename: file,
        babelrc: false,
        configFile: false,
        sourceMaps: true,
        // "jsx" only for .tsx: in a .ts file it would break `<T>value` casts and generic arrows.
        parserOpts: { plugins: /x$/.test(file) ? ["typescript", "jsx"] : ["typescript"] },
        plugins: [MACRO_PLUGIN],
      });
      return out?.code ? { code: out.code, map: out.map } : null;
    },
  };
}
