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

const PAGE_SIZE = 50n;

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
): Promise<InvoiceRecord[]> {
  const invoices: InvoiceRecord[] = [];
  let offset = 0n;
  const blockNumber = await publicClient.getBlockNumber();

  while (true) {
    const [ids, total] = await publicClient.readContract({
      address: STIPEND_ADDRESS,
      abi: stipendAbi,
      functionName,
      args: [agent, offset, PAGE_SIZE],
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

    invoices.push(
      ...page.filter(
        (invoice) =>
          !invoice.paid &&
          !invoice.closed &&
          (functionName !== "getOpenInvoices" || !invoice.blocked),
      ),
    );
    offset += PAGE_SIZE;
    if (offset >= total) break;
  }

  return invoices;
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

export async function getOpenInvoices(
  forAgent?: Address,
): Promise<OpenInvoice[]> {
  const agent = forAgent ?? getAgentAccount().address;
  const invoices = await readInvoiceList(agent, "getOpenInvoices");
  // The UI lists blocked history separately. Agent runs use getRunInvoiceBatch
  // to revisit these entries when the contract permits payment again.
  return invoices.filter((invoice) => !invoice.blocked);
}

export async function getAgentBlockedInvoices() {
  const agent = getAgentAccount().address;
  const invoices = await readInvoiceList(agent, "getBlockedInvoices");
  return invoices
    .filter((invoice) => !invoice.closed && !invoice.paid)
    .map(toApiInvoice);
}

export async function getAgentOpenInvoices() {
  const invoices = await getOpenInvoices();
  return invoices.map(toApiInvoice);
}
