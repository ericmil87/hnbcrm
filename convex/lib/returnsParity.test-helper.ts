/**
 * Paridade com `returns`: o `convex-test` não valida o retorno, e o runtime recusa campo a mais ou de menos.
 * Devolve o caminho da primeira divergência, ou `null`.
 */
export const returnsMismatch = (validator: unknown, value: unknown): string | null => mismatch(validator as AnyValidator, value, "$");

type AnyValidator = {
  kind: string; isOptional?: string; value?: unknown;
  fields?: Record<string, AnyValidator>; element?: AnyValidator; members?: AnyValidator[];
};
function mismatch(validator: AnyValidator, value: unknown, at: string): string | null {
  switch (validator.kind) {
    case "object": {
      if (typeof value !== "object" || value === null) return `${at}: não é objeto`;
      const fields = validator.fields!;
      const extra = Object.keys(value).find((k) => !(k in fields));
      if (extra) return `${at}.${extra}: campo a mais`;
      for (const [k, f] of Object.entries(fields)) {
        const child = (value as Record<string, unknown>)[k];
        if (child === undefined && f.isOptional === "optional") continue;
        const bad = mismatch(f, child, `${at}.${k}`);
        if (bad) return bad;
      }
      return null;
    }
    case "array":
      if (!Array.isArray(value)) return `${at}: não é lista`;
      return value.map((x, i) => mismatch(validator.element!, x, `${at}[${i}]`)).find((x) => x !== null) ?? null;
    case "union":
      return validator.members!.some((m) => mismatch(m, value, at) === null) ? null : `${at}: fora da união`;
    case "literal":
      return value === validator.value ? null : `${at}: literal`;
    case "null":
      return value === null ? null : `${at}: não é null`;
    case "id":
    case "string":
      return typeof value === "string" ? null : `${at}: não é texto`;
    case "float64":
      return typeof value === "number" ? null : `${at}: não é número`;
    case "boolean":
      return typeof value === "boolean" ? null : `${at}: não é booleano`;
    default:
      return `${at}: tipo ${validator.kind} não previsto`;
  }
}
