const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

function load(file, dependencies = {}, globals = {}) {
  const filename = path.join(__dirname, "..", file);
  const source = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(source, { exports, console, Buffer, AbortSignal, ...globals,
    require: (id) => id === "server-only" ? {} : dependencies[id] ?? require(id),
  }, { filename });
  return exports;
}
const agent = "0x0000000000000000000000000000000000000001";
const merchant = "0x0000000000000000000000000000000000000002";
const vault = "0x0000000000000000000000000000000000000003";
const context = () => ({
  chainId: 44005, contract: vault, agent, blockNumber: "1000", timestamp: "1000", currency: "tUSD8", decimals: 6,
  vaultBalanceAtomic: "10000000",
  policy: { totalBudgetAtomic: "20000000", perPaymentCapAtomic: "5000000", dailyLimitAtomic: "10000000",
    expiry: "2000", spentSinceResetAtomic: "10000000", revoked: false, remainingBudgetAtomic: "10000000",
    spentTodayAtomic: "0", remainingDailyAtomic: "10000000" },
  history: { fromBlock: "1", toBlock: "1000", sampled: false, recentPayments: [] },
  invoices: [1, 2, 3].map((id) => ({ invoiceId: String(id), merchant, amountAtomic: "2000000", merchantAllowed: true })),
});
const recommendations = () => ["pay", "skip", "flag"].map((decision, index) => ({
  invoiceId: String(index + 1), decision, explanation: `${decision} based on current budget and history.`,
}));
const completion = (decisions = recommendations()) => ({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ decisions }) } }] });
function llm(fetch, configured = true) {
  return load("backend/llm.ts", {}, { fetch, process: { env: configured ? { NVIDIA_API_KEY: "test-secret" } : {} } });
}

test("agent request uses the configured model, server credential and bounded non-streaming response", async () => {
  const module = llm(async (url, options) => {
    assert.equal(url, "https://integrate.api.nvidia.com/v1/chat/completions");
    assert.equal(options.headers.Authorization, "Bearer test-secret");
    assert.ok(options.signal);
    const body = JSON.parse(options.body);
    assert.equal(body.model, "nvidia/nemotron-3.5-lightning-30b-a3b");
    assert.equal(body.stream, false);
    assert.equal(body.chat_template_kwargs.enable_thinking, false);
    assert.deepEqual(JSON.parse(body.messages[1].content), context());
    assert.ok(!JSON.stringify(body).includes("test-secret"));
    return { status: 200, json: async () => completion() };
  });
  const result = await module.reviewInvoices(context(), Date.now() + 60_000);
  assert.deepEqual(Array.from(result, (entry) => entry.decision), ["pay", "skip", "flag"]);
});

test("invalid, incomplete, duplicated, unknown or excessive payment plans fail closed", () => {
  const { parseRecommendations } = llm();
  const variants = [
    "not JSON", JSON.stringify({ decisions: [] }),
    JSON.stringify({ decisions: [...recommendations().slice(0, 2), recommendations()[0]] }),
    JSON.stringify({ decisions: recommendations().map((item) => ({ ...item, decision: "approve" })) }),
    JSON.stringify({ decisions: recommendations().map((item) => ({ ...item, decision: ["pay"] })) }),
    JSON.stringify({ decisions: recommendations().map((item) => ({ ...item, explanation: "" })) }),
    JSON.stringify({ decisions: recommendations().map((item) => ({ ...item, explanation: "x".repeat(241) })) }),
    JSON.stringify({ decisions: recommendations().map((item) => ({ ...item, invoiceId: "unknown" })) }),
    JSON.stringify({ decisions: recommendations().map((item) => ({ ...item, amount: "1" })) }),
  ];
  for (const value of variants) assert.throws(() => parseRecommendations(value, context()));
  for (const field of ["vaultBalanceAtomic", "remainingBudgetAtomic", "remainingDailyAtomic"]) {
    const data = context();
    if (field === "vaultBalanceAtomic") data[field] = "1000000";
    else data.policy[field] = "1000000";
    assert.throws(() => parseRecommendations(JSON.stringify({ decisions: recommendations() }), data), /exceeds/);
  }
  const data = context();
  data.policy.remainingDailyAtomic = "5000000";
  assert.throws(() => parseRecommendations(JSON.stringify({ decisions: recommendations().map((item) => ({ ...item, decision: "pay" })) }), data), /exceeds/);
});

