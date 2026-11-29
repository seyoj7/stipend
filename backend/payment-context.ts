import "server-only";
import { parseAbiItem, type Address } from "viem";
import { STIPEND_ADDRESS } from "./config";
import { publicClient, stipendAbi } from "./chain";
import type { OpenInvoice } from "./invoices";

const paidEvent = parseAbiItem(
  "event InvoicePaid(uint256 indexed invoiceId,address indexed agent,address indexed merchant,uint256 amount)",
);

export async function getPaymentContext(
  agent: Address,
  invoices: OpenInvoice[],
) {
  const block = await publicClient.getBlock();
  if (block.number === null)
    throw new Error("Confirmed chain state is unavailable.");
  const blockNumber = block.number;
  const fromBlock = blockNumber > 999n ? blockNumber - 999n : 0n;
  const [policy, vaultBalance, spentToday, payments, merchants] =
    await Promise.all([
      publicClient.readContract({
        address: STIPEND_ADDRESS,
        abi: stipendAbi,
        functionName: "policies",
        args: [agent],
        blockNumber,
      }),
      publicClient.readContract({
        address: STIPEND_ADDRESS,
        abi: stipendAbi,
        functionName: "vaultBalance",
        blockNumber,
      }),
      publicClient.readContract({
        address: STIPEND_ADDRESS,
        abi: stipendAbi,
        functionName: "dailySpent",
        args: [agent, block.timestamp / 86_400n],
        blockNumber,
      }),
      publicClient.getLogs({
        address: STIPEND_ADDRESS,
        event: paidEvent,
        args: { agent },
        fromBlock,
        toBlock: blockNumber,
        strict: true,
      }),
      Promise.all(
        invoices.map((invoice) =>
          publicClient.readContract({
            address: STIPEND_ADDRESS,
            abi: stipendAbi,
            functionName: "allowedMerchant",
            args: [agent, invoice.merchant],
            blockNumber,
          }),
        ),
      ),
    ]);
  const remaining = (limit: bigint, spent: bigint) =>
    (spent < limit ? limit - spent : 0n).toString();
  return {
    chainId: 44005,
    contract: STIPEND_ADDRESS,
    agent,
    blockNumber: blockNumber.toString(),
    timestamp: block.timestamp.toString(),
    currency: "tUSD8",
    decimals: 6,
    vaultBalanceAtomic: vaultBalance.toString(),
    policy: {
      totalBudgetAtomic: policy[0].toString(),
      perPaymentCapAtomic: policy[1].toString(),
      dailyLimitAtomic: policy[2].toString(),
      expiry: policy[3].toString(),
      spentSinceResetAtomic: policy[4].toString(),
      revoked: policy[5],
      remainingBudgetAtomic: remaining(policy[0], policy[4]),
      spentTodayAtomic: spentToday.toString(),
      remainingDailyAtomic: remaining(policy[2], spentToday),
    },
    history: {
      fromBlock: fromBlock.toString(),
      toBlock: blockNumber.toString(),
      // Explicitly partial: totals above come from contract accounting.
      sampled: payments.length > 20,
      recentPayments: payments
        .slice(-20)
        .reverse()
        .map((payment) => ({
          invoiceId: payment.args.invoiceId.toString(),
          merchant: payment.args.merchant,
          amountAtomic: payment.args.amount.toString(),
          blockNumber: payment.blockNumber.toString(),
        })),
    },
    invoices: invoices.map((invoice, index) => ({
      invoiceId: invoice.id.toString(),
      merchant: invoice.merchant,
      amountAtomic: invoice.amount.toString(),
      merchantAllowed: merchants[index],
    })),
  };
}

export type PaymentContext = Awaited<ReturnType<typeof getPaymentContext>>;
