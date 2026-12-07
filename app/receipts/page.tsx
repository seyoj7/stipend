"use client";

import "./page.css";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { formatUnits } from "viem";
import Link from "next/link";
import { PageHeader } from "@/app/components/PageHeader";
import { StatusPill } from "@/app/components/StatusPill";
import type { ReceiptHistory } from "@/backend/receipts";

const pageSize = 25;
const short = (value: string) => `${value.slice(0, 8)}…${value.slice(-6)}`;
const dateFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

async function fetchReceipts({
  signal,
}: {
  signal: AbortSignal;
}): Promise<ReceiptHistory> {
  const response = await fetch("/api?action=receipts", {
    cache: "no-store",
    signal,
  });
  const data = await response.json();
  if (!response.ok)
    throw new Error(data.error ?? "Could not load receipts. Please retry.");
  return data;
}

export default function ReceiptsPage() {
  const { data, error, isPending, isFetching, refetch } = useQuery({
    queryKey: ["receipt-history"],
    queryFn: fetchReceipts,
    staleTime: 15_000,
    gcTime: 30 * 60_000,
    retry: false,
  });
  const [filter, setFilter] = useState<"All" | "Paid" | "Closed">("All");
  const [search, setSearch] = useState("");
  const [visible, setVisible] = useState(pageSize);
  const receipts = data?.receipts;
  const summary = useMemo(() => {
    const paid = receipts?.filter((receipt) => receipt.status === "Paid") ?? [];
    return {
      paid: paid.length,
      closed: (receipts?.length ?? 0) - paid.length,
      total: formatUnits(
        paid.reduce((sum, receipt) => sum + BigInt(receipt.amount), 0n),
        6,
      ),
    };
  }, [receipts]);
  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase().replace(/^#/, "");
    return (receipts ?? []).filter(
      (receipt) =>
        (filter === "All" || receipt.status === filter) &&
        (!term ||
          [receipt.invoiceId, receipt.merchant, receipt.hash].some((value) =>
            value.toLowerCase().includes(term),
          )),
    );
  }, [receipts, filter, search]);

  return (
    <div className="receipts-page">
      <PageHeader
        eyebrow="ON-CHAIN HISTORY"
        title="Receipts"
        subtitle="Payments and closed invoices, together in one place."
        action={
          <button
            className="button"
            onClick={() => void refetch()}
            disabled={isFetching}
          >
            <span
              className={isFetching ? "receipt-loader" : undefined}
              aria-hidden="true"
            >
              {isFetching ? "" : "↻"}
            </span>
            {isFetching ? "Updating…" : "Refresh"}
          </button>
        }
      />
      <div
        className="receipt-stats"
        aria-label="Receipt summary"
        aria-busy={isPending}
      >
        <div>
          <span>Total paid</span>
          <strong>
            {data ? summary.total : "—"} <small>tUSD8</small>
          </strong>
        </div>
        <div>
          <span>Payments</span>
          <strong>{data ? summary.paid : "—"}</strong>
        </div>
        <div>
          <span>Closed invoices</span>
          <strong>{data ? summary.closed : "—"}</strong>
        </div>
      </div>
      {error && (
        <div className="danger-box receipt-error" role="alert">
          <span>
            {error.message}
            {data && " Previously loaded receipts are still shown."}
          </span>
          <button
            className="button button-small"
            onClick={() => void refetch()}
            disabled={isFetching}
          >
            Retry
          </button>
        </div>
      )}
      <section
        className="card receipt-card"
        aria-label="Receipt history"
        aria-busy={isFetching}
      >
        <div className="receipt-toolbar">
          <div
            className="receipt-filters"
            role="group"
            aria-label="Filter by status"
          >
            {(["All", "Paid", "Closed"] as const).map((value) => (
              <button
                key={value}
                className={filter === value ? "active" : ""}
                aria-pressed={filter === value}
                onClick={() => {
                  setFilter(value);
                  setVisible(pageSize);
                }}
              >
                {value}
              </button>
            ))}
          </div>
          <input
            className="receipt-search"
            type="search"
            aria-label="Search receipts"
            placeholder="Search invoice, merchant or transaction"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setVisible(pageSize);
            }}
          />
        </div>
        {isPending && !error ? (
          <div className="receipt-loading" role="status">
            <span className="receipt-loader" />
            <b>Loading receipt history</b>
            <p>Fetching payments and closed invoices…</p>
          </div>
        ) : !data ? (
          <div className="receipt-empty">
            <span aria-hidden="true">!</span>
            <b>Receipt history is unavailable</b>
            <p>Retry to load your payments and closed invoices.</p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="receipt-empty">
            <span aria-hidden="true">↗</span>
            <b>
              {receipts?.length
                ? "No matching receipts"
                : "No receipt activity yet"}
            </b>
            <p>
              {receipts?.length
                ? "Try another search or status filter."
                : "Paid invoices and closed invoices will appear here."}
            </p>
            {!receipts?.length && (
              <Link className="button button-small" href="/invoices">
                View invoices ↗
              </Link>
            )}
          </div>
        ) : (
          <>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">INVOICE / TIME</th>
                    <th scope="col">MERCHANT</th>
                    <th scope="col">AMOUNT</th>
                    <th scope="col">STATUS</th>
                    <th scope="col">TRANSACTION</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.slice(0, visible).map((receipt) => (
                    <tr key={`${receipt.hash}-${receipt.logIndex}`}>
                      <td>
                        <b className="receipt-invoice">
                          Invoice #{receipt.invoiceId}
                        </b>
                        <time
                          dateTime={new Date(
                            receipt.timestamp * 1000,
                          ).toISOString()}
                        >
                          {dateFormat.format(receipt.timestamp * 1000)}
                        </time>
                      </td>
                      <td>
                        <code title={receipt.merchant}>
                          {short(receipt.merchant)}
                        </code>
                      </td>
                      <td>
                        <b>{formatUnits(BigInt(receipt.amount), 6)}</b>
                        <small>tUSD8</small>
                      </td>
                      <td>
                        <StatusPill
                          tone={receipt.status === "Paid" ? "good" : "neutral"}
                        >
                          {receipt.status}
                        </StatusPill>
                      </td>
                      <td>
                        <a
                          className="receipt-tx"
                          href={`https://explorer-test.qday.info/tx/${receipt.hash}`}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={`View transaction for invoice ${receipt.invoiceId} (opens in a new tab)`}
                        >
                          <code>{short(receipt.hash)}</code>
                          <span aria-hidden="true">↗</span>
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="receipt-pagination">
              <span>
                Showing {Math.min(visible, filtered.length)} of{" "}
                {filtered.length} receipts
              </span>
              {visible < filtered.length && (
                <button
                  className="button button-small"
                  onClick={() => setVisible((count) => count + pageSize)}
                >
                  Show more
                </button>
              )}
            </div>
          </>
        )}
      </section>
      <div className="receipt-footnote" role="status">
        <span className="receipt-source">
          <i aria-hidden="true" /> Aevum Testnet
        </span>
        <span>
          {isFetching
            ? "Updating history…"
            : data
              ? "History loaded"
              : "History unavailable"}
        </span>
        {data && (
          <span>
            Updated{" "}
            {new Date(data.updatedAt).toLocaleTimeString(undefined, {
              hour: "2-digit",
              minute: "2-digit",
            })}
          </span>
        )}
      </div>
      <p className="receipt-index-note">
        On-chain events indexed by Aevum Explorer. Newly confirmed transactions
        may take a moment to appear.
      </p>
    </div>
  );
}
