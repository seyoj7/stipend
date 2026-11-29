import "server-only";
import { command, STIPEND_ADDRESS } from "./config";
import type { AgentDecision } from "@/app/lib/agent-types";

export type AgentRunSummary = {
  at: string;
  result: "completed" | "failed";
  paid: number;
  blocked: number;
  errors: number;
  skipped?: number;
  flagged?: number;
  decisions?: AgentDecision[];
};

const key = `stipend:last-run:44005:${STIPEND_ADDRESS.toLowerCase()}`;

export async function getLastAgentRun(): Promise<AgentRunSummary | null> {
  const value = await command(["GET", key]);
  return value === null ? null : JSON.parse(value);
}

export async function setLastAgentRun(summary: AgentRunSummary) {
  try {
    await command(["SET", key, JSON.stringify(summary)]);
  } catch (error) {
    // A monitoring failure must not turn confirmed payments into a failed request.
    console.error("[stipend-agent] Could not persist run status", error);
  }
}
