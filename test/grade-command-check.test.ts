// grade-command-check.test.ts — command-type deterministic checks (2026-12-18).
// Semantic-level grading: run a real local command and judge by exit code +
// stdout regexes. Absorbs what ECC's run-tests/lint-check tools did, with no
// ECC dependency — the command IS the check.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evalChecks, formatCheckReport } from "../src/grade-checks.js";

const DIR = mkdtempSync(join(tmpdir(), "uc-cmdcheck-"));
writeFileSync(join(DIR, "seed.txt"), "hello\n");

test("command: exit 0 passes, exit 1 fails, output tail shown on FAIL", () => {
  const ok = evalChecks(DIR, [{ type: "command", run: "true" }]);
  assert.equal(ok.results[0].pass, true);
  const bad = evalChecks(DIR, [{ type: "command", run: "echo boom >&2; exit 1" }]);
  assert.equal(bad.results[0].pass, false);
  assert.match(bad.results[0].detail, /exit=1 \(need 0\)/);
  assert.match(bad.results[0].detail, /boom/, "FAIL detail carries output tail");
});

test("command: nonzero expectExit (grep-style exit semantics)", () => {
  const r = evalChecks(DIR, [{ type: "command", run: "grep -q zzz seed.txt || true; grep -q zzz seed.txt", expectExit: 1 }]);
  // grep exits 1 when not found — expect exactly that
  assert.equal(r.results[0].pass, true, `expectExit=1 honored: ${r.results[0].detail}`);
});

test("command: stdoutPattern hit/miss and stdoutAbsent clean/hit", () => {
  const hit = evalChecks(DIR, [{ type: "command", run: "echo 'tests: 5 passed'", stdoutPattern: "5 passed" }]);
  assert.equal(hit.results[0].pass, true);
  const miss = evalChecks(DIR, [{ type: "command", run: "echo 'tests: 4 passed'", stdoutPattern: "5 passed" }]);
  assert.equal(miss.results[0].pass, false);
  assert.match(miss.results[0].detail, /stdoutPattern MISS/);
  const clean = evalChecks(DIR, [{ type: "command", run: "echo ok", stdoutAbsent: "FAIL" }]);
  assert.equal(clean.results[0].pass, true);
  const dirty = evalChecks(DIR, [{ type: "command", run: "echo 'FAIL src/x.ts'", stdoutAbsent: "FAIL" }]);
  assert.equal(dirty.results[0].pass, false);
  assert.match(dirty.results[0].detail, /stdoutAbsent HIT\(bad\)/);
});

test("command: timeout → FAIL with timeout marker, no eternal hang", () => {
  const t0 = Date.now();
  const r = evalChecks(DIR, [{ type: "command", run: "sleep 5", timeoutMs: 1000 }]);
  assert.equal(r.results[0].pass, false);
  assert.match(r.results[0].detail, /timeout/);
  assert.ok(Date.now() - t0 < 4000, "timed out near the 1s budget");
});

test("command: cwd resolves relative to root", () => {
  const r = evalChecks(DIR, [{ type: "command", run: "cat seed.txt", cwd: "." }]);
  assert.equal(r.results[0].pass, true);
  const r2 = evalChecks(DIR, [{ type: "command", run: "pwd", stdoutPattern: "uc-cmdcheck" }]);
  assert.equal(r2.results[0].pass, true, `runs in the root dir: ${r2.results[0].detail.slice(0, 80)}`);
});

test("command: missing/empty run → FAIL (not crash)", () => {
  const r = evalChecks(DIR, [{ type: "command", run: "" }]);
  assert.equal(r.results[0].pass, false);
  assert.match(r.results[0].detail, /non-empty/);
});

test("command: invalid stdout regex → FAIL with invalid marker", () => {
  const r = evalChecks(DIR, [{ type: "command", run: "echo hi", stdoutPattern: "([unclosed" }]);
  assert.equal(r.results[0].pass, false);
  assert.match(r.results[0].detail, /invalid/);
});

test("formatCheckReport renders command rows like the others", () => {
  const r = evalChecks(DIR, [{ type: "command", run: "echo ok" }]);
  const line = formatCheckReport(r);
  assert.match(line, /^PASS \[command\]/);
  assert.match(line, /exit=0 \(need 0\)/);
});
