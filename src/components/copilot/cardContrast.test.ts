// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { composite, contrastRatio, parseChannels, type Rgb } from "@/lib/contrast";

/** Text on the tinted proposal cards (`ProposalCards.tsx`), over the panel (`surface-raised`). */
const css = readFileSync(resolve(__dirname, "../../index.css"), "utf8");
const blockOf = (selector: string) => {
  const start = css.indexOf(`\n${selector} {`);
  return css.slice(start, css.indexOf("\n}", start));
};
const THEMES = {
  dark: blockOf(":root"),
  light: blockOf('[data-theme="light"]'),
  whatsapp: blockOf('[data-theme="whatsapp"]'),
  "whatsapp-dark": blockOf('[data-theme="whatsapp-dark"]'),
};
const token = (block: string, name: string): Rgb =>
  parseChannels(new RegExp(`--rgb-${name}:\\s*([\\d ]+);`).exec(block)?.[1] ?? "")!;

describe.each(Object.entries(THEMES))("contraste do cartão no tema %s", (_theme, block) => {
  it.each(["brand-500", "semantic-error"])("cartão com fundo %s/5", (tint) => {
    const card = composite(token(block, tint), token(block, "surface-raised"), 0.05);
    // "Ver tudo".
    expect(contrastRatio(token(block, "brand-400"), card)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(token(block, "text-secondary"), card)).toBeGreaterThanOrEqual(4.5);
    // Unchanged diff lines (`text-text-secondary/85`).
    expect(contrastRatio(composite(token(block, "text-secondary"), card, 0.85), card)).toBeGreaterThanOrEqual(4.5);
    // Removed and added diff lines.
    expect(contrastRatio(token(block, "danger-hover"), card)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(token(block, "semantic-success"), card)).toBeGreaterThanOrEqual(4.5);
  });
});
