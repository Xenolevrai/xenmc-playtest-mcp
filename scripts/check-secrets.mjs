#!/usr/bin/env node
// Refuses to publish anything that looks like a secret or personal data.
// Run before every publish (and in CI): node scripts/check-secrets.mjs
// Scans every file tracked by git (or every file outside node_modules/dist when git is absent).
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "private key"],
  [/\b(ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{20,}/, "GitHub token"],
  [/\bsk-[A-Za-z0-9-_]{20,}/, "API key"],
  [/\bAKIA[0-9A-Z]{16}\b/, "AWS key"],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/, "Slack token"],
  [/(password|passwd|secret|token|apikey|api_key)\s*[:=]\s*["'][^"'\s]{12,}["']/i, "hard-coded secret"],
  [/icesecret(read|write)?\s*=\s*\S{8,}/i, "Murmur ICE secret"],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/, "IP address"],
  [/[A-Za-z]:[\\/]+Users[\\/]+(?!<|you\b|USER|%|Public\b)[A-Za-z0-9._-]+/i, "personal Windows path"],
  [/\/(home|Users)\/(?!you\b|user\b|runner\b|<)[a-z0-9._-]+\//i, "personal home path"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/i, "e-mail address"],
  [/xenuhc|xenolevrai\.fr|minestrator|o2switch/i, "private project reference"],
];
// Allowed on purpose: loopback/placeholder IPs, example e-mails, the noreply address in templates.
const ALLOW = [/\b127\.0\.0\.1\b/, /\b0\.0\.0\.0\b/, /\b1\.8\.\d\b/, /\b1\.\d{1,2}\.\d{1,2}\b/, /@example\.(com|org)/, /noreply@/, /@modelcontextprotocol\//, /@types\//];

let files;
try {
  files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] })
    .split("\n").filter(Boolean);
} catch {
  const walk = (d) => fs.readdirSync(path.join(root, d), { withFileTypes: true }).flatMap((e) =>
    ["node_modules", "dist", ".git", "reports", ".client-cache"].includes(e.name) ? [] :
      e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  files = walk(".");
}
const self = path.join("scripts", "check-secrets.mjs");
let problems = 0;
for (const f of files) {
  if (path.normalize(f) === self || /\.(png|gif|jpg|ico|jar)$/i.test(f)) continue;
  const lines = fs.readFileSync(path.join(root, f), "utf-8").split(/\r?\n/);
  lines.forEach((line, i) => {
    for (const [re, label] of RULES) {
      const m = line.match(re);
      if (m && !ALLOW.some((a) => a.test(m[0]))) {
        console.log(`${f}:${i + 1}: ${label}: ${line.trim().slice(0, 120)}`);
        problems++;
      }
    }
  });
}
if (problems) {
  console.log(`\n${problems} problem(s): fix them before publishing.`);
  process.exit(1);
}
console.log(`check-secrets: ${files.length} files clean.`);
