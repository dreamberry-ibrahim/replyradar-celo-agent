import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, http, type Address, type PublicClient, type Transport } from "viem";
import { celo } from "viem/chains";

/** Read-only balance check for the agent EOA (and the Vault wallet if set). */

const USDT = "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e" as Address; // USD₮ on Celo
const USDC = "0xcebA9300f2b948710d2653dD7B07f33A8B32118C" as Address; // USDC on Celo

const ERC20_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");

function agentAddress(): Address {
  const keysPath = resolve(repoRoot, "../.keys.env");
  if (existsSync(keysPath)) {
    const m = readFileSync(keysPath, "utf8").match(/^CELO_AGENT_ADDRESS=(0x[0-9a-fA-F]{40})$/m);
    if (m) return m[1] as Address;
  }
  throw new Error("CELO_AGENT_ADDRESS not found in ../.keys.env");
}

async function report(pub: PublicClient<Transport, typeof celo>, label: string, address: Address) {
  const [celoBal, usdt, usdc] = await Promise.all([
    pub.getBalance({ address }),
    pub.readContract({ address: USDT, abi: ERC20_ABI, functionName: "balanceOf", args: [address] }),
    pub.readContract({ address: USDC, abi: ERC20_ABI, functionName: "balanceOf", args: [address] }),
  ]);
  console.log(
    `${label} ${address}\n  CELO: ${Number(celoBal) / 1e18} · USD₮: ${Number(usdt) / 1e6} · USDC: ${Number(usdc) / 1e6}`,
  );
}

async function main(): Promise<void> {
  const pub = createPublicClient({
    chain: celo,
    transport: http(process.env.CELO_RPC_URL ?? "https://rpc.ankr.com/celo"),
  });
  await report(pub, "Agent EOA (registrar / payout):", agentAddress());
  const vaultWallet = process.env.VAULT_WALLET_ADDRESS;
  if (vaultWallet) await report(pub, "Agent Vault wallet:", vaultWallet as Address);
  else console.log("VAULT_WALLET_ADDRESS not set — set it from the Agent Vault Wallet page to check its funding (gate G3).");
}

main().catch((err) => {
  console.error(`check-wallet failed: ${(err as Error).message}`);
  process.exit(1);
});
