"use client";

import "./page.css";
import { useEffect, useState } from "react";
import { parseUnits } from "viem";
import { useAccount, useReadContract, useWriteContract } from "wagmi";
import { PageHeader } from "@/app/components/PageHeader";
import { StatusPill } from "@/app/components/StatusPill";
import { TransactionFeedback } from "@/app/components/TransactionFeedback";
import { useAgentAddress } from "@/app/hooks/useAgentAddress";
import { useTransaction } from "@/app/hooks/useTransaction";
import { aevum, stipendAbi, stipendAddress } from "@/app/lib/stipend";

import { useInvoiceList, type Invoice } from "@/app/hooks/useInvoiceList";

export default function InvoicesPage() {
  const { address, chainId, isConnected } = useAccount();
  const { agent, error: agentError } = useAgentAddress();
  const tx = useTransaction();
  const { writeContractAsync } = useWriteContract();
  const payer = useReadContract({
    address: stipendAddress,
    abi: stipendAbi,
    functionName: "payer",
  });
  const merchantApproval = useReadContract({
    address: stipendAddress,
    abi: stipendAbi,
    functionName: "allowedMerchant",
    args: [
      agent ?? "0x0000000000000000000000000000000000000000",
      address ?? "0x0000000000000000000000000000000000000000",
    ],
    query: { enabled: Boolean(agent && address) },
  });
  const openList = useInvoiceList("invoices");
  const blockedList = useInvoiceList("blocked-invoices");
  const { invoices, loading, error: loadError } = openList;
  const {
    invoices: blockedInvoices,
    loading: blockedLoading,
    error: blockedError,
  } = blockedList;
  const [amount, setAmount] = useState("");
  const canWrite = isConnected && chainId === aevum.id;
  const unapprovedMerchant =
    "Your wallet is not an approved merchant for this agent. Ask the payer to add it.";

  useEffect(() => {
    if (agent && address) void merchantApproval.refetch();
  }, [address, agent]);

  async function refresh() {
    await Promise.all([openList.refresh(), blockedList.refresh()]);
  }

  async function createInvoice() {
    if (!agent || !amount) return;
    try {
      const value = parseUnits(amount, 6);
      if (value <= 0n) throw new Error("Enter an amount greater than zero.");
      await tx.execute(
        () =>
          writeContractAsync({
            address: stipendAddress,
            abi: stipendAbi,
            functionName: "createInvoice",
            args: [agent, value],
            chainId: aevum.id,
          }),
        "Invoice created on Aevum.",
      );
      setAmount("");
      await refresh();
    } catch {
      /* Transaction feedback explains wallet and contract errors. */
    }
  }

  async function closeInvoice(invoiceId: string) {
    try {
      await tx.execute(
        () =>
          writeContractAsync({
            address: stipendAddress,
            abi: stipendAbi,
            functionName: "closeInvoice",
            args: [BigInt(invoiceId)],
            chainId: aevum.id,
          }),
        "Invoice closed and removed from open invoices.",
      );
      await refresh();
    } catch {
      /* Transaction feedback reports rejected or failed close attempts. */
    }
  }

  function canCloseInvoice(invoice: Invoice) {
    if (!canWrite || !address) return false;
    const connected = address.toLowerCase();
    return (
      connected === invoice.merchant.toLowerCase() ||
      connected === payer.data?.toLowerCase()
    );
  }

  return (
    <div className="invoices-page">
      <PageHeader
        eyebrow="INVOICE DESK"
        title="Every request starts here."
        subtitle="Merchants create invoices for your agent. It only pays when the on-chain rules allow it."
        action={
          <StatusPill tone={loading ? "neutral" : "good"}>
            {loading ? "Syncing chain" : `${invoices.length} shown`}
          </StatusPill>
        }
      />
      {agentError && (
        <div className="danger-box invoice-alert">{agentError}</div>
      )}
      <div className="invoice-layout">
        <section className="card invoice-create-card">
          <div className="invoice-card-top">
            <div className="invoice-illustration">＋</div>
            <div>
              <div className="section-label">Create an invoice</div>
              <p className="muted tiny">
                Invoice the configured agent wallet directly.
              </p>
            </div>
          </div>
          <div className="invoice-agent-target">
            <span>INVOICE RECIPIENT</span>
            <code>{agent ?? "Loading agent address…"}</code>
          </div>
          <label className="field-label invoice-amount-field">
            Invoice amount
            <input
              className="field"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              type="number"
              min="0.000001"
              step="0.01"
              placeholder="0.00"
            />
            <small>tUSD8 · 6 decimals</small>
          </label>
          <div className="invoice-merchant-note">
            <span>↳</span>
            <p>
              The connected wallet becomes the merchant on-chain.
              <br />
              <b>{address ?? "Connect a wallet to create an invoice"}</b>
            </p>
          </div>
          <button
            className="button button-primary invoice-submit"
            disabled={
              !canWrite ||
              !agent ||
              !amount ||
              merchantApproval.data === false ||
              merchantApproval.isLoading ||
              tx.status === "pending"
            }
            onClick={createInvoice}
          >
            {tx.status === "pending" ? "Creating invoice…" : "Create invoice"}
            <span>→</span>
          </button>
          {merchantApproval.data === false && (
            <div className="invoice-help warn">{unapprovedMerchant}</div>
          )}
          {!isConnected && (
            <div className="invoice-help">
              Connect a merchant wallet to create an invoice.
            </div>
          )}
          {isConnected && chainId !== aevum.id && (
            <div className="invoice-help warn">
              Switch to Aevum Testnet before creating invoices.
            </div>
          )}
          <TransactionFeedback
            state={
              tx.message?.toLowerCase().includes("merchant not approved")
                ? { ...tx, message: unapprovedMerchant }
                : tx
            }
          />
        </section>
        <section className="card invoice-side-info">
          <div className="eyebrow">PAYMENT FLOW</div>
          <h2>Built-in guardrails.</h2>
          <p>
            Each invoice is checked by the Stipend contract when the agent
            submits payment.
          </p>
          <div className="invoice-guard">
            <span>01</span>
            <div>
              <b>Merchant approval</b>
              <small>Only wallets on the payer’s allowlist.</small>
            </div>
            <i>✓</i>
          </div>
          <div className="invoice-guard">
            <span>02</span>
            <div>
              <b>Spend limits</b>
              <small>Per-payment, daily, and total budget.</small>
            </div>
            <i>✓</i>
          </div>
          <div className="invoice-guard">
            <span>03</span>
            <div>
              <b>Permission window</b>
              <small>Revoked and expired policies stop payment.</small>
            </div>
            <i>✓</i>
          </div>
        </section>
      </div>
      <section className="invoice-list-section">
        <div className="invoice-list-heading">
          <div>
            <h2>Open invoices</h2>
            <p>Invoices waiting for the agent to review.</p>
          </div>
          <div className="invoice-filters">
            <button
              className="refresh-button"
              onClick={() => void refresh()}
              disabled={loading}
            >
              ↻ Refresh
            </button>
          </div>
        </div>
        <div className="card invoice-table-card">
          {loadError ? (
            <div className="danger-box">{loadError}</div>
          ) : loading ? (
            <div className="empty-state">Reading open invoices from Aevum…</div>
          ) : invoices.length === 0 ? (
            <div className="empty-state">
              <b>
                {openList.nextOffset
                  ? "No open invoices on these pages"
                  : "No open invoices"}
              </b>
              <br />
              New merchant requests will appear here.
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>INVOICE</th>
                    <th>MERCHANT</th>
                    <th>AMOUNT</th>
                    <th>STATUS</th>
                    <th>RECIPIENT</th>
                    <th>ACTION</th>
                  </tr>
                </thead>
                <tbody>
                  {invoices.map((invoice) => (
                    <tr key={invoice.id}>
                      <td>
                        <b className="invoice-id">#{invoice.id}</b>
                        <small>On-chain request</small>
                      </td>
                      <td>
                        <span className="invoice-merchant-cell">
                          {invoice.merchant}
                        </span>
                      </td>
                      <td>
                        <b>{invoice.amountUsd}</b>
                        <small>tUSD8</small>
                      </td>
                      <td>
                        <StatusPill tone="neutral">Open</StatusPill>
                      </td>
                      <td>
                        <span className="invoice-recipient">
                          {invoice.agent.slice(0, 7)}…{invoice.agent.slice(-5)}
                        </span>
                      </td>
                      <td>
                        {canCloseInvoice(invoice) && (
                          <button
                            className="button button-small button-danger"
                            disabled={tx.status === "pending"}
                            onClick={() => void closeInvoice(invoice.id)}
                          >
                            Close
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div className="invoice-pagination">
          <span className="muted tiny">
            {invoices.length} open invoices shown
          </span>
          {openList.nextOffset !== null && (
            <button
              className="button button-small"
              disabled={loading}
              onClick={() => void openList.loadMore()}
            >
              {loading ? "Loading…" : "Load more"}
            </button>
          )}
        </div>
      </section>
      <section className="invoice-list-section">
        <div className="invoice-list-heading">
          <div>
            <h2>Blocked invoices</h2>
            <p>
              Previously rejected invoices are retried when their payment
              becomes eligible. Closed invoices appear in Receipts.
            </p>
          </div>
          <div className="invoice-filters">
            <button
              className="refresh-button"
              onClick={() => void blockedList.refresh()}
              disabled={blockedLoading}
            >
              ↻ Refresh
            </button>
          </div>
        </div>
        <div className="card invoice-table-card">
          {blockedError ? (
            <div className="danger-box">{blockedError}</div>
          ) : blockedLoading ? (
            <div className="empty-state">Reading blocked invoice history…</div>
          ) : blockedInvoices.length === 0 ? (
            <div className="empty-state">
              <b>
                {blockedList.nextOffset
                  ? "No blocked invoices on these pages"
                  : "No blocked invoices"}
              </b>
              <br />
              Rejected payment attempts will appear here.
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>INVOICE</th>
                    <th>MERCHANT</th>
                    <th>AMOUNT</th>
                    <th>STATUS</th>
                    <th>RECIPIENT</th>
                    <th>ACTION</th>
                  </tr>
                </thead>
                <tbody>
                  {blockedInvoices.map((invoice) => (
                    <tr key={invoice.id}>
                      <td>
                        <b className="invoice-id">#{invoice.id}</b>
                        <small>Rejected payment</small>
                      </td>
                      <td>
                        <span className="invoice-merchant-cell">
                          {invoice.merchant}
                        </span>
                      </td>
                      <td>
                        <b>{invoice.amountUsd}</b>
                        <small>tUSD8</small>
                      </td>
                      <td>
                        <StatusPill tone="warning">Blocked</StatusPill>
                      </td>
                      <td>
                        <span className="invoice-recipient">
                          {invoice.agent.slice(0, 7)}…{invoice.agent.slice(-5)}
                        </span>
                      </td>
                      <td>
                        {canCloseInvoice(invoice) ? (
                          <button
                            className="button button-small button-danger"
                            disabled={tx.status === "pending"}
                            onClick={() => void closeInvoice(invoice.id)}
                          >
                            Close
                          </button>
                        ) : (
                          <span
                            className="muted tiny"
                            title="Connect as this invoice’s merchant or the payer on Aevum Testnet"
                          >
                            —
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div className="invoice-pagination">
          <span className="muted tiny">
            {blockedInvoices.length} blocked invoices shown
          </span>
          {blockedList.nextOffset !== null && (
            <button
              className="button button-small"
              disabled={blockedLoading}
              onClick={() => void blockedList.loadMore()}
            >
              {blockedLoading ? "Loading…" : "Load more"}
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
