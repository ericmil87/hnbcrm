// Generates the signing key pair of @convex-dev/auth for a self-hosted backend
// (same output as the "manual setup" of Convex Auth). Writes two files into the
// folder given as argument; they are secrets, keep them out of git.
//
//   node docker/selfhost/generate-auth-keys.mjs /root/hnbcrm-keys
//   npx convex env set JWT_PRIVATE_KEY < /root/hnbcrm-keys/jwt_private_key
//   npx convex env set JWKS < /root/hnbcrm-keys/jwks.json
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { exportJWK, exportPKCS8, generateKeyPair } from "jose";

const dir = process.argv[2];
if (!dir) {
  console.error("usage: node docker/selfhost/generate-auth-keys.mjs <output-folder>");
  process.exit(1);
}
const out = resolve(dir);
const privatePath = join(out, "jwt_private_key");
const jwksPath = join(out, "jwks.json");
if (existsSync(privatePath) || existsSync(jwksPath)) {
  console.error(`refusing to overwrite keys in ${out} (replacing them signs every user out)`);
  process.exit(1);
}

const keys = await generateKeyPair("RS256", { extractable: true });
const privateKey = (await exportPKCS8(keys.privateKey)).trimEnd().replace(/\n/g, " ");
const jwks = JSON.stringify({ keys: [{ use: "sig", ...(await exportJWK(keys.publicKey)) }] });

mkdirSync(out, { recursive: true, mode: 0o700 });
writeFileSync(privatePath, privateKey, { mode: 0o600 });
writeFileSync(jwksPath, jwks, { mode: 0o600 });
console.log(`wrote ${privatePath} and ${jwksPath}`);
