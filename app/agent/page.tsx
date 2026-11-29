"use client";

import "./page.css";
import { useCallback, useEffect, useState } from "react";
import { useAccount, useReadContract, useSignMessage } from "wagmi";
import type { Address } from "viem";
import type { AgentDecision } from "@/app/lib/agent-types";
import { PageHeader } from "@/app/components/PageHeader";
import { StatusPill } from "@/app/components/StatusPill";
import { useAgentAddress } from "@/app/hooks/useAgentAddress";
import { aevum, stipendAbi, stipendAddress } from "@/app/lib/stipend";

type Decision = AgentDecision;
type RunSummary = {
  at: string;
  result: "completed" | "failed";
  paid: number;
  blocked: number;
  errors: number;
  skipped?: number;
  flagged?: number;
  decisions?: Decision[];
};
type AgentHealth = {
  agentAddress: Address | null;
  contractAddress: Address;
  keyConfigured: boolean;
  llmConfigured: boolean;
  vaultPaused: boolean | null;
  agentRevoked: boolean | null;
  openInvoices: number | null;
  lastRun: RunSummary | null;
  message?: string;
};
const STALE_AFTER_MS = 2 * 60 * 60 * 1000;
const rejectionReasonLabels = [
  "None",
  "Revoked",
  "Expired",
  "Merchant not allowed",
  "Payment cap exceeded",
  "Budget exceeded",
  "Daily limit exceeded",
  "Invoice already paid",
  "Insufficient vault balance",
  "Wrong agent",
  "Invoice not found",
];
function reasonLabel(reason?: string) {
  if (!reason) return undefined;
  if (/^\d+$/.test(reason)) return rejectionReasonLabels[Number(reason)];
  if (reason === "InvoiceNotFound" || reason === "invoice_not_found")
    return rejectionReasonLabels[10];
  return reason.replaceAll("_", " ");
}

function displayExplanation(decision: Decision) {
  if (decision.explanation && /\d/.test(decision.explanation))
    return "Agent reviewed this invoice against the available funds and spending policy.";
  return (
    decision.explanation ??
    reasonLabel(decision.reason) ??
    "Confirmed on-chain payment."
  );
}

