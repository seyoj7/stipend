# Stipend

**An allowance for your AI agent, enforced by a smart contract.**

Stipend lets an agent pay merchant invoices from a funded vault, within spending rules set by the payer. The agent reviews each batch using invoice amounts, available allowance, and spending history. The smart contract checks every payment before funds move.

Built for the **Aevum Builder Challenge** on **Aevum Testnet**.

## Why Stipend

An agent that can spend needs clear boundaries. Stipend gives the payer control over the budget, payment size, approved merchants, and permission window, while letting the agent handle routine payment decisions.

Funds stay in the vault. The agent's wallet submits payment requests; approved payments move directly from the vault to the merchant. The payer can revoke permission, pause payments, or withdraw available funds.

## How it works

1. **Fund the vault.** The payer deposits tUSD8 into the contract.
2. **Set the allowance.** Choose a total budget, per-payment cap, daily limit, expiry, and approved merchants.
3. **Receive invoices.** Approved merchants create invoices for the agent from their own wallets.
4. **Let the agent review.** The agent recommends paying, skipping, or flagging each invoice and explains its decision.
5. **Settle within the rules.** Only pay recommendations reach payment submission. The contract independently checks every rule before transferring funds.
6. **Review the outcomes.** The app shows agent explanations, confirmed payments, blocked attempts, and closed invoices.

## Decisions you can inspect

The agent considers invoice amounts and merchant approval alongside the vault balance, remaining total and daily allowances, and recent confirmed payments.

| Decision | What it means                                                                         | What happens to the invoice                                           |
| -------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| **Pay**  | The agent recommends a payment that fits the available funds and allowance.           | Submitted to the contract, which can still reject it if a rule fails. |
| **Skip** | The payment should wait, such as when funds or allowance are insufficient.            | Stays unpaid for a later review.                                      |
| **Flag** | A pattern or concern warrants payer attention, such as potentially repeated payments. | Stays unpaid and appears with an explanation.                         |

A flag is a recommendation for review, not a permanent payment hold. Later runs can reconsider skipped and flagged invoices. The payer or the invoice's merchant can close an unwanted invoice to prevent payment.

The agent reviews the complete batch before any payment is submitted. If that review fails or returns a malformed or incomplete response, **no payments are submitted in that run**.

The agent should skip invoices that exceed the per-payment cap or other payment rules. If it mistakenly recommends paying one, the backend preserves that recommendation and submits it to the contract. The contract records a rejected attempt as **blocked**, and the backend continues with the remaining invoices. An invoice exactly at the cap is eligible. Skipped, flagged, and contract-rejected invoices do not consume the spending allowance.

The backend also supplies eligibility checks with each invoice. If the agent skips an eligible invoice that still fits alongside its planned payments, it must correct the recommendation or flag a concern for review. An unsupported skip triggers the bounded review retry; the backend never automatically changes a skip or flag into a payment.

## Spending rules enforced on-chain

| Guardrail             | Protection                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------------ |
| **Total budget**      | Payments cannot exceed the agent's remaining total allowance.                                    |
| **Per-payment cap**   | Each invoice must fit the maximum payment size.                                                  |
| **Daily limit**       | Daily spending is bounded and resets at 00:00 UTC.                                               |
| **Permission expiry** | Payments stop after the policy expires.                                                          |
| **Merchant approval** | Only merchants approved for that agent can receive payment.                                      |
| **Revocation**        | The payer can disable the agent's payment permission.                                            |
| **Vault pause**       | The payer can stop all agent payments until the vault is unpaused.                               |
| **Invoice integrity** | Paid or closed invoices cannot be paid again, and only the assigned agent can settle an invoice. |

Changing spending limits preserves the existing spent counter and revocation state. Resetting spending and reinstating the agent are separate payer actions.

## Inside the app

