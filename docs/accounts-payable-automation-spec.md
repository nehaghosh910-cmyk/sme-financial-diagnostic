# Accounts Payable Automation — Product and Engineering Specification

## Objective

Extend the existing SME Financial Health Diagnostic application into a controlled, auditable accounts-payable workflow. The system must assist finance staff; it must not autonomously approve invoices, post live journals, or release payments.

## End-to-end workflow

1. **Invoice intake**
   - Accept PDF, scanned image, and email-forwarded invoice attachments.
   - Store the original file in private object storage with tenant/client isolation.
   - Record uploader, received timestamp, file hash, source channel, and processing status.
   - Detect duplicate files and likely duplicate invoices using vendor, invoice number, date, currency, gross amount, and file hash.

2. **Extraction and validation**
   - Extract supplier identity and tax identifiers, invoice number/date/due date, currency, line descriptions, quantities, unit prices, discounts, tax rates/amounts, subtotal, total, PO references, payment terms, and bank/remittance details.
   - Preserve page number, bounding box or text span, and confidence for each extracted field.
   - Validate arithmetic: line extensions, subtotal, tax, discounts, and grand total.
   - Validate required fields and vendor master-data matches.
   - Mark missing, low-confidence, conflicting, or unreadable fields for human review. Never silently invent values.

3. **Purchase-order matching**
   - Match invoice to PO by explicit PO reference first; support candidate matching when references are absent.
   - Perform two-way matching (invoice to PO) and three-way matching (invoice to PO and goods-received note/service-entry evidence) where receipt records exist.
   - Compare vendor, currency, item/service, quantity, unit price, line amount, tax treatment, delivery/receipt quantity, and total.
   - Apply configurable tolerances by client, vendor, category, and currency. No universal tolerance is hard-coded.
   - Record matched, partially matched, unmatched, over-billed, under-billed, price variance, quantity variance, tax variance, and duplicate-candidate outcomes with evidence.

4. **Discrepancy and risk checks**
   - Detect PO absent, PO closed, vendor mismatch, duplicate invoice, invoice-number collision, quantity/price variance, receipt missing, tax arithmetic mismatch, unexpected bank-detail change, unusual amount, split-invoice pattern, and policy breach.
   - Each exception must include severity, reason code, affected fields/lines, source evidence, calculated variance, and recommended next action.
   - Separate deterministic rules from AI-generated explanations. Rules decide status; the model may explain but cannot override a rule.

5. **Approval policy**
   - Evaluate approval matrix using client policy: amount bands, department/cost centre, spend category, budget availability, requester/approver separation, vendor risk, PO status, and exception severity.
   - Support sequential and parallel approval routes, delegation, rejection, return-for-correction, and escalation.
   - Capture approver, decision, timestamp, comments, policy version, and evidence snapshot.
   - A missing or ambiguous approval rule becomes an exception; it is not treated as approval.

6. **Accounting preparation**
   - Suggest draft journal lines using approved mappings for expense/asset, tax input, accounts payable, cost centre, project, and currency.
   - Calculate debits and credits deterministically; enforce balanced entries and period/currency checks.
   - Link each proposed line to invoice line, PO/receipt evidence, tax treatment, and chart-of-accounts mapping.
   - Keep entries in draft/pending-review state. Posting to a live ledger requires explicit human approval and a separately authorized integration.

7. **Human exception work queue**
   - Provide queues for extraction review, vendor resolution, PO/receipt mismatch, price/quantity/tax discrepancy, approval pending, accounting review, duplicate review, and reconciliation exception.
   - Support assignment, priority, due date, notes, attachments, status history, SLA aging, and escalation.
   - Preserve immutable audit events for all state transitions and manual overrides.

8. **Reconciliation and reporting**
   - Reconcile invoice totals to PO, receipt evidence, AP subledger, draft/posted journal, payment records, and bank transactions as applicable.
   - Support partial invoices, partial receipts, credit notes, partial payments, withholding, tax differences, foreign currency, and timing differences.
   - Produce invoice-to-PO match report, exception register, approval audit trail, draft journal report, AP aging, vendor statement reconciliation, payment-to-bank reconciliation, and period close summary.
   - Every report must show reporting period, filters, source record IDs, run timestamp, unmatched items, and reconciliation status.

## Core entities to add or confirm

- documents, document_pages, extraction_runs, extracted_fields
- purchase_orders, purchase_order_lines
- goods_receipts, goods_receipt_lines (or service_entries)
- invoice_matches, invoice_match_lines, match_variances
- approval_policies, approval_steps, approval_requests, approval_decisions
- exception_cases, exception_events, case_assignments
- chart_of_accounts, tax_codes, accounting_mappings
- journal_entries, journal_lines, journal_reviews
- reconciliation_runs, reconciliation_items, reconciliation_reports
- audit_events

