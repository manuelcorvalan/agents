import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const script = join(dirname(fileURLToPath(import.meta.url)), "agents-verify.mjs");

test("agents-verify --self-test exits 0", () => {
  execFileSync("node", [script, "--self-test"], { stdio: "pipe" });
});

test("agents-verify on this repo exits 0 (no drift)", () => {
  execFileSync("node", [script], { stdio: "pipe" });
});
