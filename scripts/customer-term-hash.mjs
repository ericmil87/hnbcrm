#!/usr/bin/env node
// Imprime o digest SHA-256 de um termo para `convex/customerNamesScan.test.ts`,
// sem o termo precisar aparecer em arquivo rastreado.
//   printf '%s' "nome do cliente" | node scripts/customer-term-hash.mjs
// (uma linha por termo; várias linhas geram vários digests, na mesma ordem)
// A normalização TEM de ser idêntica à do teste: minúsculas, sem acento,
// qualquer sequência não alfanumérica vira um espaço.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export function normalize(text) {
  return text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function digest(term) {
  return createHash("sha256").update(normalize(term)).digest("hex").slice(0, 40);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const line of readFileSync(0, "utf8").split("\n")) {
    if (normalize(line) !== "") console.log(digest(line));
  }
}
