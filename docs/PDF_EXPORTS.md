# VSYK payment documents

Members can download payment and transaction histories across groups from History. Open a group and choose Export to get a specific receipt, an instalment statement, or either history for that ticket. The verified checkout dialog also offers the receipt. Admins use Reports for overall collections, expand a group for its breakdown, or open an individual member's payment history. The chit page has a download button and a Receipt link on every month with a payment. Admins can also export from a group's page, download a receipt right after recording a payment, and reopen one from a confirmed staff collection. Existing CSV exports remain available.

Receipts show the instalment amount, dividend, amount paid so far and balance as they stood after that payment, so an older receipt never changes. Agreement and PSO numbers appear only when the office has recorded them on the group. Outstanding in the collections report covers members in running chits and always means today, whatever period is selected.

Weeks run Monday through Sunday in Asia/Kolkata. Current periods run through the time of issue. Payment totals include positive, completed instalments and recorded cash. Transaction history also shows other transaction types and statuses. Cash collections store one editable row per member and cycle. An updated cash receipt reflects the current record, not a historical snapshot of each edit.

## Deployment

Build the backend with npm ci and npm run build. Include report-assets at its root, as in the Dockerfile. Supply REPORT_SIGNATURE_BASE64 and REPORT_SEAL_BASE64 as backend secrets containing base64 encoded PNGs, each under 100 KB, or mount private-reports/signature.png and seal.png under the backend root. Ready-to-paste values are in private-reports/for-northflank.txt, which Git and Docker ignore. Never put them in Expo configuration or the repository. Without them, documents are still issued, marked as computer-generated. The PDF uses transparent ink masks made from the original signature and seal. Only the final page of each document carries these marks. They provide no digital certificate or tamper detection.

The report endpoints reuse the existing authenticated Supabase and backend settings. They require the existing payment ledger schema through migration 042 and the customer identity columns used by member authentication. No new migration is needed. Deploy the backend before releasing the updated Expo app.

## Checks

Run from Backend with Node 22 or later supported by the project.

```sh
npm run build
node --test tests/reports.cjs
mkdir -p /tmp/vsyk-samples
SAMPLE_DIR=/tmp/vsyk-samples node --test tests/reports.cjs
```

The tests use local HTTP fixtures. The optional sample run requires the signature and creates preview PDFs with fictional records and DEMO references. Keep these previews private. Before release, verify a real test account on Android and iOS can save the PDF from the share sheet and check the amounts against its ledger.
