import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { newId, isId } from "../src/db/ids";

test("newId is 24 lowercase hex characters", () => {
  assert.match(newId(), /^[0-9a-f]{24}$/);
});

test("10,000 ids are unique", () => {
  const ids = new Set(Array.from({ length: 10_000 }, () => newId()));
  assert.equal(ids.size, 10_000);
});

test("ids made a second apart sort in time order", () => {
  const real = Date.now();
  const stamp = mock.method(Date, "now", () => real);
  const first = newId();
  stamp.mock.mockImplementation(() => real + 1000);
  const second = newId();
  stamp.mock.mockImplementation(() => real + 2000);
  const third = newId();
  stamp.mock.restore();
  assert.deepEqual([third, first, second].sort(), [first, second, third]);
});

test("isId accepts 24 lowercase hex and nothing else", () => {
  assert.equal(isId("6aeeb1c97db4dbb2660dd350"), true);
  assert.equal(isId("xyz"), false);
  assert.equal(isId("6AEEB1C97DB4DBB2660DD350"), false);
  assert.equal(isId("6aeeb1c97db4dbb2660dd35"), false);
  assert.equal(isId(undefined), false);
  assert.equal(isId(123), false);
});
