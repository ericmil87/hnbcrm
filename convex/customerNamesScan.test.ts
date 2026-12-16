// @vitest-environment node
import { expect, test } from "vitest";
import { hash } from "node:crypto";
import { execSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";

// Guard de build: arquivo rastreado não nomeia cliente real (organizações ou
// pessoas). Dados de cliente ficam em `temp/` (gitignored); aqui usam-se nomes
// fictícios. Este arquivo NÃO contém os nomes: só digests SHA-256 dos termos
// normalizados (minúsculas, sem acento, não alfanuméricos viram um espaço).
//
// Como adicionar um termo sem escrevê-lo em arquivo rastreado:
//   printf '%s' "termo novo" | node scripts/customer-term-hash.mjs
// e cole o digest em FORBIDDEN_DIGESTS. Termos têm de 1 a 4 palavras.
//
// Trade-off: termos de uma palavra só (um primeiro nome, por exemplo) também
// pegam homônimos e palavras comuns em outro idioma. Se um falso positivo
// aparecer, troque a ocorrência por um nome fictício em vez de afrouxar o guard.
const FORBIDDEN_DIGESTS = new Set<string>([
  "57f62077f2be1597bc218171dfd22f1ae5cef287735b393a6615d670d8c8376a",
  "1c7b286b9425772ab6419b0a705cc62e7e2cee50829a66be8af76e2085f6daae",
  "bc4daee067f1f9d00765e44f2ad6e1c991f67a64d1f9a91d01c2417228e035f3",
  "2fb1af5f8671b55a3bedf3f9fcabbb0ba97ca93c0861f791caa99edafc6071d2",
  "ea8963db777f50f45763f11cb79195ec83b2b3147efbb14c95865a8f680bd640",
  "1b5ad527345d63c83456f021e5e69df945a5e8c8fa762f805def8c8d43f3e966",
  "bd994e7c666022169a2d053a2a29371ca93c64674356134819f0b0f109cb42ef",
  "7a8909dd9ec0a99c214efda92536f6f557bbf6aa6434b150782d0fabef43aa51",
  "d0a184c199f03bc05adfbccd1284b01a537fba7bb3b9efe6d2c2a1d2e70350e9",
  "9d16adbeeb866bde203615c786bf9fe7326afee8f4c7a9c2ea4644d00cb6323e",
  "618d42d73e401d249a6c5ea450e10343832579dd1b35006b1d081360c254a39b",
  "ba2403f6f6ff5b67fe948697845f443a96d5a741946206fc4430ba9d88c8022e",
]);

const MAX_WORDS = 4;
const MAX_TERM_CHARS = 32; // janela mais longa que isso nunca é um termo da lista: nem calcula o hash
const MAX_BYTES = 1_000_000;
const SKIP_PATH = /(^|\/)(node_modules|_generated|__fixtures__)\//;
const SKIP_FILE = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/;
const BINARY_EXT = /\.(png|jpe?g|gif|webp|avif|ico|svg|pdf|woff2?|ttf|otf|eot|mp[34]|webm|ogg|opus|wav|zip|gz|zst|tar|wasm|bin|lockb)$/i;

// Mesma normalização de scripts/customer-term-hash.mjs.
function words(text: string): string[] {
  const norm = text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return norm === "" ? [] : norm.split(" ");
}

const sha = (s: string) => hash("sha256", s);

/** Números das linhas de `content` em que alguma janela de 1–4 palavras casa com um digest. */
function findForbiddenLines(content: string, digests: Set<string>): number[] {
  const lines: number[] = [];
  const rows = content.split("\n");
  for (let i = 0; i < rows.length; i++) {
    const w = words(rows[i]);
    let hit = false;
    for (let a = 0; a < w.length && !hit; a++) {
      let len = -1;
      for (let n = 1; n <= MAX_WORDS && a + n <= w.length; n++) {
        len += w[a + n - 1].length + 1;
        if (len > MAX_TERM_CHARS) break;
        if (digests.has(sha(w.slice(a, a + n).join(" ")))) {
          hit = true;
          break;
        }
      }
    }
    if (hit) lines.push(i + 1);
  }
  return lines;
}

test("nenhum arquivo rastreado nomeia cliente real", () => {
  const files = execSync("git ls-files", { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\n")
    .filter((f) => f && !SKIP_PATH.test(f) && !SKIP_FILE.test(f) && !BINARY_EXT.test(f));
  expect(files.length).toBeGreaterThan(100); // sanity: o ls-files funcionou

  const hits: string[] = [];
  for (const file of files) {
    let buf: Buffer;
    try {
      if (statSync(file).size > MAX_BYTES) continue;
      buf = readFileSync(file);
    } catch {
      continue;
    }
    if (buf.includes(0)) continue; // binário
    for (const line of findForbiddenLines(buf.toString("utf8"), FORBIDDEN_DIGESTS)) {
      hits.push(`${file}:${line}: termo de cliente na linha ${line}; dados de cliente ficam em temp/, veja CLAUDE.md`);
    }
  }
  expect(hits, `Nome de cliente em arquivo rastreado:\n${hits.join("\n")}`).toEqual([]);
}, 120_000);

test("o detector acha o termo em qualquer posição, com acento e pontuação, e não acha vizinhos", () => {
  // Termo fictício montado em tempo de execução; só o digest entra no Set.
  const set = new Set([sha("zorbal quimera")]);
  expect(findForbiddenLines("nada\nver a Zörbal-Quimera, ok", set)).toEqual([2]);
  expect(findForbiddenLines("ZORBAL   quimera", set)).toEqual([1]);
  expect(findForbiddenLines("zorbal e quimera", set)).toEqual([]);
  expect(findForbiddenLines("zorbalquimera", set)).toEqual([]);
});