export default function AgentPage() {
  const { address, chainId, isConnected } = useAccount();
  const { agent, error: agentError } = useAgentAddress();
  const { signMessageAsync, isPending: signing } = useSignMessage();
  const payer = useReadContract({
    address: stipendAddress,
    abi: stipendAbi,
    functionName: "payer",
  });
  const policy = useReadContract({
    address: stipendAddress,
    abi: stipendAbi,
    functionName: "policies",
    args: [agent ?? "0x0000000000000000000000000000000000000000"],
    query: { enabled: Boolean(agent) },
  });
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [runState, setRunState] = useState<
    "idle" | "pending" | "success" | "error"
  >("idle");
  const [message, setMessage] = useState("");
  const [loadError, setLoadError] = useState("");
  const [health, setHealth] = useState<AgentHealth | null>(null);
  const canRun = Boolean(
    isConnected &&
    address &&
    payer.data &&
    address.toLowerCase() === payer.data.toLowerCase() &&
    chainId === aevum.id &&
    agent &&
    health?.llmConfigured,
  );

  const loadHealth = useCallback(async () => {
    try {
      const response = await fetch("/api?action=health", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok)
        throw new Error(data.message ?? "Could not load scheduler health.");
      setHealth(data as AgentHealth);
      setDecisions(data.lastRun?.decisions ?? []);
      setLoadError("");
    } catch (error) {
      setLoadError(
        error instanceof Error
          ? error.message
          : "Could not load scheduler health.",
      );
    }
  }, []);
  useEffect(() => {
    void loadHealth();
    const timer = window.setInterval(() => void loadHealth(), 60_000);
    return () => window.clearInterval(timer);
  }, [loadHealth]);

  async function runNow() {
    if (!canRun) return;
    setRunState("pending");
    setMessage("Approve the run request with your payer wallet…");
    setDecisions([]);
    try {
      const timestamp = Math.floor(Date.now() / 1000);
      const signedMessage = [
        "Stipend agent run",
        `Contract: ${stipendAddress}`,
        "Chain ID: 44005",
        `Timestamp: ${timestamp}`,
      ].join("\n");
      const signature = await signMessageAsync({ message: signedMessage });
      setMessage("Signature verified. The agent is checking open invoices…");
      const response = await fetch("/api?action=run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timestamp, signature }),
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(result.error ?? "The agent run failed.");
      setDecisions(result.decisions as Decision[]);
      const paidCount = (result.decisions as Decision[]).filter(
        (item) => item.decision === "paid",
      ).length;
      const blockedRunCount = (result.decisions as Decision[]).filter(
        (item) => item.decision === "blocked" || item.decision === "rejected",
      ).length;
      const errorRunCount = (result.decisions as Decision[]).filter(
        (item) => item.decision === "error",
      ).length;
      setRunState(errorRunCount ? "error" : "success");
      setHealth((current) =>
        current
          ? {
              ...current,
              lastRun: {
                at: new Date().toISOString(),
                result: errorRunCount ? "failed" : "completed",
                paid: paidCount,
                blocked: blockedRunCount,
                errors: errorRunCount,
              },
            }
          : current,
      );
      const skipped = (result.decisions as Decision[]).filter(
        (item) => item.decision === "skipped",
      ).length;
      const flagged = (result.decisions as Decision[]).filter(
        (item) => item.decision === "flagged",
      ).length;
      setMessage(
        errorRunCount
          ? `Review finished with ${errorRunCount} error(s); ${paidCount} invoice(s) paid. See the decisions below.`
          : `Review complete: ${paidCount} paid, ${skipped} skipped, ${flagged} flagged.${result.deferred ? " More invoices remain for the next run." : ""}`,
      );
      await loadHealth();
    } catch (error) {
      setRunState("error");
      setMessage(
        error instanceof Error
          ? error.message.split("\n")[0]
          : "Agent run failed.",
      );
    }
  }

  const active = Boolean(
    policy.data &&
    !policy.data[5] &&
    BigInt(Math.floor(Date.now() / 1000)) <= policy.data[3],
  );
  const paidCount = decisions.filter((item) => item.decision === "paid").length;
  const blockedCount = decisions.filter(
    (item) => item.decision === "blocked" || item.decision === "rejected",
  ).length;
  const lastRun = health?.lastRun;
  const isStale = Boolean(
    lastRun && Date.now() - new Date(lastRun.at).getTime() > STALE_AFTER_MS,
  );

  return (
    <div className="agent-page">
      <PageHeader
        eyebrow="AGENT CONTROL"
        title="Let it work. Keep the controls."
        subtitle="The agent submits invoice payments and the contract enforces every spending rule."
        action={
          <StatusPill tone={active ? "good" : "warning"}>
            {active ? "Permission active" : "Needs policy"}
          </StatusPill>
        }
      />
      {(agentError || loadError) && (
        <div className="danger-box agent-alert">{agentError ?? loadError}</div>
      )}
      {health && !health.llmConfigured && (
        <div className="warning-box agent-alert">
          Agent is not configured. Configure the agent on the server to enable
          payment reviews. Payments are disabled.
        </div>
      )}
      <section className="card agent-command-card">
        <div className="agent-command-main">
          <div className="agent-glyph">✳</div>
          <div className="agent-command-copy">
            <div className="agent-status-line">
              <span className="eyebrow">STIPEND AGENT</span>
              {active && (
                <span className="live-dot">
                  <i /> READY
                </span>
              )}
            </div>
            <h2>Agent</h2>
            <p>
              The agent reviews amounts, allowance, and spending history before
              paying merchants from the vault.
            </p>
          </div>
        </div>
        <div className="agent-command-side">
          <span className="agent-wallet-label">AGENT WALLET</span>
          <code title={agent ?? undefined}>{agent ?? "Loading agent…"}</code>
          <button
            className="button button-primary run-button"
            disabled={!canRun || signing || runState === "pending"}
            onClick={runNow}
          >
            {signing || runState === "pending" ? (
              <>
                <span className="spinner" /> Running…
              </>
            ) : (
              <>
                Run agent now <span>→</span>
              </>
            )}
          </button>
        </div>
        {!isConnected && (
          <div className="agent-command-notice">
            Connect the payer wallet to authorize a run.
          </div>
        )}
        {isConnected && chainId !== aevum.id && (
          <div className="agent-command-notice">
            Switch to Aevum Testnet to run the agent.
          </div>
        )}
        {isConnected &&
          chainId === aevum.id &&
          address &&
          payer.data &&
          address.toLowerCase() !== payer.data.toLowerCase() && (
            <div className="agent-command-notice">
              Only the payer wallet can authorize an agent run.
            </div>
          )}
        {runState !== "idle" && (
          <div
            className={`agent-run-status ${runState}`}
            role={runState === "error" ? "alert" : "status"}
          >
            <span>
              {runState === "pending"
                ? "◌"
                : runState === "success"
                  ? "✓"
                  : "!"}
            </span>
            {message}
          </div>
        )}
      </section>
      <section className="agent-stats-row">
        <article className="card agent-stat">
          <span className="agent-stat-icon waiting">◷</span>
          <div>
            <small>UNPAID INVOICES</small>
            <b>{health?.openInvoices ?? "—"}</b>
            <span>Open and blocked invoices</span>
          </div>
        </article>
        <article className="card agent-stat">
          <span className="agent-stat-icon paid">✓</span>
          <div>
            <small>PAID THIS RUN</small>
            <b>{paidCount}</b>
            <span>Settled on Aevum</span>
          </div>
        </article>
        <article className="card agent-stat">
          <span className="agent-stat-icon blocked">⊘</span>
          <div>
            <small>BLOCKED THIS RUN</small>
            <b>{blockedCount}</b>
            <span>Outside policy limits</span>
          </div>
        </article>
      </section>
      <div className="agent-review-summary">
        <span>
          {decisions.filter((item) => item.decision === "skipped").length}{" "}
          skipped
        </span>
        <span>
          {decisions.filter((item) => item.decision === "flagged").length}{" "}
          flagged for review
        </span>
        <span>Skipped and flagged invoices remain unpaid.</span>
      </div>
      <section className="card agent-health-card" aria-live="polite">
        <div className="agent-health-copy">
          <span className="agent-wallet-label">SCHEDULER STATUS</span>
          <b>
            {lastRun
              ? `Last run ${new Date(lastRun.at).toLocaleString()}`
              : "No run recorded yet"}
          </b>
          {lastRun && (
            <span>
              {lastRun.result === "completed"
                ? `Completed · ${lastRun.paid} paid · ${lastRun.blocked} blocked${lastRun.errors ? ` · ${lastRun.errors} errors` : ""}`
                : "Failed · check server logs"}
            </span>
          )}
          {!lastRun && health?.message && <span>{health.message}</span>}
        </div>
        {isStale && (
          <div className="agent-health-warning" role="alert">
            The agent has not run recently. Check your scheduler.
          </div>
        )}
        {!lastRun && health && !health.message && (
          <div className="agent-health-warning" role="status">
            No run is recorded yet. Check that your scheduler is running.
          </div>
        )}
      </section>
      <section className="card agent-log-card">
        <div className="agent-log-heading">
          <div>
            <h2>Decision log</h2>
            <p>
              Agent recommends pay, skip, or flag. Confirmed contract outcomes
              are shown separately.
            </p>
          </div>
          <StatusPill tone="neutral">{decisions.length} decisions</StatusPill>
        </div>
        {decisions.length ? (
          <div className="decision-list">
            {decisions.map((decision, index) => (
              <div
                className="decision-row"
                key={`${decision.invoiceId}-${index}`}
              >
                <span className={`decision-mark ${decision.decision}`}>
                  {decision.decision === "paid"
                    ? "✓"
                    : decision.decision === "blocked" ||
                        decision.decision === "rejected"
                      ? "⊘"
                      : "!"}
                </span>
                <div className="decision-details">
                  <b>
                    {
                      {
                        paid: "Paid",
                        blocked: "Blocked by contract",
                        rejected: "Rejected",
                        skipped: "Skipped",
                        flagged: "Flagged for review",
                        error: "Payment error",
                      }[decision.decision]
                    }{" "}
                    · invoice #{decision.invoiceId}
                  </b>
                  {decision.llmDecision && (
                    <span className="decision-recommendation">
                      Agent: {decision.llmDecision}
                    </span>
                  )}
                  <small>
                    {displayExplanation(decision)}
                  </small>
                  {decision.reason && decision.explanation && (
                    <small>Outcome: {reasonLabel(decision.reason)}</small>
                  )}
                </div>
                {decision.transactionHash && (
                  <a
                    href={`https://explorer-test.qday.info/tx/${decision.transactionHash}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    View tx ↗
                  </a>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="agent-empty">
            <span>✳</span>
            <b>No decisions yet</b>
            <p>
              Run the agent to evaluate open invoices against your active
              policy.
            </p>
          </div>
        )}
      </section>
      <div className="agent-sign-note">
        <span>◈</span> Your payer wallet authorizes the run. The agent’s signing
        key stays on the server.
      </div>
    </div>
  );
}
