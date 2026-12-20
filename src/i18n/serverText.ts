// Text that arrives from the server already written in Portuguese (error messages of mutations,
// labels of modules shared with convex/). The server keeps throwing/returning the Portuguese text;
// the client looks it up in a per-language dictionary (exact match) and shows the Portuguese when
// there is no entry. Zero changes in the server code. See docs/architecture/i18n.md.
let dictionary: Readonly<Record<string, string>> = {};

/** Installed by activateLocale together with the UI catalog. Empty for Portuguese. */
export function setServerDictionary(next: Readonly<Record<string, string>>): void {
  dictionary = next;
}

/** Translation of a server text, or the text itself. Never throws; non-strings come back as "". */
export function tServer(text: unknown): string {
  if (typeof text !== "string") return "";
  const hit = dictionary[text];
  return typeof hit === "string" && hit !== "" ? hit : text;
}