All business records must be tenant/client scoped. Use row-level security and private storage policies. Do not expose service-role credentials in browser code.

## Proposed service boundaries

- Document service: upload, secure storage, file validation, duplicate detection.
- Extraction service: OCR/layout parsing, normalized field schema, confidence and provenance.
- Matching engine: deterministic PO/receipt comparison and tolerance rules.
- Policy engine: approval routing and segregation-of-duties enforcement.
- Accounting engine: deterministic journal proposal and balance validation.
- Exception service: work queue, assignment, escalation, audit history.
- Reconciliation service: deterministic matching and report generation.
- AI assistant: natural-language interface over authorized records; answers cite document IDs, page/field evidence, and ledger/PO references. It cannot approve, post, or pay.

## Required safeguards

- Read-only integrations by default; no payment initiation in the MVP.
- No automatic approval or journal posting in the MVP.
- Human review for low-confidence extraction, material discrepancies, vendor bank-detail changes, and policy ambiguity.
- Idempotent document ingestion and API operations.
- Tenant isolation, least privilege, signed upload/download URLs, file type/size limits, malware scanning, encryption, and retention controls.
- Full audit trail for extraction corrections, match overrides, approvals, journal changes, and reconciliation actions.
- No production financial data in public GitHub, test fixtures, or logs. Use synthetic fixtures for CI.

## Delivery sequence

### AP-1 — Data foundation
Confirm existing schema and API contracts; add migrations, RLS policies, private storage bucket, document metadata, PO/receipt entities, exception and audit tables.

### AP-2 — Invoice intake and extraction
Upload UI, file validation, extraction pipeline, normalized invoice draft, provenance/confidence display, duplicate detection, human correction.

### AP-3 — PO and receipt matching
PO/GRN import and maintenance, two-way/three-way deterministic matching, tolerance configuration, discrepancy register.

### AP-4 — Approval and exception operations
Configurable approval matrix, segregation-of-duties rules, approvals inbox, assignment/escalation, event history.

### AP-5 — Accounting and reconciliation
Draft journal generation, balanced-entry validation, AP aging, PO/invoice/receipt/journal/payment/bank reconciliation reports.

### AP-6 — AI assistant and release hardening
Grounded Q&A and explanations, citations to source records, evaluation suite, security review, CI, deployment, operator documentation.

## Acceptance tests

- Re-uploading the same file does not create a second payable invoice.
- Extracted totals reconcile arithmetically or generate a specific exception.
- A vendor mismatch or absent PO cannot be marked matched automatically.
- Quantity, price, tax, and receipt variances are detected at line level.
- Tolerance boundaries are tested immediately below, at, and above the configured limit.
- A user cannot approve their own invoice when policy prohibits it.
- An invoice cannot proceed through an undefined approval route.
- Draft journals balance exactly and retain traceability to source evidence.
- No journal is posted and no payment is released without an authorized human action.
- Reconciliation reports enumerate matched, unmatched, partially matched, and overridden records.
- Cross-client access attempts are denied by RLS and API authorization.
- All human overrides are attributable and auditable.

## Current implementation constraint

The connected Supabase project reported status INACTIVE during discovery on 2026-12-23. Database schema inspection and live API verification therefore remain blocked until the project is restored. No live schema changes or production financial operations should be attempted before that check succeeds.


## Draft journal preparation — implementation update

The AP accounting preparation layer now includes:

- `ap_account_mappings` for the organisation's accounts-payable control liability account and optional input-tax asset account.
- Owner-only mapping changes, membership-scoped reads, and a composite foreign key that prevents an account mapping from pointing across client or organisation boundaries.
- `prepare_ap_journal_draft(p_bill_id)`, an authenticated, SECURITY INVOKER RPC. It requires an approved bill and approved approval request, an open accounting period covering the invoice date, mapped bill lines, valid active ledger accounts, and reconciled invoice subtotal, tax, and total.
- Draft journal entries are created with debit and credit lines; they are not posted. A unique source index prevents more than one bill-origin journal per bill.
- Tax is calculated from `quantity × unit_price × tax_rate / 100`. If the stored tax rate convention or invoice totals do not reconcile, the RPC stops and requests human review rather than guessing.
- The authenticated `ap-journal-draft` Edge Function exposes account listing, account mapping and draft preparation. The dashboard has corresponding controls and journal preview.

Operational status: migrations applied; Edge Function deployed with JWT verification; dashboard and function source committed to `feature/finance-dashboard-v2`. End-to-end tests using synthetic invoices, including tax-rate conventions, account mapping failures, closed periods, duplicate requests and tenant isolation, remain outstanding. No automatic journal posting or payment execution is enabled.
