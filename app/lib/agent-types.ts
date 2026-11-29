export type LlmDecision = "pay" | "skip" | "flag";

export type AgentDecision = {
  invoiceId: string;
  merchant?: string;
  amount?: string;
  decision: "blocked" | "paid" | "rejected" | "skipped" | "flagged" | "error";
  llmDecision?: LlmDecision;
  explanation?: string;
  reason?: string;
  transactionHash?: string;
};
