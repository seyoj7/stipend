import "server-only";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { getAddress, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const stipendContractAddress = process.env.STIPEND_CONTRACT_ADDRESS;
if (!stipendContractAddress) {
  throw new Error(
    "STIPEND_CONTRACT_ADDRESS must be set to the deployed Stipend contract address.",
  );
}

export const STIPEND_ADDRESS = getAddress(stipendContractAddress);

export function getAgentAccount() {
  const privateKey = process.env.AGENT_PRIVATE_KEY;
  if (!privateKey || !/^0x[0-9a-fA-F]{64}$/.test(privateKey)) {
    throw new Error(
      "AGENT_PRIVATE_KEY must be a 32-byte 0x-prefixed private key set in the server environment.",
    );
  }

  return privateKeyToAccount(privateKey as Hex);
}

export function isAuthorizedAgentRun(authorization: string | null): boolean {
  const token = process.env.AGENT_RUN_TOKEN;
  if (!token || !authorization?.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(authorization.slice("Bearer ".length));
  const expected = Buffer.from(token);
  return (
    supplied.length === expected.length && timingSafeEqual(supplied, expected)
  );
}

// Longer than the route's hard 300-second lifetime, including cleanup.
const LEASE_SECONDS = 360;
const local = new Map<string, { value: string; expires: number }>();

export async function command(args: (string | number)[]) {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    if (process.env.NODE_ENV === "production" || process.env.VERCEL) {
      throw new Error(
        "Shared run coordination requires UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN.",
      );
    }
    const key = String(args[1]);
    for (const [entryKey, entry] of local) {
      if (entry.expires <= Date.now()) local.delete(entryKey);
    }
    if (args[0] === "SET") {
      if (args.includes("NX") && local.has(key)) return null;
      const expiryIndex = args.indexOf("EX");
      local.set(key, {
        value: String(args[2]),
        expires:
          expiryIndex < 0
            ? Infinity
            : Date.now() + Number(args[expiryIndex + 1]) * 1000,
      });
      return "OK";
    }
    if (args[0] === "GET") return local.get(key)?.value ?? null;
    // Compare-and-delete, matching the Redis Lua operation below.
    if (local.get(String(args[3]))?.value === args[4])
      local.delete(String(args[3]));
    return 1;
  }
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(5_000),
    cache: "no-store",
  });
  if (!response.ok) throw new Error("Run coordination unavailable");
  const data = await response.json();
  if (data.error) throw new Error("Run coordination failed");
  return data.result;
}

export async function acquireRunLease(
  scope: string,
  authorization?: { payer: string; message: string },
) {
  const key = `stipend:run:${scope.toLowerCase()}`;
  const owner = randomUUID();
  const acquired = await command([
    "SET",
    key,
    owner,
    "EX",
    LEASE_SECONDS,
    "NX",
  ]);
  if (acquired !== "OK") return { status: "busy" as const };
  const release = () =>
    command([
      "EVAL",
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
      1,
      key,
      owner,
    ]);
  try {
    if (authorization) {
      const digest = createHash("sha256")
        .update(
          JSON.stringify([
            authorization.payer.toLowerCase(),
            authorization.message,
          ]),
        )
        .digest("hex");
      // Covers the entire validity interval, including future-dated signatures.
      const recorded = await command([
        "SET",
        `stipend:authorization:${scope.toLowerCase()}:${digest}`,
        owner,
        "EX",
        180,
        "NX",
      ]);
      if (recorded !== "OK") {
        await release();
        return { status: "replayed" as const };
      }
    }
    return { status: "acquired" as const, release };
  } catch (error) {
    await release();
    throw error;
  }
}
