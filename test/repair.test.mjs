import assert from "node:assert/strict";
import test from "node:test";

import { extractJsonBlocks, parseOrRepair, repairJson } from "../src/index.mjs";

test("valid JSON takes zero-repair fast path", () => {
  const raw = '{"status":"ok","items":[1,2,3]}';
  const res = parseOrRepair(raw);
  assert.equal(res.ok, true);
  assert.equal(res.repaired, false);
  assert.deepEqual(res.fixesApplied, []);
  assert.deepEqual(res.value, { status: "ok", items: [1, 2, 3] });
});

test("extracts JSON from prose wrappers and markdown code fences (closed and unclosed)", () => {
  const fenced = "Here is the structured output:\n```json\n{\"answer\": \"yes\", \"confidence\": 0.92,}\n```\nHope that helps!";
  const blocks = extractJsonBlocks(fenced);
  assert.equal(blocks.length, 1);

  const res = parseOrRepair(fenced);
  assert.equal(res.ok, true);
  assert.equal(res.repaired, true);
  assert.deepEqual(res.value, { answer: "yes", confidence: 0.92 });
  assert.ok(res.fixesApplied.includes("strip-code-fence"));
  assert.ok(res.fixesApplied.includes("remove-trailing-commas"));

  const unclosedFence = "Sure:\n```json\n{\"items\": [1, 2";
  const res2 = parseOrRepair(unclosedFence);
  assert.equal(res2.ok, true);
  assert.deepEqual(res2.value, { items: [1, 2] });
});

test("repairs single quotes, unquoted keys, comments, trailing commas, Python literals, and NaN/Infinity", () => {
  const messy = `{
    // line comment
    /* block comment */
    model: 'gpt-4o-mini',
    enabled: True,
    disabled: False,
    empty: None,
    score: NaN,
    upper: Infinity,
    lower: -Infinity,
    tags: ['alpha', 'beta',],
    nested: { ok: True, msg: "Keep 'True' and // inside strings untouched", },
  }`;

  const res = parseOrRepair(messy);
  assert.equal(res.ok, true);
  assert.equal(res.repaired, true);
  assert.deepEqual(res.value, {
    model: "gpt-4o-mini",
    enabled: true,
    disabled: false,
    empty: null,
    score: null,
    upper: null,
    lower: null,
    tags: ["alpha", "beta"],
    nested: { ok: true, msg: "Keep 'True' and // inside strings untouched" },
  });
  for (const expectedFix of [
    "strip-comments",
    "quote-unquoted-keys",
    "replace-single-quotes",
    "normalize-python-literals",
    "replace-nonfinite-numbers",
    "remove-trailing-commas",
  ]) {
    assert.ok(res.fixesApplied.includes(expectedFix), `Missing fix tag: ${expectedFix}`);
  }
});

test("recovers truncated strings, dangling colons/keys, and missing closing braces/brackets", () => {
  const truncated1 = '{"user": {"name": "Alice", "roles": ["admin", "editor';
  const r1 = parseOrRepair(truncated1);
  assert.equal(r1.ok, true);
  assert.deepEqual(r1.value, { user: { name: "Alice", roles: ["admin", "editor"] } });
  assert.ok(r1.fixesApplied.includes("close-unterminated-string"));
  assert.ok(r1.fixesApplied.includes("close-truncated-delimiters"));

  const truncated2 = '{"a": 1, "b":';
  const r2 = parseOrRepair(truncated2);
  assert.equal(r2.ok, true);
  assert.deepEqual(r2.value, { a: 1, b: null });

  const truncated3 = '{"a": 1, "partial_key';
  const r3 = parseOrRepair(truncated3);
  assert.equal(r3.ok, true);
  assert.deepEqual(r3.value, { a: 1 });
});

test("returns structured error on unrecoverable non-JSON input", () => {
  const bad = parseOrRepair("Sorry, I cannot comply with that request.");
  assert.equal(bad.ok, false);
  assert.equal(bad.value, null);
  assert.equal(bad.repaired, false);
  assert.ok(typeof bad.error === "string" && bad.error.length > 0);
  assert.throws(() => repairJson(123), TypeError);
});