| Page          | Experience                                                                                                                 |
| ------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **Dashboard** | View vault funds, remaining allowance, daily spending, and agent permission. Pause the vault or manage the agent's access. |
| **Rules**     | Set spending limits, approve merchants, and deposit or withdraw tUSD8.                                                     |
| **Invoices**  | Create merchant invoices, browse open and blocked requests, and close unpaid invoices.                                     |
| **Agent**     | Authorize a run, inspect pay/skip/flag explanations, and see the latest run's outcomes and scheduler status.               |
| **Receipts**  | Browse on-chain records of confirmed payments and closed invoices.                                                         |

The payer can trigger a run with a wallet signature. Scheduled runs use the same review and payment checks, and their latest decisions also appear on the Agent page.

## Architecture

![Stipend architecture: wallets connect through the app to agent review and the smart contract vault, with separate review and payment outcomes.](public/architecture.svg)

The app connects payer and merchant wallets to the contract. Manual and scheduled runs enter the same authenticated agent backend, which reads on-chain context, reviews a bounded batch, and validates the response structure and invoice identities before submitting any payments. A failed review or malformed response stops all payment submissions for that batch. The contract checks each submitted payment independently; a confirmed policy rejection blocks that invoice while processing continues. Skipped and flagged invoices remain unpaid.

The contract holds the funds and independently enforces every spending rule at settlement. Redis coordinates runs, protects signed requests from replay, tracks scan progress, and stores the latest decisions for the app. The agent uses public invoice and chain data; its signing key and service credentials stay on the server. Recent payment history is a limited sample, while current allowance and spending totals come directly from contract accounting.

## Built with

| Layer             | Technology                                                                   |
| ----------------- | ---------------------------------------------------------------------------- |
| Smart contract    | Solidity, OpenZeppelin                                                       |
| Contract tooling  | Hardhat, Hardhat Ignition, viem                                              |
| Application       | Next.js, React, TypeScript                                                   |
| Wallet connection | RainbowKit, wagmi                                                            |
| Agent             | Server-side language model review with strict response and budget validation |
| Coordination      | Redis                                                                        |
| Scheduler         | Python                                                                       |
| Network           | Aevum Testnet, chain ID 44005                                                |
| Payment token     | tUSD8, six decimal places                                                    |

## Testnet deployment

| Item             | Reference                                                                                                                          |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Stipend contract | [`0x2C6B1E294FE5E5729360aAC73e817800BEB675cf`](https://explorer-test.qday.info/address/0x2C6B1E294FE5E5729360aAC73e817800BEB675cf) |
| tUSD8 token      | [`0x456569838f1d43009A91ebA4263147Afd7233483`](https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483) |
| Explorer         | [Aevum Testnet Explorer](https://explorer-test.qday.info)                                                                          |

## Current scope

The hackathon MVP demonstrates the complete payment flow with **one payer-owned vault and one configured agent wallet**: funding, policy configuration, invoice review, and on-chain settlement. Approved merchant wallets can create invoices; other connected wallets can view the app without gaining control of the vault.

Invoices contain a merchant, agent, and amount. The agent evaluates those details and available spending history; it does not receive invoice descriptions or proof of goods delivered. Payments and invoice closures are recorded on-chain, while agent recommendations and explanations are stored off-chain.

## Next step: multiple payer wallets, each with its own agents

Extend the MVP so multiple payers can connect their wallets and independently manage their own vaults and agents. Each payer will control its agents' budgets, payment caps, daily limits, expiry, and merchant allowlists.

The contract already stores policies and merchant permissions by agent address, supporting multiple agents within a vault. Each deployed vault has one immutable payer; the app and backend currently target one vault and one server-configured agent. The planned extension is to:

- **Provision a vault per payer:** introduce a factory and registry that map payer wallets to their deployed vaults, keeping funds and administrative control separate.
- **Route requests to the correct agents:** replace the single-agent configuration with a payer/vault-to-agent registry and resolve the authorized signing account for each run.
- **Scope execution and history:** key scheduling, run coordination, and stored decisions by vault and agent, with payer signatures verified against the selected vault's on-chain owner.

This roadmap builds on the MVP's core guarantee: every payment must pass the selected vault's on-chain spending rules before funds move. Multi-wallet onboarding and agent management are planned work, not features of the current demo.
