import { NextResponse } from "next/server";
import { runAgent } from "@/backend/agent";
import {
  getAgentBlockedInvoices,
  getAgentOpenInvoices,
  parseInvoicePageOptions,
} from "@/backend/invoices";
import { setLastAgentRun } from "@/backend/run-status";
import { getAgentHealth, getAgentStatus } from "@/backend/status";
import { getAgentReceipts } from "@/backend/receipts";
import type { AgentDecision } from "@/app/lib/agent-types";

export const runtime = "nodejs";
export const maxDuration = 300;

async function handleRun(
  request: Request,
  signedRequest?: { timestamp: number; signature: `0x${string}` },
) {
  try {
    const result = await runAgent(
      request.headers.get("authorization"),
      signedRequest,
    );
    if (result.status === 200) {
      const decisions =
        (result.body as { decisions?: AgentDecision[] }).decisions ?? [];
      await setLastAgentRun({
        at: new Date().toISOString(),
        result: decisions.some((item) => item.decision === "error")
          ? "failed"
          : "completed",
        paid: decisions.filter((item) => item.decision === "paid").length,
        blocked: decisions.filter(
          (item) => item.decision === "blocked" || item.decision === "rejected",
        ).length,
        errors: decisions.filter((item) => item.decision === "error").length,
        skipped: decisions.filter((item) => item.decision === "skipped").length,
        flagged: decisions.filter((item) => item.decision === "flagged").length,
        decisions,
      });
    } else if (result.status >= 500) {
      await setLastAgentRun({
        at: new Date().toISOString(),
        result: "failed",
        paid: 0,
        blocked: 0,
        errors: 0,
      });
    }
    return NextResponse.json(result.body, { status: result.status });
  } catch (error) {
    console.error("[stipend-agent] Run request failed", error);
    await setLastAgentRun({
      at: new Date().toISOString(),
      result: "failed",
      paid: 0,
      blocked: 0,
      errors: 0,
    });
    return NextResponse.json(
      { error: "Agent run failed. Check the server logs." },
      { status: 500 },
    );
  }
}

export async function GET(request: Request) {
  const action = new URL(request.url).searchParams.get("action");

  if (action === "status") {
    return NextResponse.json(getAgentStatus());
  }

  if (action === "receipts") {
    try {
      return NextResponse.json(await getAgentReceipts(), {
        headers: { "Cache-Control": "no-store" },
      });
    } catch (error) {
      console.error("[stipend-agent] Receipt lookup failed", error);
      return NextResponse.json(
        {
          error:
            "Could not load receipt history. The explorer may be temporarily unavailable. Please retry.",
        },
        { status: 502 },
      );
    }
  }

  if (action === "health") {
    try {
      return NextResponse.json(await getAgentHealth(), {
        headers: { "Cache-Control": "no-store" },
      });
    } catch (error) {
      console.error("[stipend-agent] Health check failed", error);
      return NextResponse.json(
        {
          message:
            "Could not read scheduler health. Check the chain RPC and shared Redis configuration.",
        },
        { status: 500 },
      );
    }
  }

  if (action === "invoices" || action === "blocked-invoices") {
    let options;
    try {
      options = parseInvoicePageOptions(new URL(request.url).searchParams);
    } catch (error) {
      return NextResponse.json(
        {
          error: error instanceof Error ? error.message : "Invalid pagination.",
        },
        { status: 400 },
      );
    }
    try {
      const page =
        action === "invoices"
          ? await getAgentOpenInvoices(options)
          : await getAgentBlockedInvoices(options);
      return NextResponse.json(page, {
        headers: { "Cache-Control": "no-store" },
      });
    } catch (error) {
      console.error("[stipend-agent] Invoice lookup failed", error);
      return NextResponse.json(
        { error: "Could not load invoices. Try refreshing the list." },
        { status: 500 },
      );
    }
  }

  if (action === "run") {
    return handleRun(request);
  }

  return NextResponse.json({ error: "Unknown API action." }, { status: 404 });
}

export async function POST(request: Request) {
  const action = new URL(request.url).searchParams.get("action");
  if (action !== "run") {
    return NextResponse.json({ error: "Unknown API action." }, { status: 404 });
  }

  let signedRequest:
    | { timestamp: number; signature: `0x${string}` }
    | undefined;
  if (!request.headers.get("authorization")) {
    try {
      signedRequest = await request.json();
    } catch {
      // Token-authenticated scheduler calls do not need a request body.
    }
  }

  return handleRun(request, signedRequest);
}
