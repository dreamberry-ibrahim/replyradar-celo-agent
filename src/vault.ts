import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Config } from "./config.js";

/**
 * VaultClient — talks to Agent Vault's self-run MCP server (@agentvault/mcp)
 * over stdio, authenticated with the dashboard API key. The agent only ever
 * sees mock tokens and the wallet handle; the real HN password and the wallet
 * key never leave the Vault.
 *
 * Docs: https://docs.agentvault.io/mcp/tool-reference
 */

export interface ToolOutcome {
  ok: boolean;
  /** First-line status fields, e.g. {status:'ok', paid:'true', amount:'0.003960'} */
  fields: Record<string, string>;
  text: string;
  json?: unknown;
  isError: boolean;
}

function parseToolResult(result: unknown): ToolOutcome {
  const r = result as { content?: Array<{ type: string; text?: string }>; isError?: boolean };
  const texts = (r.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "");
  const text = texts.join("\n");
  const fields: Record<string, string> = {};
  const firstLine = text.split("\n")[0] ?? "";
  if (/^[a-z_]+=\S+( [a-z_]+=\S+)*$/.test(firstLine.trim())) {
    for (const pair of firstLine.trim().split(/\s+/)) {
      const i = pair.indexOf("=");
      if (i > 0) fields[pair.slice(0, i)] = pair.slice(i + 1);
    }
  }
  let json: unknown;
  const jsonStart = text.indexOf("{");
  if (jsonStart >= 0) {
    try {
      json = JSON.parse(text.slice(jsonStart));
    } catch {
      /* prose answer, no JSON */
    }
  }
  return { ok: !r.isError && fields.status !== "error", fields, text, json, isError: !!r.isError };
}

export class VaultClient {
  private client?: Client;
  private transport?: StdioClientTransport;
  private toolNames = new Set<string>();

  constructor(private readonly cfg: Config) {}

  async connect(): Promise<void> {
    if (!this.cfg.vaultApiKey) {
      throw new Error(
        "SELF_AGENT_PAY_API_KEY is not set. Create an API key in the Agent Vault dashboard " +
          "(API keys → New key, real cards + wallet access) and copy the env block from the framework picker.",
      );
    }
    this.transport = new StdioClientTransport({
      command: "npx",
      args: ["-y", "@agentvault/mcp"],
      env: {
        ...process.env,
        SELF_AGENT_PAY_API_KEY: this.cfg.vaultApiKey,
        ...(this.cfg.vaultApiUrl ? { SELF_AGENT_PAY_API_URL: this.cfg.vaultApiUrl } : {}),
        ...(this.cfg.vaultProxyUrl ? { SELF_AGENT_PAY_PROXY_URL: this.cfg.vaultProxyUrl } : {}),
      } as Record<string, string>,
    });
    this.client = new Client({ name: "replyradar", version: "1.0.0" }, { capabilities: {} });
    await this.client.connect(this.transport);
    const tools = await this.client.listTools();
    this.toolNames = new Set(tools.tools.map((t) => t.name));
  }

  async close(): Promise<void> {
    await this.client?.close().catch(() => undefined);
  }

  hasTool(name: string): boolean {
    return this.toolNames.has(name);
  }

  async call(name: string, args: Record<string, unknown>): Promise<ToolOutcome> {
    if (!this.client) throw new Error("VaultClient is not connected");
    const result = await this.client.callTool({ name, arguments: args });
    return parseToolResult(result);
  }

  /** Token catalog as parsed JSON (falls back to raw text search helpers). */
  async getCatalog(): Promise<{ outcome: ToolOutcome; session?: string }> {
    const outcome = await this.call("get_token_catalog", {});
    const session = outcome.fields.session ?? findSessionHandle(outcome.text);
    return { outcome, session };
  }

