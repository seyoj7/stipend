"use client";

import { useState } from "react";
import { waitForStipendTransaction } from "@/app/lib/transactions";
import { transactionError } from "@/app/lib/transactionError";
import { useConfig } from "wagmi";

export type TransactionState = {
  status: "idle" | "pending" | "success" | "error";
  message?: string;
  hash?: `0x${string}`;
  details?: string;
};

export function useTransaction() {
  const config = useConfig();
  const [state, setState] = useState<TransactionState>({ status: "idle" });

  async function execute(
    action: () => Promise<`0x${string}`>,
    successMessage: string,
  ) {
    setState({
      status: "pending",
      message: "Confirm the transaction in your wallet…",
    });
    let hash: `0x${string}` | undefined;
    const walletHint = setTimeout(() => {
      setState((current) =>
        current.status === "pending" && !current.hash
          ? {
              ...current,
              message:
                "Still waiting for your wallet. Open the extension or wallet app directly, unlock it, and check for a pending confirmation.",
            }
          : current,
      );
    }, 15_000);
    try {
      hash = await action();
      clearTimeout(walletHint);
      setState({
        status: "pending",
        message: "Transaction submitted. Waiting for confirmation…",
        hash,
      });
      hash = await waitForStipendTransaction(
        config,
        hash,
        (replacementHash) => {
          hash = replacementHash;
          setState({
            status: "pending",
            message: "Waiting for transaction confirmation…",
            hash,
          });
        },
      );
      setState({ status: "success", message: successMessage, hash });
      return hash;
    } catch (error) {
      setState({ status: "error", ...transactionError(error), hash });
      throw error;
    } finally {
      clearTimeout(walletHint);
    }
  }

  return { ...state, execute, reset: () => setState({ status: "idle" }) };
}
