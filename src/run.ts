import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { BudgetGuard, usdToMicro } from "./budget.js";
import { loadConfig, type Config } from "./config.js";
import { fetchHnStatus } from "./hn.js";
import { extractLeads, SEARCHES, type RawLead } from "./searches.js";
import { scoreLeads } from "./score.js";
import { renderBrief, writeBrief, type RunFacts } from "./brief.js";
import { findLogin, findSessionHandle, findWalletHandle, VaultClient, type ToolOutcome } from "./vault.js";

/**
 * One ReplyRadar run:
 *  1. Connect to Agent Vault, read the token catalog, find the agent wallet.
 *  2. Sign in to Hacker News through the Vault (mock tokens only) — evidence
 *     for the Track 2 sign-in requirement; the HN login itself is saved in the
 *     Vault by the account holder, never by this code.
 *  3. Read the tracked HN comment's reply status via the public HN API.
 *  4. Pay for the hire-intent searches on Buy through the Vault wallet,
 *     each one gated by the BudgetGuard BEFORE the payment is attempted.
 *  5. Score/dedupe the leads and write output/brief.md.
 */

interface SessionLog {
  steps: Array<{ tool: string; ok: boolean; excerpt: string }>;
}

async function attemptHnSignIn(
  vault: VaultClient,
  catalog: ToolOutcome,
  catalogSession: string | undefined,
  cfg: Config,
  outputDir: string,
): Promise<RunFacts["vaultSignIn"]> {
  const login = findLogin(catalog.json, "ycombinator");
  if (!login?.passwordToken || !(login.usernameToken ?? login.emailToken)) {
    return {
      attempted: false,
      note: "No Hacker News login in the Vault token catalog yet — the account holder saves it in the dashboard (Vault → Logins). Owner step, pending.",
    };
  }
  const log: SessionLog = { steps: [] };
  const record = (tool: string, o: ToolOutcome) =>
    log.steps.push({ tool, ok: o.ok, excerpt: o.text.slice(0, 600) });
  let session = catalogSession;
  const withSession = (args: Record<string, unknown>) => (session ? { ...args, session } : args);
  try {
    const open = await vault.call(
      "open_page",
      withSession({ url: "https://news.ycombinator.com/login" }),
    );
    record("open_page", open);
    session = open.fields.session ?? findSessionHandle(open.text) ?? session;

    const fill = await vault.call(
      "fill_login",
      withSession({
        usernameField: 'input[name="acct"]',
        usernameToken: login.usernameToken ?? login.emailToken,
        passwordField: 'input[name="pw"]',
        passwordToken: login.passwordToken,
      }),
    );
    record("fill_login", fill);

    const press = await vault
      .call("press", withSession({ key: "Enter" }))
      .catch(async () => vault.call("click", withSession({ selector: 'input[type="submit"]' })));
    record("submit", press);

    const thread = await vault.call(
      "open_page",
      withSession({ url: `https://news.ycombinator.com/item?id=${cfg.hnCommentId}` }),
    );
    record("open_thread", thread);

    const observe = await vault.call("observe_page", withSession({})).catch(() => undefined);
    if (observe) record("observe_page", observe);
    const observed = (observe?.json ?? {}) as { accountControl?: boolean; signInPrompt?: boolean };
    const signedIn = observed.accountControl === true && observed.signInPrompt !== true;

    const report = await vault.call("get_run_report", withSession({})).catch(() => undefined);
    if (report) record("get_run_report", report);
    if (session) await vault.call("close_session", { session }).catch(() => undefined);

    mkdirSync(outputDir, { recursive: true });
    writeFileSync(resolve(outputDir, "vault-session-log.json"), JSON.stringify(log, null, 2));
    return {
      attempted: true,
      signedIn,
      note: `Session log written to output/vault-session-log.json (${log.steps.length} steps).`,
    };
  } catch (err) {
    mkdirSync(outputDir, { recursive: true });
    writeFileSync(resolve(outputDir, "vault-session-log.json"), JSON.stringify(log, null, 2));
    return { attempted: true, signedIn: false, note: `Session error: ${(err as Error).message.slice(0, 240)}` };
  }
}

