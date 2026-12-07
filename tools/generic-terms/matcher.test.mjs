import assert from "node:assert/strict";
import { test } from "node:test";
import { createMatcher, normalise } from "./matcher.mjs";

const match = createMatcher(["chiller", "air handling unit", "ups"]);

test("normalise splits identifier styles", () => {
  assert.equal(normalise("airHandlingUnit_ID"), "air handling unit id");
  assert.equal(normalise("HTTPServer"), "http server");
});

test("finds terms in identifiers, strings and multi-word forms", () => {
  assert.deepEqual(match("const chillerCount = 1"), ["chiller"]);
  assert.deepEqual(match("AirHandlingUnit"), ["air handling unit"]);
  assert.deepEqual(match("'UPS-01'"), ["ups"]);
});

test("does not match inside other words", () => {
  assert.deepEqual(match("groups setup chillers2 upsert"), []);
  assert.deepEqual(match("listChillers"), ["chiller"]);
  assert.deepEqual(match("const entityType = 'asset'"), []);
});
