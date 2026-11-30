import { BaseError } from "viem";

export function transactionError(error: unknown) {
  const message = error instanceof BaseError
    ? error.shortMessage
    : error instanceof Error ? error.message.split("\n")[0] : "Transaction failed.";
  const cause = error instanceof BaseError
    ? error.walk((item) => Boolean(item && typeof item === "object" && "code" in item && item.code === -32002))
    : error;
  const unavailable = Boolean(
    cause && typeof cause === "object" && "code" in cause && cause.code === -32002,
  );

  return {
    message: unavailable
      ? "The wallet or its RPC is unavailable. Open your wallet and approve or reject any pending request. If none is shown, unlock it, check Aevum Testnet (44005), then disconnect and reconnect this site."
      : message,
    // Keep the provider's explanation: the generic RPC label alone hides the cause.
    details: error instanceof BaseError ? error.details || undefined : undefined,
  };
}
