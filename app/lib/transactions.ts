import type { Config } from "wagmi";
import { waitForTransactionReceipt } from "wagmi/actions";
import { aevum } from "./stipend";

export async function waitForStipendTransaction(
  config: Config,
  hash: `0x${string}`,
  onHash?: (hash: `0x${string}`) => void,
) {
  let replacementError: string | undefined;
  const receipt = await waitForTransactionReceipt(config, {
    chainId: aevum.id,
    hash,
    onReplaced: ({ reason, transaction }) => {
      onHash?.(transaction.hash);
      if (reason !== "repriced") {
        replacementError = reason === "cancelled"
          ? "The transaction was cancelled in your wallet."
          : "The transaction was replaced with a different action.";
      }
    },
  });
  if (replacementError) throw new Error(replacementError);
  if (receipt.status !== "success") throw new Error("The transaction reverted.");
  return receipt.transactionHash;
}
