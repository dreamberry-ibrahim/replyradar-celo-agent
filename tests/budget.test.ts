import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BudgetError, BudgetGuard, usdToMicro } from "../src/budget.js";

const CAPS = { perCallCapMicro: usdToMicro(0.01), dailyCapMicro: usdToMicro(0.05) };

function freshGuard(now?: () => Date) {
  const dir = mkdtempSync(join(tmpdir(), "replyradar-ledger-"));
  const path = join(dir, "spend-ledger.json");
  const guard = new BudgetGuard(path, { ...CAPS, now });
  return { guard, path, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("per-call cap: a $0.011 call is refused before paying", () => {
  const { guard, cleanup } = freshGuard();
  assert.throws(
    () => guard.reserve("c1", "x.posts.search", usdToMicro(0.011)),
    (e: unknown) => e instanceof BudgetError && e.code === "per_call_cap",
  );
  assert.equal(guard.allEntries().length, 0, "a refused call writes no ledger entry");
  cleanup();
});

test("per-call cap boundary: exactly $0.01 is allowed", () => {
  const { guard, cleanup } = freshGuard();
  guard.reserve("c1", "x.posts.search", usdToMicro(0.01));
  assert.equal(guard.committedMicro(new Date().toISOString().slice(0, 10)), usdToMicro(0.01));
  cleanup();
});

test("daily cap: five $0.01 reservations fill the day; the sixth is refused", () => {
  const { guard, cleanup } = freshGuard();
  for (let i = 0; i < 5; i++) guard.reserve(`c${i}`, "x.posts.search", usdToMicro(0.01));
  assert.throws(
    () => guard.reserve("c6", "reddit.posts.search", usdToMicro(0.005)),
    (e: unknown) => e instanceof BudgetError && e.code === "daily_cap",
  );
  cleanup();
});

test("settle replaces the reservation with the actual (lower) amount", () => {
  const { guard, cleanup } = freshGuard();
  const day = new Date().toISOString().slice(0, 10);
  guard.reserve("c1", "x.posts.search", usdToMicro(0.01));
  guard.settle("c1", "x.posts.search", usdToMicro(0.00396), "0xabc");
  assert.equal(guard.committedMicro(day), usdToMicro(0.00396));
  assert.equal(guard.settledMicro(day), usdToMicro(0.00396));
  // The freed headroom is spendable again.
  guard.reserve("c2", "reddit.posts.search", usdToMicro(0.01));
  cleanup();
});

test("release frees a reservation without paying", () => {
  const { guard, cleanup } = freshGuard();
  const day = new Date().toISOString().slice(0, 10);
  guard.reserve("c1", "x.posts.search", usdToMicro(0.01));
  guard.release("c1", "x.posts.search", "owner did not approve");
  assert.equal(guard.committedMicro(day), 0);
  assert.equal(guard.settledMicro(day), 0);
  cleanup();
});

test("ledger persists across instances (a restarted run respects earlier spend)", () => {
  const { guard, path, cleanup } = freshGuard();
  guard.reserve("c1", "x.posts.search", usdToMicro(0.01));
  guard.settle("c1", "x.posts.search", usdToMicro(0.01), "0xdef");
  const reopened = new BudgetGuard(path, CAPS);
  const day = new Date().toISOString().slice(0, 10);
  assert.equal(reopened.settledMicro(day), usdToMicro(0.01));
  assert.equal(reopened.allEntries().length, 2);
  cleanup();
});

test("a new UTC day resets the daily budget", () => {
  let clock = new Date("2026-12-06T10:00:00Z");
  const { guard, cleanup } = freshGuard(() => clock);
  for (let i = 0; i < 5; i++) {
    guard.reserve(`d1-${i}`, "x.posts.search", usdToMicro(0.01));
    guard.settle(`d1-${i}`, "x.posts.search", usdToMicro(0.01));
  }
  assert.throws(() => guard.reserve("d1-x", "x.posts.search", usdToMicro(0.01)), BudgetError);
  clock = new Date("2026-12-07T00:00:01Z");
  guard.reserve("d2-0", "x.posts.search", usdToMicro(0.01));
  assert.equal(guard.settledMicro("2026-12-07"), 0);
  assert.equal(guard.committedMicro("2026-12-07"), usdToMicro(0.01));
  cleanup();
});