test("pay recommendations cannot override revoked, expired, unapproved or capped policy", () => {
  const { parseRecommendations } = llm();
  for (const modify of [
    (data) => { data.policy.revoked = true; },
    (data) => { data.policy.expiry = "999"; },
    (data) => { data.invoices[0].merchantAllowed = false; },
    (data) => { data.policy.perPaymentCapAtomic = "1"; },
  ]) {
    const data = context(); modify(data);
    assert.throws(() => parseRecommendations(JSON.stringify({ decisions: recommendations() }), data), /policy/);
  }
});

test("missing key, timeouts, API errors and truncated model output never produce an approval", async () => {
  let called = false;
  await assert.rejects(llm(async () => { called = true; }, false).reviewInvoices(context(), Date.now() + 1000), /Agent API key/);
  assert.equal(called, false);
  for (const response of [
    async () => { throw new Error("network timeout with test-secret"); },
    async () => ({ status: 429 }),
    async () => ({ status: 202 }),
    async () => ({ status: 200, json: async () => { throw new Error("invalid JSON"); } }),
    async () => ({ status: 200, json: async () => ({ choices: [{ finish_reason: "length", message: { content: JSON.stringify({ decisions: recommendations() }) } }] }) }),
  ]) {
    await assert.rejects(llm(response).reviewInvoices(context(), Date.now() + 1000), (error) => {
      assert.ok(!error.message.includes("test-secret"));
      return /No payments submitted/.test(error.message);
    });
  }
});

function agentFixture(fetch, { outcome = "paid", configured = true, pending = false, paused = false, authorized = true, leaseStatus = "acquired" } = {}) {
  let writes = 0;
  let released = false;
  const invoices = context().invoices.map((invoice) => ({ id: BigInt(invoice.invoiceId), merchant, agent, amount: BigInt(invoice.amountAtomic) }));
  const module = load("backend/agent.ts", {
    "./llm": llm(fetch, configured),
    "./config": { STIPEND_ADDRESS: vault, isAuthorizedAgentRun: () => authorized,
      acquireRunLease: async () => ({ status: leaseStatus, release: async () => { released = true; } }) },
    "./invoices": { getRunInvoiceBatch: async () => ({ invoices, deferred: false }) },
    "./payment-context": { getPaymentContext: async () => context() },
    "./chain": { stipendAbi: [], publicClient: {
      getTransactionCount: async ({ blockTag }) => pending && blockTag === "pending" ? 1 : 0,
      readContract: async () => paused,
      waitForTransactionReceipt: async () => {
        if (outcome === "timeout") throw new Error("confirmation_timeout");
        return { status: "success", logs: [] };
      },
    }, getAgentWalletClient: () => ({ account: { address: agent }, client: { writeContract: async () => { writes++; return "0x1234"; } } }) },
    viem: { parseEventLogs: () => outcome === "blocked"
      ? [{ eventName: "PaymentRejected", args: { invoiceId: 1n, reason: 6 } }]
      : [{ eventName: "InvoicePaid", args: { invoiceId: 1n } }] },
  }, { console: { ...console, info: () => {}, error: () => {} } });
  return { run: () => module.runAgent("Bearer test"), writes: () => writes, released: () => released };
}

test("agent pays only approved invoices and preserves skip/flag explanations without transactions", async () => {
  const fixture = agentFixture(async () => ({ status: 200, json: async () => completion() }));
  const result = await fixture.run();
  assert.equal(result.status, 200);
  assert.equal(fixture.writes(), 1);
  assert.equal(fixture.released(), true);
  assert.deepEqual(Array.from(result.body.decisions, (item) => item.decision), ["paid", "skipped", "flagged"]);
  assert.ok(result.body.decisions.every((item) => item.explanation));
});

