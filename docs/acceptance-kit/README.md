# FinAgent Office Acceptance Kit (Synthetic)

Deterministic synthetic fixtures for exercising the office acceptance workflow on a clean Windows office host (`29AAAAA0000A1Z5`, filing period `2026-03`).

> [!IMPORTANT]
> All GSTINs, trade names, invoice numbers, and amounts in this directory are synthetic. `.gitattributes` marks `docs/acceptance-kit/* -text` to preserve exact LF bytes; if a prior checkout converted files with `core.autocrlf=true`, re-checkout or normalize line endings before verifying `SHA256SUMS.txt`.

## Files

| File | Role in acceptance workflow |
|---|---|
| `tally-purchase-vouchers.xml` | Synthetic single-month TallyPrime `Purchase` voucher XML (`2026-03`): 2 accepted vouchers (`INV-ACC-001` IGST clean match, `INV-ACC-002` CGST/SGST amount mismatch) + 1 excluded optional voucher (`INV-ACC-OPT`, `ISOPTIONAL=Yes`). |
| `purchase-register.csv` | Equivalent 2-row synthetic Purchase Register CSV (no excluded rows) for clean `reconciled` coverage checks or mapped CSV fallback. |
| `gstr2b-initial.json` | Initial synthetic GSTR-2B (`B2B` only, `032026`): `INV-ACC-001` matches (`₹10,000` + `₹1,800` IGST); `INV-ACC-002` reports lower taxable value (`₹15,000` + `₹1,350` CGST + `₹1,350` SGST) to produce `AMOUNT_MISMATCH`. |
| `gstr2b-replacement.json` | Replacement synthetic GSTR-2B (`032026`): updates `INV-ACC-002` to `₹20,000` + `₹1,800` CGST + `₹1,800` SGST (`CLEAN_MATCH`), flagging the prior signed pack (`source_coverage: "changed"`) and advancing case evidence from v1 to v2 for the stale-approval `409` check. |
| `gstr2b-partial-cdnr.json` | Synthetic GSTR-2B containing `b2b` plus an unsupported `cdnr` credit note (`CN-ACC-001`) to trigger `Unsupported section CDNR: 1 rows skipped` and `partial` period coverage. |
| `expected-results.md` | Raw observed outputs from running the real Express + SQLite + Python importers and scorer on these fixtures. |
| `SHA256SUMS.txt` | SHA-256 manifest for every fixture and doc in `docs/acceptance-kit/`. |

## Verify Kit Integrity

From the repository root (or the staged copy on PC-1/PC-2):

```powershell
Get-Content docs\acceptance-kit\SHA256SUMS.txt | ForEach-Object {
  $expected, $file = $_ -split '\s+', 2
  $actual = (Get-FileHash -Algorithm SHA256 (Join-Path 'docs\acceptance-kit' $file)).Hash
  if ($actual -ine $expected) { throw "Hash mismatch for $file" }
}
"All acceptance-kit SHA-256 digests match."
```
