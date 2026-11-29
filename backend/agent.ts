import "server-only";
import { parseEventLogs, verifyMessage } from "viem";
import {
  acquireRunLease,
  isAuthorizedAgentRun,
  STIPEND_ADDRESS,
} from "./config";
import { getAgentWalletClient, publicClient, stipendAbi } from "./chain";
import { getRunInvoiceBatch } from "./invoices";

type Decision = {
  invoiceId: string;
  merchant?: string;
  amount?: string;
  decision: "blocked" | "paid" | "rejected" | "error";
  reason?: string;
  transactionHash?: string;
};

function logDecision(decision: Decision) {
  console.info(
    JSON.stringify({
      component: "stipend-agent",
      at: new Date().toISOString(),
      ...decision,
    }),
  );
}

const RUN_SIGNATURE_WINDOW_SECONDS = 60;
const RUN_BUDGET_MS = 90_000;
const SCAN_BUDGET_MS = 20_000;
const MAX_INVOICES_PER_RUN = 10;

export async function runAgent(
  authorization: string | null,
  signedRequest?: { timestamp: number; signature: `0x${string}` },
) {
  const deadline = Date.now() + RUN_BUDGET_MS;
  const nowSeconds = Math.floor(Date.now() / 1000);

  let signedSignatureToRecord: string | undefined;
  let authorized = isAuthorizedAgentRun(authorization);
  if (
    !authorized &&
    signedRequest &&
    Number.isInteger(signedRequest.timestamp) &&
    /^0x[0-9a-fA-F]+$/.test(signedRequest.signature)
  ) {
    const timestamp = signedRequest.timestamp;
    if (Math.abs(nowSeconds - timestamp) <= RUN_SIGNATURE_WINDOW_SECONDS) {
      const payer = await publicClient.readContract({
        address: STIPEND_ADDRESS,
        abi: stipendAbi,
        functionName: "payer",
      });
      const message = [
        "Stipend agent run",
        `Contract: ${STIPEND_ADDRESS}`,
        "Chain ID: 44005",
        `Timestamp: ${timestamp}`,
      ].join("\n");
      try {
        authorized = await verifyMessage({
          address: payer,
          message,
          signature: signedRequest.signature,
        });
        if (authorized)
          signedSignatureToRecord = signedRequest.signature.toLowerCase();
      } catch {
        authorized = false;
      }
    }
  }

  if (!authorized) {
    return { status: 401, body: { error: "Unauthorized" } };
  }

  const { account, client: walletClient } = getAgentWalletClient();
  // Scope the lease to the signing wallet, including across different vaults.
  const lease = await acquireRunLease(
    `44005:${account.address}`,
    signedSignatureToRecord,
  );
  if (lease.status === "replayed") {
    return { status: 401, body: { error: "Run request already used" } };
  }
  if (lease.status === "busy") {
    return { status: 409, body: { error: "A run is already in progress" } };
  }
  let uncertainSubmission = false;
  try {
    const [latestNonce, pendingNonce, paused] = await Promise.all([
      publicClient.getTransactionCount({
        address: account.address,
        blockTag: "latest",
      }),
      publicClient.getTransactionCount({
        address: account.address,
        blockTag: "pending",
      }),
      publicClient.readContract({
        address: STIPEND_ADDRESS,
        abi: stipendAbi,
        functionName: "paused",
      }),
    ]);
    if (pendingNonce > latestNonce) {
      return {
        status: 503,
        body: {
          error:
            "Agent has a pending transaction; wait for confirmation before retrying.",
        },
      };
    }
    if (paused)
      return {
        status: 503,
        body: { error: "Vault is paused; no payments submitted." },
      };
    const batch = await getRunInvoiceBatch(account.address, {
      limit: MAX_INVOICES_PER_RUN,
      deadline: Math.min(deadline - 20_000, Date.now() + SCAN_BUDGET_MS),
    });
    const { invoices } = batch;
    const decisions: Decision[] = [];

    for (const invoice of invoices) {
      if (
        decisions.length >= MAX_INVOICES_PER_RUN ||
        Date.now() >= deadline - 20_000
      )
        break;
      let hash: `0x${string}` | undefined;
      try {
        // Retain the lease if submission or confirmation has an uncertain outcome.
        uncertainSubmission = true;
        hash = await walletClient.writeContract({
          address: STIPEND_ADDRESS,
          abi: stipendAbi,
          functionName: "payInvoice",
          args: [invoice.id],
        });
        const receipt = await publicClient.waitForTransactionReceipt({
          hash,
          timeout: Math.max(1, deadline - Date.now() - 10_000),
        });
        uncertainSubmission = false;
        if (receipt.status !== "success")
          throw new Error("transaction_reverted");
        const events = parseEventLogs({
          abi: stipendAbi,
          logs: receipt.logs.filter(
            (log) =>
              log.address.toLowerCase() === STIPEND_ADDRESS.toLowerCase(),
          ),
          strict: false,
        });
        const paid = events.some(
          (event) =>
            event.eventName === "InvoicePaid" &&
            event.args.invoiceId === invoice.id,
        );
        const rejected = events.find(
          (event) =>
            event.eventName === "PaymentRejected" &&
            event.args.invoiceId === invoice.id,
        );
        const result: Decision = {
          invoiceId: invoice.id.toString(),
          merchant: invoice.merchant,
          amount: invoice.amount.toString(),
          decision: paid ? "paid" : rejected ? "blocked" : "error",
          reason: paid
            ? undefined
            : rejected && "reason" in rejected.args
              ? String(rejected.args.reason)
              : "missing_payment_outcome",
          transactionHash: hash,
        };
        logDecision(result);
        decisions.push(result);
      } catch (error) {
        const result: Decision = {
          invoiceId: invoice.id.toString(),
          merchant: invoice.merchant,
          amount: invoice.amount.toString(),
          decision: "error",
          reason: error instanceof Error ? error.message : "unknown_error",
          transactionHash: hash,
        };
        logDecision(result);
        decisions.push(result);
        // Never submit another nonce while a prior submission may still be pending.
        break;
      }
    }

    return {
      status: 200,
      body: {
        agent: account.address,
        processed: decisions.length,
        decisions,
        deferred: batch.deferred || decisions.length < invoices.length,
      },
    };
  } catch (error) {
    console.error("[stipend-agent] Run failed", error);
    return {
      status: 500,
      body: { error: "Agent run failed. Check the server logs." },
    };
  } finally {
    if (!uncertainSubmission) {
      try {
        await lease.release();
      } catch (error) {
        console.error("[stipend-agent] Lease release failed", error);
      }
    }
  }
}
