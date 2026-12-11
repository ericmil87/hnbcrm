// Front REAL contra o backend LOCAL (so para cenarios com tela). Nada de login de verdade: o par de chaves RSA do local
// (JWT_PRIVATE_KEY/JWKS ja publicados no backend por uma rodada anterior; arquivos em $E2E_HOME/keys) assina um JWT do membro
// e o navegador o recebe no localStorage, no formato do Convex Auth. O vite roda direto (sem `convex dev`), apontado para 127.0.0.1.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { SignJWT, importPKCS8 } from "jose";
import { ROOT, Ctx } from "./lib.mjs";

const HOME = process.env.E2E_HOME ?? "/tmp/hnb-e2e-agenda";
const CONVEX_URL = "http://127.0.0.1:3210";
const SITE_URL = "http://127.0.0.1:3211";
export const APP_PORT = 5179;
export const APP_URL = `http://127.0.0.1:${APP_PORT}`;
export const SHOTS = process.env.E2E_SHOTS ?? "/home/eric/orca/workspaces/clawcrm-repo/agenda-v2-melhorias/temp/agenda-v2/e2e-acertos-2026-12-11";

const PW = "/home/eric/projects/aft-gerador/node_modules/.pnpm/playwright-core@1.64.1/node_modules/playwright-core";
const { chromium } = createRequire(import.meta.url)(PW);

let vite = null;
export async function startApp() {
  if (vite) return;
  const alive = await fetch(APP_URL).then((r) => r.ok).catch(() => false);
  if (alive) return;
  vite = spawn("npx", ["vite", "--port", String(APP_PORT), "--host", "127.0.0.1", "--strictPort"], {
    cwd: ROOT,
    env: { ...process.env, VITE_CONVEX_URL: CONVEX_URL, CONVEX_DEPLOY_KEY: "", CONVEX_DEPLOYMENT: "" },
    stdio: "ignore",
    detached: true,
  });
  for (let i = 0; i < 90; i++) {
    if (await fetch(APP_URL).then((r) => r.ok).catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("vite nao subiu");
}
export function stopApp() {
  if (vite) {
    try { process.kill(-vite.pid); } catch { /* ja morreu */ }
    vite = null;
  }
}

function privateKeyPem() {
  const raw = readFileSync(path.join(HOME, "keys", "priv"), "utf8").trim();
  const body = raw.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "").replace(/\s+/g, "");
  return `-----BEGIN PRIVATE KEY-----\n${body.match(/.{1,64}/g).join("\n")}\n-----END PRIVATE KEY-----\n`;
}
export async function mintToken(userId, sessionId = "e2e") {
  const key = await importPKCS8(privateKeyPem(), "RS256");
  return await new SignJWT({ sub: `${userId}|${sessionId}` })
    .setProtectedHeader({ alg: "RS256" })
    .setIssuedAt()
    .setIssuer(SITE_URL)
    .setAudience("convex")
    .setExpirationTime("12h")
    .sign(key);
}

let browser = null;
/**
 * Abre uma pagina logada como `person` ({userId}). `viewport` padrao = celular 360x740 com toque.
 * `prefs` (opcional) = chave/valor do localStorage escritos antes da pagina carregar (ex.: densidade da agenda).
 */
export async function openAs(person, { width = 360, height = 740, touch = true, storage = {} } = {}) {
  await startApp();
  browser ??= await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox"] });
  const sess = new Ctx("ui").call("e2eLocalWorld:seedAuthSession", { userId: person.userId });
  const token = await mintToken(person.userId, sess.sessionId);
  const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, deviceScaleFactor: 2, locale: "pt-BR", timezoneId: "America/Sao_Paulo" });
  const ns = CONVEX_URL.replace(/[^a-zA-Z0-9]/g, "");
  await ctx.addInitScript(([k, v, rk, rv, extra]) => {
    if (!localStorage.getItem(k)) { localStorage.setItem(k, v); localStorage.setItem(rk, rv); }
    for (const [a, b] of Object.entries(extra)) localStorage.setItem(a, b);
  }, [`__convexAuthJWT_${ns}`, token, `__convexAuthRefreshToken_${ns}`, sess.refreshToken, storage]);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error" && /ReturnsValidation|ArgumentValidation|Uncaught/.test(m.text())) errors.push(m.text().slice(0, 300)); });
  return { ctx, page, errors };
}

export async function shot(page, name) {
  mkdirSync(SHOTS, { recursive: true });
  const file = path.join(SHOTS, `${name}.png`);
  await page.screenshot({ path: file, fullPage: false });
  return file;
}
export async function closeUi() {
  if (browser) await browser.close().catch(() => {});
  browser = null;
  stopApp();
}
export const keysOk = () => existsSync(path.join(HOME, "keys", "priv"));

/** URL do detalhe de um agendamento na Agenda (o dia vem do inicio, no fuso da org: UTC-3). */
export const detailUrl = (id, startTime, extra = "") =>
  `${APP_URL}/app/calendario?appt=${id}&data=${new Date(startTime - 3 * 3600_000).toISOString().slice(0, 10)}${extra}`;
export const bodyText = async (page) => await page.locator("body").innerText();
/** Espera o texto aparecer (ou estoura com o texto da pagina no erro). */
export async function seeText(page, re, ms = 15_000) {
  try {
    await page.getByText(re).first().waitFor({ timeout: ms });
  } catch {
    throw new Error(`texto ${re} nao apareceu na tela. Tela: ${(await bodyText(page)).replace(/\s+/g, " ").slice(0, 500)}`);
  }
}
