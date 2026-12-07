import "server-only";
import { decodeEventLog, encodeEventTopics, parseAbi, type Hex } from "viem";
import { getAgentAccount, STIPEND_ADDRESS } from "./config";
import { publicClient } from "./chain";

export type Receipt = {
  invoiceId: string;
  merchant: `0x${string}`;
  amount: string;
  hash: `0x${string}`;
  blockNumber: string;
  logIndex: number;
  timestamp: number;
  status: "Paid" | "Closed";
};

export type ReceiptHistory = {
  receipts: Receipt[];
  updatedAt: number;
};

const events = parseAbi([
  "event InvoiceCreated(uint256 indexed invoiceId,address indexed merchant,address indexed agent,uint256 amount)",
  "event InvoicePaid(uint256 indexed invoiceId,address indexed agent,address indexed merchant,uint256 amount)",
  "event InvoiceClosed(uint256 indexed invoiceId,address indexed caller)",
]);
const deploymentBlock = 4_373_787n;
const cacheMs = 15_000;
const resultLimit = 1_000;
type ExplorerLog = {
  address: string;
  data: Hex;
  topics: (Hex | null)[];
  blockNumber: Hex;
  logIndex: Hex;
  timeStamp: Hex;
  transactionHash: Hex;
};
let cached: { key: string; data: ReceiptHistory } | undefined;
let pending: { key: string; promise: Promise<ReceiptHistory> } | undefined;

async function readLogs(
  topics: ReturnType<typeof encodeEventTopics>,
  from: bigint,
  to: bigint,
): Promise<ExplorerLog[]> {
  const params = new URLSearchParams({
    module: "logs",
    action: "getLogs",
    address: STIPEND_ADDRESS,
    fromBlock: from.toString(),
    toBlock: to.toString(),
  });
  topics.forEach((topic, index) => {
    if (Array.isArray(topic))
      throw new Error("Multiple topic values are not supported.");
    if (topic) {
      params.set(`topic${index}`, topic);
      if (index > 0) params.set(`topic0_${index}_opr`, "and");
    }
  });
  const response = await fetch(
    `https://explorer-test.qday.info/api?${params}`,
    {
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    },
  );
  if (!response.ok)
    throw new Error("The receipt index is temporarily unavailable.");
  const data = (await response.json()) as {
    status: string;
    message: string;
    result: ExplorerLog[] | string;
  };
  // An empty result is valid; API errors must never look like an empty history.
  if (
    data.status === "0" &&
    data.message === "No logs found" &&
    Array.isArray(data.result)
  )
    return [];
  if (data.status !== "1" || !Array.isArray(data.result)) {
    throw new Error(
      "The receipt index could not return history. Please try again.",
    );
  }
  if (data.result.length < resultLimit) return data.result;
  // The explorer caps a response at 1,000 logs. Split saturated ranges so
  // growing history cannot be silently truncated (including shared blocks).
  if (from === to)
    throw new Error("Too many receipts in one block to load safely.");
  const middle = (from + to) / 2n;
  // Sequential subdivision bounds load on the explorer for large histories.
  return [
    ...(await readLogs(topics, from, middle)),
    ...(await readLogs(topics, middle + 1n, to)),
  ];
}

async function loadHistory(agent: `0x${string}`): Promise<ReceiptHistory> {
  const latest = await publicClient.getBlockNumber({ cacheTime: 0 });
  if (latest < deploymentBlock) return { receipts: [], updatedAt: Date.now() };
  const [created, paid, closed] = await Promise.all([
    readLogs(
      encodeEventTopics({
        abi: events,
        eventName: "InvoiceCreated",
        args: { agent },
      }),
      deploymentBlock,
      latest,
    ),
    readLogs(
      encodeEventTopics({
        abi: events,
        eventName: "InvoicePaid",
        args: { agent },
      }),
      deploymentBlock,
      latest,
    ),
    readLogs(
      encodeEventTopics({ abi: events, eventName: "InvoiceClosed" }),
      deploymentBlock,
      latest,
    ),
  ]);
  const invoices = new Map<
    string,
    { merchant: `0x${string}`; amount: bigint }
  >();
  for (const log of created) {
    if (log.address.toLowerCase() !== STIPEND_ADDRESS.toLowerCase()) continue;
    const event = decodeEventLog({
      abi: events,
      data: log.data,
      topics: log.topics.filter((topic): topic is Hex => topic !== null) as [
        Hex,
        ...Hex[],
      ],
    });
    if (
      event.eventName === "InvoiceCreated" &&
      event.args.agent.toLowerCase() === agent.toLowerCase()
    ) {
      invoices.set(event.args.invoiceId.toString(), event.args);
    }
  }
  const rows = new Map<string, Receipt>();
  for (const log of [...paid, ...closed]) {
    if (log.address.toLowerCase() !== STIPEND_ADDRESS.toLowerCase()) continue;
    const event = decodeEventLog({
      abi: events,
      data: log.data,
      topics: log.topics.filter((topic): topic is Hex => topic !== null) as [
        Hex,
        ...Hex[],
      ],
    });
    if (event.eventName === "InvoiceCreated") continue;
    const invoiceId = event.args.invoiceId.toString();
    const invoice =
      event.eventName === "InvoicePaid"
        ? event.args.agent.toLowerCase() === agent.toLowerCase()
          ? event.args
          : undefined
        : invoices.get(invoiceId);
    if (!invoice) continue;
    const logIndex = Number(BigInt(log.logIndex));
    rows.set(`${log.transactionHash}:${logIndex}`, {
      invoiceId,
      merchant: invoice.merchant,
      amount: invoice.amount.toString(),
      hash: log.transactionHash,
      blockNumber: BigInt(log.blockNumber).toString(),
      logIndex,
      timestamp: Number(BigInt(log.timeStamp)),
      status: event.eventName === "InvoicePaid" ? "Paid" : "Closed",
    });
  }
  const receipts = [...rows.values()].sort((a, b) => {
    const left = BigInt(a.blockNumber),
      right = BigInt(b.blockNumber);
    return left === right ? b.logIndex - a.logIndex : left > right ? -1 : 1;
  });
  return { receipts, updatedAt: Date.now() };
}

export async function getAgentReceipts(): Promise<ReceiptHistory> {
  const agent = getAgentAccount().address;
  const key = `${STIPEND_ADDRESS.toLowerCase()}:${agent.toLowerCase()}`;
  if (cached?.key === key && Date.now() - cached.data.updatedAt < cacheMs)
    return cached.data;
  if (pending?.key === key) return pending.promise;
  const promise = loadHistory(agent);
  pending = { key, promise };
  try {
    const data = await promise;
    cached = { key, data };
    return data;
  } finally {
    if (pending?.promise === promise) pending = undefined;
  }
}
