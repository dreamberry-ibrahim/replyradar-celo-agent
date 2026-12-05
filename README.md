# ReplyRadar — a budget-capped reply & lead radar for a one-person studio

**Event:** Celo *Agents Open for Business* (Loops House) · **Track 2 — Agent Vault: Online & Onchain Checkouts (Self)**
**Named user:** Ibrahim, owner of DreamBerry, a one-person design studio (Fiverr `dreamberryibrah`, Contra `dream_berry_925zbvdt`).

## The real job

DreamBerry wins clients from public posts: a Hacker News *SEEKING WORK* comment in the
monthly freelancer thread, plus Fiverr and Contra listings. Two things fall through the
cracks every day: (1) replies to the HN post go unread, and (2) fresh hire-intent posts —
people on X and Reddit actively looking for a logo, landing-page or video-ad designer —
are never scanned. ReplyRadar does both jobs in one run:

1. **Signs in to Hacker News through Agent Vault.** The login lives in the Vault, saved
   by the account holder. The agent receives only mock tokens, drives the Vault's
   proxied browser, and checks the tracked comment's page signed-in. The real password
   is never in the agent's context, logs, or this repo.
2. **Checks reply status** on the studio's SEEKING WORK comment (HN item `50774599`)
   via the public HN API.
3. **Pays per request over x402** — from the Agent Vault wallet on Buy, in USD₮ on Celo
   mainnet — for four fresh hire-intent searches (two on X, two on Reddit).
4. **Delivers `output/brief.md`**: HN reply status, ranked and deduped leads with source
   links and a fit score, a suggested outreach angle per lead, and the run's spend
   ledger. Outreach is **draft only** — the agent never contacts anyone.

## Budget policy (enforced in code, not promises)

`src/budget.ts` gates every payment **before** it is attempted:

- **$0.01 per-call cap** — a route quoting more is refused, unpaid.
- **$0.05 daily cap** — settled + reserved spend per UTC day, persisted in
  `data/spend-ledger.json`, so restarts and repeat runs cannot overspend.
- Reserve → settle/release semantics with the settlement tx hash recorded per call.

`tests/budget.test.ts` proves the refusals (7 tests: per-call cap, daily cap, settle
accounting, release, persistence across instances, UTC day rollover).

The wallet is funded **only** with hackathon faucet funds (USD₮ faucet, 0.10 USD₮;
CELO faucet as fallback). No card was added to the Vault, no card checkout was made,
and the owner's spend on this entry is **$0**.

## Identity & attribution

- **ERC-8004:** ReplyRadar is registered in the Celo mainnet Identity Registry
  (`0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`); see `docs/EVIDENCE.md` for the
  agentId and registration tx. The registration file is `agent.json` in this repo.
- **ERC-8021:** every transaction the agent's owner sends carries the hackathon
  attribution tag **issued by Loops House for this project:
  `celo_5db491bd6a7a`**, appended to the calldata by `scripts/register-8004.ts`.
  (Note: the repo-slug derivation in
  [celo-org/attribution-tags](https://github.com/celo-org/attribution-tags)
  gives a different value for this slug, so the script treats the Loops-issued
  tag as canonical and refuses to send on any mismatch.) x402 payments carry
  attribution through the registered PayTo/wallet instead, per the event FAQ.
- **No Self Agent ID** was created: it is required only in Track 3, which this entry
  deliberately does not enter.

## Architecture

```
src/
  config.ts    env + caps                budget.ts   caps + persistent spend ledger
  vault.ts     Agent Vault MCP client    hn.ts       HN reply status (public API)
  searches.ts  the 4 Buy routes          score.ts    dedupe + fit scoring
  brief.ts     brief.md renderer         run.ts      the pipeline
scripts/
  register-8004.ts   tagged ERC-8004 registration (+ --finalize for setAgentURI)
  check-wallet.ts    read-only CELO / USD₮ / USDC balances
  fill-evidence.ts   regenerate docs/EVIDENCE.md from registration + run data
```

Agent Vault integration uses the self-run MCP server (`@agentvault/mcp`) with a
dashboard API key: `get_token_catalog` → wallet handle + login tokens →
`pay_request` for Buy routes (with the owner-approval pending loop handled by
idempotency key, so a payment can never be made twice) → browser tools
(`open_page`, `fill_login`, `observe_page`, `get_run_report`) for the HN sign-in.

## Run it

```bash
npm install
cp .env.example .env   # fill in the Agent Vault API key block + wallet handle
npm test               # budget policy tests
npm run check-wallet   # balances (read-only)
npm run run            # one full run → output/brief.md
```

Prerequisites (account holder, one time): an Agent Vault account (Free plan, no
card), the agent wallet set up and funded from the faucets, an API key with wallet
access, the Hacker News login saved under Vault → Logins, and the Buy search
providers approved on the Wallet → Marketplace tab.

## Evidence

`docs/EVIDENCE.md` — agentId, registration tx, Vault sign-in result, every x402
settlement tx, and the payout wallet, all verifiable on Celoscan.
