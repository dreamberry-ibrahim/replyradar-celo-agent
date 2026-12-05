import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fmtUsd, type BudgetGuard } from "./budget.js";
import type { HnStatus } from "./hn.js";
import type { ScoredLead } from "./score.js";

export interface RunFacts {
  runAtIso: string;
  walletHandle?: string;
  vaultSignIn: { attempted: boolean; signedIn?: boolean; note: string };
  hn: HnStatus;
  leads: ScoredLead[];
  searchesRun: Array<{ id: string; routeId: string; status: string; amountMicro?: number; txRef?: string }>;
}

export function renderBrief(facts: RunFacts, budget: BudgetGuard): string {
  const lines: string[] = [];
  lines.push(`# ReplyRadar brief — ${facts.runAtIso.slice(0, 10)}`);
  lines.push("");
  lines.push(`Run at: ${facts.runAtIso}`);
  lines.push(`Named user: Ibrahim / DreamBerry studio (Fiverr: dreamberryibrah, Contra: dream_berry_925zbvdt)`);
  lines.push(`Agent wallet (Agent Vault): ${facts.walletHandle ?? "not discovered"}`);
  lines.push("");
  lines.push(`## 1. Hacker News — reply check`);
  lines.push("");
  lines.push(
    `Vault sign-in session: ${facts.vaultSignIn.attempted ? (facts.vaultSignIn.signedIn ? "signed in through Agent Vault (agent handled mock tokens only)" : "attempted") : "not attempted"} — ${facts.vaultSignIn.note}`,
  );
  lines.push(`Tracked comment: ${facts.hn.commentUrl} (by ${facts.hn.commentBy}, ${facts.hn.commentTimeIso})`);
  lines.push(`Direct replies: ${facts.hn.directReplyCount} · total responses walked: ${facts.hn.descendantCount}`);
  if (facts.hn.replies.length === 0) {
    lines.push(`No replies from other users yet.`);
  } else {
    for (const r of facts.hn.replies) {
      lines.push(`- **${r.by}** (${r.timeIso}) — ${r.url}`);
      lines.push(`  > ${r.text.replace(/\n/g, " ").slice(0, 280)}`);
    }
  }
  lines.push(`Profile karma: ${facts.hn.userKarma ?? "unknown"} · newer submissions since the comment: ${facts.hn.newerSubmissions.length}`);
  lines.push("");
  lines.push(`## 2. Hire-intent leads (paid searches on Buy, via Agent Vault x402)`);
  lines.push("");
  if (facts.leads.length === 0) {
    lines.push(`No leads passed the fit threshold in this run.`);
  } else {
    facts.leads.forEach((lead, i) => {
      lines.push(`### ${i + 1}. [${lead.platform}] ${lead.author} — fit ${lead.score}`);
      lines.push(`> ${lead.text.slice(0, 320)}`);
      lines.push(`- Source: ${lead.url || "(no direct link returned)"}`);
      lines.push(`- Matched service: ${lead.service}`);
      lines.push(`- Suggested outreach (DRAFT — owner sends manually, agent never contacts anyone): ${lead.angle}`);
      lines.push("");
    });
  }
  lines.push(`## 3. Spend ledger (this run)`);
  lines.push("");
  lines.push(`| Search | Route | Status | Amount | Settlement |`);
  lines.push(`|---|---|---|---|---|`);
  for (const s of facts.searchesRun) {
    lines.push(
      `| ${s.id} | ${s.routeId} | ${s.status} | ${s.amountMicro !== undefined ? fmtUsd(s.amountMicro) : "—"} | ${s.txRef ?? "—"} |`,
    );
  }
  const today = facts.runAtIso.slice(0, 10);
  lines.push("");
  lines.push(
    `Settled today (UTC): ${fmtUsd(budget.settledMicro(today))} · committed today: ${fmtUsd(budget.committedMicro(today))} · ` +
      `caps: ${fmtUsd(budget.perCallCapMicro)}/call, ${fmtUsd(budget.dailyCapMicro)}/day — enforced in src/budget.ts before any payment.`,
  );
  lines.push("");
  lines.push(`_ReplyRadar never contacts leads and never sees the owner's real password or any card. Outreach is drafted for the owner only._`);
  return lines.join("\n");
}

export function writeBrief(outputDir: string, markdown: string): string {
  mkdirSync(outputDir, { recursive: true });
  const path = resolve(outputDir, "brief.md");
  writeFileSync(path, markdown);
  return path;
}