test("any invalid batch decision or LLM failure prevents ALL payment submissions", async () => {
  for (const fetch of [
    async () => { throw new Error("timeout"); },
    async () => ({ status: 500 }),
    async () => ({ status: 200, json: async () => completion([...recommendations().slice(0, 2), { invoiceId: "3", decision: "pay", explanation: "" }]) }),
  ]) {
    const fixture = agentFixture(fetch);
    const result = await fixture.run();
    assert.equal(fixture.writes(), 0);
    assert.equal(fixture.released(), true);
    assert.equal(result.body.decisions.length, 3);
    assert.ok(result.body.decisions.every((item) => item.decision === "error"));
  }
});

test("contract rejection stays blocked despite the model recommending pay", async () => {
  const fixture = agentFixture(async () => ({ status: 200, json: async () => completion() }), { outcome: "blocked" });
  const result = await fixture.run();
  assert.equal(result.body.decisions[0].decision, "blocked");
  assert.equal(result.body.decisions[0].llmDecision, "pay");
  assert.equal(result.body.decisions[0].reason, "6");
});

test("auth, lease, paused vault, pending nonces and missing key still prevent submissions", async () => {
  for (const [options, status] of [[{ authorized: false }, 401], [{ leaseStatus: "busy" }, 409], [{ paused: true }, 503], [{ pending: true }, 503], [{ configured: false }, 503]]) {
    const fixture = agentFixture(async () => { throw new Error("Must not call model"); }, options);
    assert.equal((await fixture.run()).status, status);
    assert.equal(fixture.writes(), 0);
  }
});

test("uncertain confirmation retains the shared nonce lease", async () => {
  const fixture = agentFixture(async () => ({ status: 200, json: async () => completion() }), { outcome: "timeout" });
  const result = await fixture.run();
  assert.equal(fixture.writes(), 1);
  assert.equal(fixture.released(), false);
  assert.equal(result.body.decisions[0].decision, "error");
});

test("context uses one chain snapshot with current totals and bounded payment history", async () => {
  const calls = [];
  const module = load("backend/payment-context.ts", {
    "./config": { STIPEND_ADDRESS: vault },
    "./chain": { stipendAbi: [], publicClient: {
      getBlock: async () => ({ number: 10000n, timestamp: 172800n }),
      readContract: async (request) => {
        calls.push(request);
        if (request.functionName === "policies") return [100n, 50n, 40n, 200000n, 30n, false];
        if (request.functionName === "vaultBalance") return 60n;
        if (request.functionName === "dailySpent") return 15n;
        return true;
      },
      getLogs: async (request) => {
        assert.equal(request.fromBlock, 9001n);
        assert.equal(request.toBlock, 10000n);
        return Array.from({ length: 21 }, (_, index) => ({ blockNumber: 9990n, args: { invoiceId: BigInt(index), merchant, amount: 5n } }));
      },
    } },
  });
  const result = await module.getPaymentContext(agent, [{ id: 1n, merchant, agent, amount: 2n }]);
  assert.ok(calls.every((call) => call.blockNumber === 10000n));
  assert.equal(result.policy.remainingBudgetAtomic, "70");
  assert.equal(result.policy.remainingDailyAtomic, "25");
  assert.equal(result.history.recentPayments.length, 20);
  assert.equal(result.history.sampled, true);
  assert.doesNotThrow(() => JSON.stringify(result));
});

test("scheduler decisions and explanations survive server reloads through Redis summaries", async () => {
  const store = new Map();
  const dependencies = { "./config": { STIPEND_ADDRESS: vault, command: async ([operation, key, value]) => {
    if (operation === "GET") return store.get(key) ?? null;
    store.set(key, value); return "OK";
  } } };
  const first = load("backend/run-status.ts", dependencies);
  await first.setLastAgentRun({ at: "2026-11-29T00:00:00Z", result: "completed", paid: 0, blocked: 0, errors: 0,
    skipped: 1, flagged: 1, decisions: [{ invoiceId: "1", decision: "flagged", llmDecision: "flag", explanation: "Repeated payment needs review." }] });
  const second = load("backend/run-status.ts", dependencies);
  const summary = await second.getLastAgentRun();
  assert.equal(summary.decisions[0].llmDecision, "flag");
  assert.equal(summary.decisions[0].explanation, "Repeated payment needs review.");
});
