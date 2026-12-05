import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(here, "..");

/** Minimal .env loader (no dependency): reads REPO_ROOT/.env if present. */
function loadDotEnv(): void {
  const path = resolve(REPO_ROOT, ".env");
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}
loadDotEnv();

function num(name: string, fallback: number): number {
  const v = process.env[name];
  if (v === undefined || v === "") return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid number for ${name}: ${v}`);
  return n;
}

export interface Config {
  attributionTag: string;
  celoAgentPrivateKey: string;
  celoRpcUrl: string;
  vaultApiKey: string;
  vaultApiUrl: string;
  vaultProxyUrl: string;
  vaultWalletHandle: string;
  hnUsername: string;
  hnCommentId: number;
  perCallCapUsd: number;
  dailyCapUsd: number;
  pendingApprovalTimeoutMin: number;
  ledgerPath: string;
  outputDir: string;
}

export function loadConfig(): Config {
  return {
    attributionTag: process.env.ATTRIBUTION_TAG ?? "",
    celoAgentPrivateKey: process.env.CELO_AGENT_PRIVATE_KEY ?? "",
    celoRpcUrl: process.env.CELO_RPC_URL ?? "https://rpc.ankr.com/celo",
    vaultApiKey: process.env.SELF_AGENT_PAY_API_KEY ?? "",
    vaultApiUrl: process.env.SELF_AGENT_PAY_API_URL ?? "",
    vaultProxyUrl: process.env.SELF_AGENT_PAY_PROXY_URL ?? "",
    vaultWalletHandle: process.env.VAULT_WALLET_HANDLE ?? "",
    hnUsername: process.env.HN_USERNAME ?? "DreamBerryHQ",
    hnCommentId: Number(process.env.HN_COMMENT_ID ?? "50774599"),
    perCallCapUsd: num("PER_CALL_CAP_USD", 0.01),
    dailyCapUsd: num("DAILY_CAP_USD", 0.05),
    pendingApprovalTimeoutMin: num("PENDING_APPROVAL_TIMEOUT_MIN", 12),
    ledgerPath: resolve(REPO_ROOT, "data/spend-ledger.json"),
    outputDir: resolve(REPO_ROOT, "output"),
  };
}

/** The ERC-8021 tag must look like celo_xxxxxxxxxxxx and be set before any tx. */
export function requireTag(cfg: Config): string {
  if (!/^celo_[0-9a-z]+$/i.test(cfg.attributionTag)) {
    throw new Error(
      "ATTRIBUTION_TAG is missing or malformed (expected celo_…). " +
        "It is issued at Loops House registration and must be set before the first transaction.",
    );
  }
  return cfg.attributionTag;
}
