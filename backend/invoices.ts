import "server-only";
import { getAddress, type Address } from "viem";
import { command, getAgentAccount, STIPEND_ADDRESS } from "./config";
import { publicClient, stipendAbi } from "./chain";

export type OpenInvoice = {
  id: bigint;
  merchant: Address;
  agent: Address;
  amount: bigint;
};

type InvoiceRecord = OpenInvoice & {
  paid: boolean;
  closed: boolean;
  blocked: boolean;
};
type InvoiceListFunction = "getOpenInvoices" | "getBlockedInvoices";

export type InvoicePageOptions = {
  offset: bigint;
  limit: number;
  blockNumber?: bigint;
};

export function parseInvoicePageOptions(
  params: URLSearchParams,
): InvoicePageOptions {
  const offset = params.get("offset") ?? "0";
  const limit = params.get("limit") ?? "25";
  const block = params.get("blockNumber");
  const validUint = (value: string) =>
    /^\d{1,78}$/.test(value) && BigInt(value) < 2n ** 256n;
  if (
    !validUint(offset) ||
    !/^\d{1,2}$/.test(limit) ||
    Number(limit) < 1 ||
    Number(limit) > 50 ||
    (block !== null && !validUint(block)) ||
    (BigInt(offset) > 0n && block === null)
  ) {
    throw new Error(
      "Use offset >= 0, limit between 1 and 50, and the returned blockNumber for subsequent pages.",
    );
  }
  return {
    offset: BigInt(offset),
    limit: Number(limit),
    blockNumber: block === null ? undefined : BigInt(block),
  };
}

// Called only while holding the agent's shared run lease. Rotate over a bounded
// page so blocked history cannot starve newer invoices. Swap-and-pop removals
// may move an invoice behind the cursor; wrapping revisits those entries.
export async function getRunInvoiceBatch(
  agent: Address,
  options: { limit: number; deadline: number },
) {
  const key = `stipend:scan:44005:${STIPEND_ADDRESS.toLowerCase()}:${agent.toLowerCase()}`;
  let offset = BigInt((await command(["GET", key])) ?? "0");
  const blockNumber = await publicClient.getBlockNumber();
  const readPage = (start: bigint) =>
    publicClient.readContract({
      address: STIPEND_ADDRESS,
      abi: stipendAbi,
      functionName: "getOpenInvoices",
      args: [agent, start, BigInt(options.limit)],
      blockNumber,
    });
  let [ids, total] = await readPage(offset);
  if (offset >= total && offset !== 0n) {
    offset = 0n;
    [ids, total] = await readPage(offset);
  }
  const invoices: OpenInvoice[] = [];
  let scanned = 0;
  for (const id of ids) {
    if (Date.now() >= options.deadline) break;
    const record = await publicClient.readContract({
      address: STIPEND_ADDRESS,
      abi: stipendAbi,
      functionName: "invoices",
      args: [id],
      blockNumber,
    });
    if (!record[3] && !record[4]) {
      // Avoid spending gas on the same rejection every run. eth_call executes
      // the contract's current checks without changing state or sending tokens.
      const eligible =
        !record[5] ||
        (
          await publicClient.simulateContract({
            address: STIPEND_ADDRESS,
            abi: stipendAbi,
            functionName: "payInvoice",
            args: [id],
            account: agent,
            blockNumber,
          })
        ).result;
      if (eligible)
        invoices.push({
          id,
          merchant: getAddress(record[0]),
          agent: getAddress(record[1]),
          amount: record[2],
        });
    }
    scanned++;
  }
  const nextOffset = offset + BigInt(scanned);
  await command([
    "SET",
    key,
    (nextOffset >= total ? 0n : nextOffset).toString(),
  ]);
  return { invoices, deferred: total > BigInt(scanned) };
}

async function readInvoiceList(
  agent: Address,
  functionName: InvoiceListFunction,
  options: InvoicePageOptions,
) {
  const { offset, limit } = options;
  const blockNumber =
    options.blockNumber ?? (await publicClient.getBlockNumber());
  const [ids, total] = await publicClient.readContract({
    address: STIPEND_ADDRESS,
    abi: stipendAbi,
    functionName,
    args: [agent, offset, BigInt(limit)],
    blockNumber,
  });

  const page = await Promise.all(
    ids.map(async (id) => {
      const record = await publicClient.readContract({
        address: STIPEND_ADDRESS,
        abi: stipendAbi,
        functionName: "invoices",
        args: [id],
        blockNumber,
      });
      return {
        id,
        merchant: getAddress(record[0]),
        agent: getAddress(record[1]),
        amount: record[2],
        paid: record[3],
        closed: record[4],
        blocked: record[5],
      };
    }),
  );

  const invoices = page.filter(
    (invoice) =>
      !invoice.paid &&
      !invoice.closed &&
      (functionName !== "getOpenInvoices" || !invoice.blocked),
  );
  const nextOffset = offset + BigInt(ids.length);
  return {
    invoices: invoices.map(toApiInvoice),
    nextOffset: nextOffset < total ? nextOffset.toString() : null,
    blockNumber: blockNumber.toString(),
    totalEntries: total.toString(),
  };
}

function toApiInvoice(
  invoice: Pick<InvoiceRecord, "id" | "merchant" | "agent" | "amount">,
) {
  const whole = invoice.amount / 1_000_000n;
  const fraction = (invoice.amount % 1_000_000n).toString().padStart(6, "0");
  return {
    id: invoice.id.toString(),
    merchant: invoice.merchant,
    agent: invoice.agent,
    amount: invoice.amount.toString(),
    amountUsd: `${whole}.${fraction}`,
  };
}

export async function getAgentBlockedInvoices(options: InvoicePageOptions) {
  const agent = getAgentAccount().address;
  return readInvoiceList(agent, "getBlockedInvoices", options);
}

export async function getAgentOpenInvoices(options: InvoicePageOptions) {
  return readInvoiceList(getAgentAccount().address, "getOpenInvoices", options);
}
