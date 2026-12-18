import { i18n } from "./index";

/**
 * Copy that lives at module level (objects and arrays of labels such as VOCAB) must not be built when
 * the module is imported: at that moment the language may not be active yet (the catalog loads before
 * React mounts, but after the imports run), and the prerender renders several languages in one process.
 *
 *   export const VOCAB = defineCopy(() => ({ inbox: { title: t`Conversas` } }));
 *
 * The returned value reads like the plain object (`VOCAB.inbox.title`, `Object.entries`, `.map` on an
 * array, spread, JSON.stringify), but the builder runs on first use and again only if the active
 * language changes. Read it INSIDE functions/components: `const { title } = VOCAB.inbox` at module
 * level freezes the text again (tests in defineCopy.test.ts show the difference).
 */
export function defineCopy<T extends object>(build: () => T): T {
  // Built once here only to learn the shape (array or object): the proxy target must be of the same
  // kind for Array.isArray. The text of this first build is reused only while the language is the same.
  let cached = { locale: i18n.locale, value: build() };
  const current = (): T => {
    if (cached.locale !== i18n.locale) cached = { locale: i18n.locale, value: build() };
    return cached.value;
  };
  const target = (Array.isArray(cached.value) ? [] : {}) as T;
  return new Proxy(target, {
    get: (_t, key) => {
      const value = current();
      const out = Reflect.get(value, key, value);
      // Array methods need the real array as `this`; functions of a copy object are returned as they
      // are (same identity on every read).
      return typeof out === "function" && Array.isArray(value) ? out.bind(value) : out;
    },
    has: (_t, key) => Reflect.has(current(), key),
    ownKeys: () => Reflect.ownKeys(current()),
    getOwnPropertyDescriptor: (t, key) => {
      const desc = Reflect.getOwnPropertyDescriptor(current(), key);
      if (!desc) return undefined;
      // Proxy invariant: configurable must match the target's own property when it has one (an
      // array's `length`), and be true for a property the target lacks.
      const own = Reflect.getOwnPropertyDescriptor(t, key);
      return { ...desc, configurable: own ? own.configurable : true };
    },
    set: () => {
      throw new TypeError("defineCopy: o texto é somente leitura");
    },
    defineProperty: () => {
      throw new TypeError("defineCopy: o texto é somente leitura");
    },
    deleteProperty: () => {
      throw new TypeError("defineCopy: o texto é somente leitura");
    },
  });
}
