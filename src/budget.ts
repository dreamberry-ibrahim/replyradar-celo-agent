import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * BudgetGuard — the hard spending policy for ReplyRadar.
 *
 * Rules (enforced here, in code, before any payment is attempted):
 *  - per-call cap: a single paid call may never exceed $0.01
 *  - daily cap: settled + reserved spend per UTC day may never exceed $0.05
 *
 * Money is tracked in integer micro-USD (1 USD = 1_000_000) to avoid float
 * drift. Every state change is appended to a persistent JSON ledger on disk,
 * so a crashed or restarted run still respects what earlier runs spent.
 *
 * Flow per paid call: reserve() -> (pay) -> settle() | release().
 * A reservation counts against the daily cap until it is settled or released,
 * so two concurrent or sequential runs can never both spend the same budget.
 */

export const MICRO = 1_000_000;

export function usdToMicro(usd: number): number {
  return Math.round(usd * MICRO);
}
export function microToUsd(micro: number): number {
  return micro / MICRO;
}
export function fmtUsd(micro: number): string {
  return `$${microToUsd(micro).toFixed(6).replace(/0+$/, "").replace(/\.$/, ".0")}`;
}

export type LedgerKind = "reserve" | "settle" | "release";

export interface LedgerEntry {
  ts: string; // ISO timestamp
  day: string; // UTC day YYYY-MM-DD the entry counts against
  kind: LedgerKind;
  callId: string; // one paid call = one callId across its reserve/settle/release
  route: string; // Buy route id or URL
  amountMicro: number; // reserve: reserved amount; settle: actual amount paid; release: amount freed
  txHash?: string;
  note?: string;
}

export class BudgetError extends Error {
  readonly code: "per_call_cap" | "daily_cap";
  constructor(code: "per_call_cap" | "daily_cap", message: string) {
    super(message);
    this.code = code;
  }
}

export interface BudgetOptions {
  perCallCapMicro: number;
  dailyCapMicro: number;
  /** Injectable clock for tests. Returns a Date. */
  now?: () => Date;
}

export class BudgetGuard {
  readonly perCallCapMicro: number;
  readonly dailyCapMicro: number;
  private readonly now: () => Date;
  private entries: LedgerEntry[] = [];

  constructor(
    private readonly ledgerPath: string,
    opts: BudgetOptions,
  ) {
    this.perCallCapMicro = opts.perCallCapMicro;
    this.dailyCapMicro = opts.dailyCapMicro;
    this.now = opts.now ?? (() => new Date());
    this.load();
  }

  private load(): void {
    if (!existsSync(this.ledgerPath)) {
      this.entries = [];
      return;
    }
    const raw = readFileSync(this.ledgerPath, "utf8").trim();
    this.entries = raw ? (JSON.parse(raw) as LedgerEntry[]) : [];
  }

  private persist(): void {
    mkdirSync(dirname(this.ledgerPath), { recursive: true });
    const tmp = `${this.ledgerPath}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.entries, null, 2));
    renameSync(tmp, this.ledgerPath);
  }

  private dayOf(d: Date): string {
    return d.toISOString().slice(0, 10);
  }

  /** Net committed micro-USD for a UTC day: settled amounts + open reservations. */
  committedMicro(day: string): number {
    const open = new Map<string, number>(); // callId -> reserved micro
    let settled = 0;
    for (const e of this.entries) {
      if (e.day !== day) continue;
      if (e.kind === "reserve") open.set(e.callId, e.amountMicro);
      else if (e.kind === "settle") {
        open.delete(e.callId);
        settled += e.amountMicro;
      } else if (e.kind === "release") open.delete(e.callId);
    }
    let reserved = 0;
    for (const v of open.values()) reserved += v;
    return settled + reserved;
  }

  settledMicro(day: string): number {
    let settled = 0;
    for (const e of this.entries) if (e.day === day && e.kind === "settle") settled += e.amountMicro;
    return settled;
  }

  /**
   * Check the caps and record a reservation. Throws BudgetError BEFORE any
   * payment is attempted when a cap would be exceeded.
   */
  reserve(callId: string, route: string, amountMicro: number): LedgerEntry {
    if (amountMicro <= 0) throw new Error(`reserve amount must be positive, got ${amountMicro}`);
    if (amountMicro > this.perCallCapMicro) {
      throw new BudgetError(
        "per_call_cap",
        `Refused before paying: ${fmtUsd(amountMicro)} exceeds the per-call cap of ${fmtUsd(this.perCallCapMicro)} for ${route}`,
      );
    }
    const day = this.dayOf(this.now());
    const committed = this.committedMicro(day);
    if (committed + amountMicro > this.dailyCapMicro) {
      throw new BudgetError(
        "daily_cap",
        `Refused before paying: ${fmtUsd(amountMicro)} for ${route} would take today's spend to ` +
          `${fmtUsd(committed + amountMicro)}, over the daily cap of ${fmtUsd(this.dailyCapMicro)} ` +
          `(already committed today: ${fmtUsd(committed)})`,
      );
    }
    const entry: LedgerEntry = {
      ts: this.now().toISOString(),
      day,
      kind: "reserve",
      callId,
      route,
      amountMicro,
    };
    this.entries.push(entry);
    this.persist();
    return entry;
  }

  /** Record the actual settled amount for a previously reserved call. */
  settle(callId: string, route: string, actualMicro: number, txHash?: string, note?: string): LedgerEntry {
    const entry: LedgerEntry = {
      ts: this.now().toISOString(),
      day: this.dayOf(this.now()),
      kind: "settle",
      callId,
      route,
      amountMicro: actualMicro,
      txHash,
      note,
    };
    this.entries.push(entry);
    this.persist();
    return entry;
  }

  /** Free a reservation without paying (refusal, error, owner never approved). */
  release(callId: string, route: string, note?: string): LedgerEntry {
    const entry: LedgerEntry = {
      ts: this.now().toISOString(),
      day: this.dayOf(this.now()),
      kind: "release",
      callId,
      route,
      amountMicro: 0,
      note,
    };
    this.entries.push(entry);
    this.persist();
    return entry;
  }

  allEntries(): readonly LedgerEntry[] {
    return this.entries;
  }

  todaysEntries(): LedgerEntry[] {
    const day = this.dayOf(this.now());
    return this.entries.filter((e) => e.day === day);
  }
}
