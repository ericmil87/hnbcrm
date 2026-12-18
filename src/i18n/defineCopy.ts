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
 * language changes. Nested plain objects and arrays are live views too, so `const t = VOCAB.inbox` at
 * module level keeps following the language. A STRING read at module level is still frozen
 * (`const { title } = VOCAB.inbox`): read texts inside functions/components (defineCopy.test.ts).
 */
export function defineCopy<T extends object>(build: () => T): T {
  // Built once here only to learn the shape (array or object): the proxy target must be of the same
  // kind for Array.isArray. The text of this first build is reused only while the language is the same.
  let cached = { locale: i18n.locale, value: build() };
  const root = (): T => {
    if (cached.locale !== i18n.locale) cached = { locale: i18n.locale, value: build() };
    return cached.value;
  };
  // One view per path, so `COPY.a === COPY.a` and a section kept in a module constant stays live.
  const views = new Map<string, object>();
  const isSection = (v: unknown): v is object => {
    if (v === null || typeof v !== "object") return false;
    if (Array.isArray(v)) return true;
    const proto = Object.getPrototypeOf(v);
    return proto === Object.prototype || proto === null;
  };
  const view = (path: readonly PropertyKey[]): object => {
    const id = path.map((k) => (typeof k === "symbol" ? k.toString() : `${typeof k}:${String(k)}`)).join("\u0000");
    const known = views.get(id);
    if (known) return known;
    // Walks from the root on every read: the section of the language that is active NOW.
    const current = (): object => {
      let node: unknown = root();
      for (const key of path) node = isSection(node) ? Reflect.get(node, key, node) : undefined;
      // The shape is the same in every language; an empty section only if a builder breaks that.
      return isSection(node) ? node : {};
    };
    const target: object = Array.isArray(current()) ? [] : {};
    const proxy = new Proxy(target, {
      get: (_t, key) => {
        const value = current();
        const out = Reflect.get(value, key, value);
        // Array methods need the real array as `this`; functions of a copy object are returned as they
        // are (same identity on every read).
        if (typeof out === "function") return Array.isArray(value) ? out.bind(value) : out;
        return isSection(out) ? view([...path, key]) : out;
      },
      has: (_t, key) => Reflect.has(current(), key),
      ownKeys: () => Reflect.ownKeys(current()),
      getOwnPropertyDescriptor: (t, key) => {
        const desc = Reflect.getOwnPropertyDescriptor(current(), key);
        if (!desc) return undefined;
        // Proxy invariant: configurable must match the target's own property when it has one (an
        // array's `length`), and be true for a property the target lacks.
        const own = Reflect.getOwnPropertyDescriptor(t, key);
        const value = "value" in desc && isSection(desc.value) ? view([...path, key]) : desc.value;
        return { ...desc, ...("value" in desc ? { value } : {}), configurable: own ? own.configurable : true };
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
    views.set(id, proxy);
    return proxy;
  };
  return view([]) as T;
}
