// ESLint config used ONLY for the i18n gate (the repo has no general ESLint config):
//   npx eslint -c eslint.i18n.config.js src
// Two layers (docs/architecture/i18n.md):
//  1. Everywhere in src/: the Lingui correctness rules (a macro used the wrong way is a bug in any file).
//  2. Ratchet: files matched by scripts/i18n/done.json (all of src/) may not contain user-facing text
//     outside a macro (lingui/no-unlocalized-strings), except the files listed in
//     scripts/i18n/pending.json: areas that stay in Portuguese on purpose (/admin, the public form) and
//     files whose remaining findings are not interface copy (code samples, brand names, time zones).
//     pending.json only shrinks (src/i18n/lintRatchet.test.ts holds the ceiling); a new file is never
//     added to it.
import { readFileSync } from "node:fs";
import tseslint from "typescript-eslint";
import lingui from "eslint-plugin-lingui";
import reactHooks from "eslint-plugin-react-hooks";

const readList = (name) => JSON.parse(readFileSync(new URL(`./scripts/i18n/${name}`, import.meta.url), "utf8"));
const done = readList("done.json");
const pending = readList("pending.json");

const unlocalized = [
  "error",
  {
    ignore: [
      // One "word" that does not start with an uppercase letter: ids, keys, classes, routes, units.
      "^(?![A-ZÀ-Ý])\\S+$",
      // UPPERCASE constants and codes.
      "^[A-Z0-9_.:-]+$",
      // No letters at all (numbers, punctuation, separators, emoji-free symbols).
      "^[^A-Za-zÀ-ÿ]*$",
      // Tailwind/class lists: every token is lowercase and has no accent, and at least one has - : [ or /.
      "^(?=.*[-:\\[/])[a-z0-9\\s\\-:\\[\\]/.()%!#,_&>*+=']+$",
      // BCP 47 tags, MIME types, URLs, paths, e-mails, placeholders of code.
      "^[a-z]{2}(-[A-Z]{2})?$",
      "^[a-z]+/[a-z0-9.+-]+$",
      "^(https?:|mailto:|tel:|wa\\.me|/|\\./|\\.\\./|#|@/)",
    ],
    ignoreNames: [
      { regex: { pattern: "class(Name|es)?$", flags: "i" } },
      { regex: { pattern: "^[A-Z0-9_]+_(KEY|ID|EVENT|PATH|URL|CLASS|ATTR)$" } },
      { regex: { pattern: "^data-" } },
      { regex: { pattern: "^(on[A-Z]|aria-(hidden|live|current|haspopup|controls|describedby|labelledby|orientation|sort|autocomplete|invalid))" } },
      "key", "id", "htmlFor", "name", "type", "role", "variant", "size", "tone", "intent", "color", "align", "side",
      "href", "to", "src", "srcSet", "target", "rel", "method", "action", "lang", "dir", "inputMode", "autoComplete",
      "enterKeyHint", "accept", "pattern", "style", "styleName", "displayName", "testId", "viewBox", "d", "fill",
      "stroke", "strokeLinecap", "strokeLinejoin", "transform", "points", "xmlns", "width", "height", "event",
      "locale", "timeZone", "currency", "mode", "kind", "status", "field", "icon", "path", "queryKey", "storageKey",
    ],
    ignoreFunctions: [
      "cn", "clsx", "twMerge", "cva", "track", "require", "Error", "TypeError", "RangeError", "Symbol", "RegExp",
      "console.*", "*.addEventListener", "*.removeEventListener", "*.postMessage", "*.getElementById",
      "*.querySelector", "*.querySelectorAll", "*.closest", "*.matches", "*.getAttribute", "*.setAttribute",
      "*.removeAttribute", "*.includes", "*.indexOf", "*.startsWith", "*.endsWith", "*.split", "*.join",
      "*.replace", "*.replaceAll", "*.match", "*.test", "*.padStart", "*.padEnd", "*.localeCompare",
      "*.getItem", "*.setItem", "*.removeItem", "*.toLocale*String", "*.format", "*.get", "*.has", "*.set",
      "*.delete", "*.append", "*.searchParams.*", "URLSearchParams", "URL", "Intl.*", "navigate", "matchMedia",
      "*.matchMedia", "useMediaQuery", "useQuery", "useMutation", "useAction", "lazy", "import", "generateMessageId",
    ],
  },
];

export default tseslint.config(
  { ignores: ["**/*.test.ts", "**/*.test.tsx", "src/test/**", "src/i18n/locales/**"] },
  {
    files: ["src/**/*.{ts,tsx}"],
    languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
    // react-hooks and @typescript-eslint are registered (no rule enabled) only so the existing eslint-disable comments resolve.
    plugins: { lingui, "react-hooks": reactHooks, "@typescript-eslint": tseslint.plugin },
    linterOptions: { reportUnusedDisableDirectives: "off" },
    rules: {
      "lingui/t-call-in-function": "error",
      "lingui/no-single-variables-to-translate": "error",
      "lingui/no-expression-in-message": "error",
      "lingui/no-single-tag-to-translate": "error",
      "lingui/no-trans-inside-trans": "error",
    },
  },
  ...(done.length > 0
    ? [{ files: done, ignores: pending, plugins: { lingui }, rules: { "lingui/no-unlocalized-strings": unlocalized } }]
    : []),
);