function extractJsonPayload(raw: string): unknown {
  const start = raw.indexOf("{");
  if (start < 0) return { raw };
  try {
    return JSON.parse(raw.slice(start));
  } catch {
    return { raw };
  }
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  const budget = new BudgetGuard(cfg.ledgerPath, {
    perCallCapMicro: usdToMicro(cfg.perCallCapUsd),
    dailyCapMicro: usdToMicro(cfg.dailyCapUsd),
  });
  const vault = new VaultClient(cfg);
  await vault.connect();
  try {
    const { outcome: catalog, session } = await vault.getCatalog();
    const catalogObj = (catalog.json ?? {}) as Record<string, unknown>;
    if (typeof catalogObj.walletNote === "string" && catalogObj.walletNote) {
      throw new Error(
        `Agent Vault says the wallet is not ready. Owner action needed: "${catalogObj.walletNote}" ` +
          `(see the Wallet page in the Agent Vault dashboard).`,
      );
    }
    const walletHandle = cfg.vaultWalletHandle || findWalletHandle(catalog.text, catalog.json);
    if (!walletHandle) {
      throw new Error(
        "No agent wallet (av_wallet_…) in the token catalog. Set up the wallet in the dashboard " +
          "(Vault → Wallet → Set up wallet), fund it, and give the API key wallet access.",
      );
    }
    console.log(`Agent wallet: ${walletHandle}`);

    const vaultSignIn = await attemptHnSignIn(vault, catalog, session, cfg, cfg.outputDir);
    console.log(`HN Vault sign-in: attempted=${vaultSignIn.attempted} signedIn=${vaultSignIn.signedIn ?? "n/a"}`);

    const hn = await fetchHnStatus(cfg.hnUsername, cfg.hnCommentId);
    console.log(`HN comment ${hn.commentId}: ${hn.directReplyCount} direct replies, karma ${hn.userKarma ?? "?"}`);

    const searchesRun: RunFacts["searchesRun"] = [];
    const allLeads: RawLead[] = [];
    for (const spec of SEARCHES) {
      const callId = `${spec.id}-${new Date().toISOString().slice(0, 10)}-${Math.random().toString(36).slice(2, 8)}`;
      try {
        budget.reserve(callId, spec.routeId, usdToMicro(cfg.perCallCapUsd));
      } catch (err) {
        searchesRun.push({ id: spec.id, routeId: spec.routeId, status: `skipped — ${(err as Error).message}` });
        continue;
      }
      try {
        const res = await vault.payRequest({
          card: walletHandle,
          url: spec.url,
          body: spec.body,
          maxAmountUsd: cfg.perCallCapUsd.toFixed(2),
          token: "USDT",
          timeoutMs: cfg.pendingApprovalTimeoutMin * 60_000,
          onPending: (key) =>
            console.log(`[${spec.id}] waiting on owner approval in the Agent Vault dashboard (key ${key})…`),
        });
        if (res.paid) {
          const actualMicro = usdToMicro(res.amountUsd ?? cfg.perCallCapUsd);
          budget.settle(callId, spec.routeId, actualMicro, res.txRef, "pay_request via Agent Vault");
          searchesRun.push({ id: spec.id, routeId: spec.routeId, status: "paid", amountMicro: actualMicro, txRef: res.txRef });
        } else {
          budget.release(callId, spec.routeId, "route asked no payment");
          searchesRun.push({ id: spec.id, routeId: spec.routeId, status: "ok (no payment asked)" });
        }
        allLeads.push(...extractLeads(extractJsonPayload(res.raw), spec.platform));
      } catch (err) {
        budget.release(callId, spec.routeId, (err as Error).message.slice(0, 200));
        searchesRun.push({ id: spec.id, routeId: spec.routeId, status: `failed — ${(err as Error).message.slice(0, 200)}` });
      }
    }

    const facts: RunFacts = {
      runAtIso: new Date().toISOString(),
      walletHandle,
      vaultSignIn,
      hn,
      leads: scoreLeads(allLeads),
      searchesRun,
    };
    const briefPath = writeBrief(cfg.outputDir, renderBrief(facts, budget));
    writeFileSync(resolve(cfg.outputDir, "run-summary.json"), JSON.stringify(facts, null, 2));
    console.log(`Brief written: ${briefPath} (${facts.leads.length} leads, ${searchesRun.filter((s) => s.status === "paid").length} paid searches)`);
  } finally {
    await vault.close();
  }
}

main().catch((err) => {
  console.error(`ReplyRadar run failed: ${(err as Error).message}`);
  process.exit(1);
});
