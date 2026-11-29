"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type Invoice = { id: string; merchant: string; agent: string; amount: string; amountUsd: string };
type InvoicePage = {
  invoices: Invoice[];
  nextOffset: string | null;
  blockNumber: string;
  totalEntries: string;
};
const emptyPage: InvoicePage = { invoices: [], nextOffset: null, blockNumber: "", totalEntries: "0" };

export function useInvoiceList(action: "invoices" | "blocked-invoices") {
  const [page, setPage] = useState(emptyPage);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const requestId = useRef(0);
  const controller = useRef<AbortController | null>(null);

  const load = useCallback(async (cursor: { offset: string; blockNumber: string } | null) => {
    controller.current?.abort();
    const currentController = new AbortController();
    controller.current = currentController;
    const id = ++requestId.current;
    setLoading(true);
    setError("");
    if (!cursor) setPage(emptyPage);
    try {
      const params = new URLSearchParams({ action, limit: "25", ...cursor });
      const response = await fetch(`/api?${params}`, { cache: "no-store", signal: currentController.signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Could not load invoices.");
      if (id !== requestId.current) return;
      const next = data as InvoicePage;
      setPage((previous) => ({ ...next, invoices: cursor ? [...previous.invoices, ...next.invoices] : next.invoices }));
    } catch (cause) {
      if (id === requestId.current && !currentController.signal.aborted) {
        setError(cause instanceof Error ? cause.message : "Could not load invoices.");
      }
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [action]);

  const refresh = useCallback(() => load(null), [load]);
  useEffect(() => {
    void refresh();
    return () => { requestId.current++; controller.current?.abort(); };
  }, [refresh]);

  async function loadMore() {
    if (loading || page.nextOffset === null) return;
    await load({ offset: page.nextOffset, blockNumber: page.blockNumber });
  }

  return { ...page, loading, error, refresh, loadMore };
}
