// coach-agent-generalization.test.ts — UC_COACH_AGENTS (2026-12-18, ECC synergy
// study): quota coaching injection widens beyond harness mode to the configured
// agent list, while TOOL GATING stays harness-only (local/inspection tools are
// never quota-blocked).
import { test } from "node:test";
import assert from "node:assert/strict";
import { isCoachAgent, isHarnessAgent } from "../src/index.js";

test("isCoachAgent: harness agents always coach targets", () => {
  assert.equal(isCoachAgent("usage-coach-harness"), true);
  assert.equal(isHarnessAgent("usage-coach-harness"), true);
});

test("isCoachAgent: default (no env) — non-harness agents are NOT targets", () => {
  delete process.env.UC_COACH_AGENTS;
  assert.equal(isCoachAgent("build"), false);
  assert.equal(isCoachAgent("ecc-reviewer"), false);
});

test("isCoachAgent: UC_COACH_AGENTS widens the injection audience", () => {
  process.env.UC_COACH_AGENTS = "build, ecc-reviewer";
  assert.equal(isCoachAgent("build"), true);
  assert.equal(isCoachAgent("ECC-Reviewer"), true, "case-insensitive");
  assert.equal(isCoachAgent("plan"), false, "unlisted agent stays out");
  delete process.env.UC_COACH_AGENTS;
});

test("tool gating stays harness-only: isHarnessAgent ignores UC_COACH_AGENTS", () => {
  process.env.UC_COACH_AGENTS = "build";
  assert.equal(isHarnessAgent("build"), false, "gating must never widen");
  assert.equal(isCoachAgent("build"), true, "injection widens");
  delete process.env.UC_COACH_AGENTS;
});
