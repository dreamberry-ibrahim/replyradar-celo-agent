import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  http,
  keccak256,
  toHex,
  type Hex,
  type Log,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celo } from "viem/chains";
import { codeFromRepo, toDataSuffix } from "@celo/attribution-tags";

/**
 * Register ReplyRadar on the ERC-8004 Identity Registry (Celo mainnet),
 * with the hackathon's ERC-8021 attribution tag appended to the calldata.
 *
 * The tag is derived from the GitHub repo slug by the Celo Builders platform
 * (see celo-org/attribution-tags BUILDERS.md): codeFromRepo reproduces it.
 * We still cross-check against ATTRIBUTION_TAG from the environment / the
 * value Loops House shows after registration, and refuse to send on mismatch.
 *
 * Usage:
 *   npm run register-8004              → register(agentURI), prints agentId
 *   npm run register-8004 -- --finalize <agentId>
 *                                      → setAgentURI after agent.json was
 *                                        updated with the registrations entry
 */

const REPO_SLUG = "dreamberry-ibrahim/replyradar-celo-agent";
const REGISTRY = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432" as const;
const AGENT_URI =
  process.env.AGENT_URI ??
  `https://raw.githubusercontent.com/${REPO_SLUG}/main/agent.json`;

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");

const IDENTITY_ABI = [
  {
    type: "function",
    name: "register",
    stateMutability: "nonpayable",
    inputs: [{ name: "agentURI", type: "string" }],
    outputs: [{ name: "agentId", type: "uint256" }],
  },
  {
    type: "function",
    name: "setAgentURI",
    stateMutability: "nonpayable",
    inputs: [
      { name: "agentId", type: "uint256" },
      { name: "newURI", type: "string" },
    ],
    outputs: [],
  },
  {
    type: "event",
    name: "Registered",
    inputs: [
      { name: "agentId", type: "uint256", indexed: true },
      { name: "agentURI", type: "string", indexed: false },
      { name: "owner", type: "address", indexed: true },
    ],
  },
] as const;

function loadPrivateKey(): Hex {
  if (process.env.CELO_AGENT_PRIVATE_KEY) return process.env.CELO_AGENT_PRIVATE_KEY as Hex;
  const keysPath = resolve(repoRoot, "../.keys.env");
  if (existsSync(keysPath)) {
    const m = readFileSync(keysPath, "utf8").match(/^CELO_AGENT_PRIVATE_KEY=(0x[0-9a-fA-F]+)$/m);
    if (m) return m[1] as Hex;
  }
  throw new Error("CELO_AGENT_PRIVATE_KEY not set and no ../.keys.env found");
}

function resolveTag(): string {
  const derived = codeFromRepo(REPO_SLUG);
  const fromEnv = process.env.ATTRIBUTION_TAG;
  if (fromEnv && fromEnv !== derived) {
    throw new Error(
      `ATTRIBUTION_TAG (${fromEnv}) does not match the repo-derived tag (${derived}). ` +
        `Check the tag Loops House shows for this repo before sending anything.`,
    );
  }
  return fromEnv ?? derived;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const finalizeIdx = args.indexOf("--finalize");
  const tag = resolveTag();
  const account = privateKeyToAccount(loadPrivateKey());
  const rpc = process.env.CELO_RPC_URL ?? "https://rpc.ankr.com/celo";
  const pub = createPublicClient({ chain: celo, transport: http(rpc) });
  const wallet = createWalletClient({ account, chain: celo, transport: http(rpc) });

  const balance = await pub.getBalance({ address: account.address });
  console.log(`Registrar: ${account.address} · CELO balance: ${Number(balance) / 1e18}`);
  if (balance === 0n) {
    console.error(
      "No CELO for gas. Claim the hackathon CELO faucet (code PM2M4C, 0.25 CELO) to this address first:\n" +
        "  https://app.faucetdrops.io/faucet/celo-agentic-hackathons-celo-3585",
    );
    process.exit(2);
  }

  const suffix = toDataSuffix(tag) as Hex;
  const withTag = (data: Hex): Hex => (data + suffix.slice(2)) as Hex;

  if (finalizeIdx >= 0) {
    const agentId = BigInt(args[finalizeIdx + 1]);
    const data = withTag(
      encodeFunctionData({ abi: IDENTITY_ABI, functionName: "setAgentURI", args: [agentId, AGENT_URI] }),
    );
    const hash = await wallet.sendTransaction({ to: REGISTRY, data });
    const receipt = await pub.waitForTransactionReceipt({ hash });
    console.log(`setAgentURI(${agentId}) mined: ${hash} (status ${receipt.status})`);
    return;
  }

  const data = withTag(
    encodeFunctionData({ abi: IDENTITY_ABI, functionName: "register", args: [AGENT_URI] }),
  );
  console.log(`Registering agentURI=${AGENT_URI} with tag ${tag} …`);
  const hash = await wallet.sendTransaction({ to: REGISTRY, data });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  // Decode the Registered(uint256,string,address) event manually:
  // topics[0] = event signature, topics[1] = indexed agentId, topics[2] = indexed owner.
  const registeredTopic = keccak256(toHex("Registered(uint256,string,address)"));
  const regLog = (receipt.logs as Log[]).find(
    (l) => l.address.toLowerCase() === REGISTRY.toLowerCase() && l.topics[0] === registeredTopic,
  );
  const agentId = regLog?.topics[1] ? BigInt(regLog.topics[1]) : undefined;
  console.log(`Registration tx: ${hash} (status ${receipt.status})`);
  console.log(`agentId: ${agentId !== undefined ? agentId.toString() : "NOT FOUND in receipt — check the tx on celoscan"}`);

  const evidence = {
    agentId: agentId !== undefined ? agentId.toString() : null,
    registrationTx: hash,
    registry: REGISTRY,
    owner: account.address,
    agentURI: AGENT_URI,
    attributionTag: tag,
    chainId: 42220,
    registeredAt: new Date().toISOString(),
  };
  const out = resolve(repoRoot, "docs/evidence.json");
  writeFileSync(out, JSON.stringify(evidence, null, 2));
  console.log(`Wrote ${out}`);
  console.log(
    "Next: add the registrations entry to agent.json (agentId + registry), commit + push, " +
      "then run with --finalize <agentId> so the on-chain URI points at the updated file.",
  );
}

main().catch((err) => {
  console.error(`register-8004 failed: ${(err as Error).message}`);
  process.exit(1);
});