  /**
   * Pay for one Buy route through the agent wallet. Handles the owner-approval
   * pending loop: polls with the same idempotency key (never pays twice).
   * The caller is responsible for budget reserve/settle around this call.
   */
  async payRequest(opts: {
    card: string;
    url: string;
    body: Record<string, unknown>;
    maxAmountUsd: string;
    token?: string;
    timeoutMs: number;
    onPending?: (idempotencyKey: string) => void;
  }): Promise<{ paid: boolean; amountUsd?: number; txRef?: string; raw: string }> {
    const first = await this.call("pay_request", {
      card: opts.card,
      url: opts.url,
      method: "POST",
      body: opts.body,
      maxAmount: opts.maxAmountUsd,
      ...(opts.token ? { token: opts.token } : {}),
    });
    if (first.fields.status === "pending" || first.fields.waiting_on_owner === "true") {
      const key = first.fields.idempotency_key ?? first.fields.idempotencyKey;
      if (!key) throw new Error(`pay_request went pending without an idempotency key: ${first.text.slice(0, 300)}`);
      opts.onPending?.(key);
      const deadline = Date.now() + opts.timeoutMs;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20_000));
        const polled = this.hasTool("get_pending_result")
          ? await this.call("get_pending_result", { idempotencyKey: key }).catch(() => undefined)
          : undefined;
        const again = polled ?? (await this.call("pay_request", { card: opts.card, idempotencyKey: key }));
        if (again.fields.status === "pending") continue;
        return interpretPayOutcome(again);
      }
      throw new Error(
        `pay_request still pending after ${Math.round(opts.timeoutMs / 60000)} minutes — the account owner ` +
          `did not approve in time. Nothing was paid by this call. Idempotency key: ${key}`,
      );
    }
    return interpretPayOutcome(first);
  }
}

function interpretPayOutcome(o: ToolOutcome): { paid: boolean; amountUsd?: number; txRef?: string; raw: string } {
  if (o.isError || o.fields.status === "error") {
    throw new Error(`pay_request refused: ${o.text.slice(0, 400)}`);
  }
  const paid = o.fields.paid === "true";
  const amountUsd = o.fields.amount ? Number(o.fields.amount) : undefined;
  const txMatch = o.text.match(/0x[0-9a-fA-F]{64}/);
  return { paid, amountUsd, txRef: txMatch?.[0], raw: o.text };
}

/** Find `av_wallet_<userId>` anywhere in the catalog payload. */
export function findWalletHandle(catalogText: string, catalogJson: unknown): string | undefined {
  const fromText = catalogText.match(/av_wallet_[A-Za-z0-9]+/);
  if (fromText) return fromText[0];
  const seen = new Set<unknown>();
  const walk = (v: unknown): string | undefined => {
    if (typeof v === "string") {
      const m = v.match(/av_wallet_[A-Za-z0-9]+/);
      return m?.[0];
    }
    if (v && typeof v === "object") {
      if (seen.has(v)) return undefined;
      seen.add(v);
      for (const child of Object.values(v as Record<string, unknown>)) {
        const found = walk(child);
        if (found) return found;
      }
    }
    return undefined;
  };
  return walk(catalogJson);
}

export interface LoginTokens {
  usernameToken?: string;
  emailToken?: string;
  passwordToken?: string;
  raw: unknown;
}

/** Locate the saved login for a site (e.g. news.ycombinator.com) in the catalog. */
export function findLogin(catalogJson: unknown, siteNeedle: string): LoginTokens | undefined {
  const needle = siteNeedle.toLowerCase();
  let best: LoginTokens | undefined;
  const walk = (v: unknown): void => {
    if (!v || typeof v !== "object") return;
    const obj = v as Record<string, unknown>;
    const flat = JSON.stringify(obj).toLowerCase();
    if (flat.includes(needle) && obj.tokens && typeof obj.tokens === "object") {
      const t = obj.tokens as Record<string, unknown>;
      const pick = (...keys: string[]) => {
        for (const k of keys) if (typeof t[k] === "string") return t[k] as string;
        return undefined;
      };
      best = {
        usernameToken: pick("username", "user", "handle"),
        emailToken: pick("email"),
        passwordToken: pick("password", "pass"),
        raw: obj,
      };
    }
    for (const child of Object.values(obj)) walk(child);
  };
  walk(catalogJson);
  return best;
}

export function findSessionHandle(text: string): string | undefined {
  const m = text.match(/session[:=]\s*(s_[A-Za-z0-9]+)/);
  return m?.[1];
}
