from pathlib import Path
import json
import openpyxl
import pytest

from pipeline.ingest_gstr2b import ingest_excel, ingest_json
from pipeline.risk_scorer import score_dataset
from pipeline.test_sql_parity import ROOT, assert_sql_parity

FIXTURES_DIR = ROOT / "tests/fixtures/gstr2b"

CASES = [
    ("adv_01_amendment_before_original.json", {"expected_quarantined": 0, "expected_paise": [], "superseded_key": "INV-ADV-01"}),
    ("adv_02_competing_amendments.json", {"expected_quarantined": 2, "expected_paise": [], "reason": "missing or ambiguous"}),
    ("adv_03_amendment_unknown_original.json", {"expected_quarantined": 1, "expected_paise": [], "reason": "missing or ambiguous"}),
    ("adv_04_credit_exceeds_invoice.json", {"expected_quarantined": 1, "expected_paise": [], "reason": "exceeds the allocated invoice"}),
    ("adv_05_credit_different_period.json", {"expected_quarantined": 1, "expected_paise": [], "reason": "contradicts the statement period"}),
    ("adv_06_duplicate_note_diff_dates.json", {"expected_quarantined": 2, "expected_paise": [], "reason": "Duplicate note"}),
    ("adv_07_note_two_invoices.json", {"expected_quarantined": 1, "expected_paise": [], "reason": "allocation not found"}),
    ("adv_08_malformed_paise_exponent.json", {"expected_quarantined": 1, "expected_paise": [-10000], "reason": "Invalid unsigned adjustment"}),
    ("adv_09_negative_zero.json", {"expected_quarantined": 0, "expected_paise": [0], "reason": None}),
    ("adv_10_very_large_amounts.json", {"expected_quarantined": 1, "expected_paise": [], "reason": "Invalid unsigned adjustment"}),
    ("adv_11_hostile_note_numbers.json", {"expected_quarantined": 0, "expected_paise": [-1800], "reason": None}),
]


@pytest.mark.parametrize(("filename", "spec"), CASES, ids=[c[0] for c in CASES])
def test_adversarial_gstr2b_adjustments_parity(filename, spec):
    data = json.loads((FIXTURES_DIR / filename).read_text(encoding="utf-8"))
    assert data["synthetic"] is True and data["reviewed"] is False
    summary = {}
    clean, flagged = ingest_json(data, summary=summary)
    rows = [{**row, "gstr2b_id": f"adv:{row['source_row_number']}"} for row in [*clean, *flagged]]
    assert_sql_parity([], rows)
    results = score_dataset([], rows)
    quarantined = [r for r in results if r.flag_type == "QUARANTINED_ADJUSTMENT"]
    assert len(quarantined) == spec["expected_quarantined"]
    if spec.get("reason"):
        assert any(spec["reason"] in (r.validation_error or "") for r in quarantined)
    paise_values = sorted(r.adjustment_itc_paise for r in results if r.adjustment_itc_paise is not None)
    assert paise_values == spec["expected_paise"]
    if spec.get("superseded_key"):
        active = [r for r in results if r.invoice_number == spec["superseded_key"]]
        assert len(active) == 1 and active[0].original_gstr2b_id is not None


def test_excel_adjustment_worksheets_are_skipped_and_match_sql_parity(tmp_path):
    wb = openpyxl.Workbook()
    ws_b2b = wb.active
    ws_b2b.title = "B2B"
    ws_b2b.append(["GSTIN of supplier", "Trade/Legal name", "Invoice number", "Invoice Date", "Taxable Value", "Integrated Tax", "Central Tax", "State/UT Tax", "ITC Availability"])
    ws_b2b.append(["07AAAAA0000A1Z5", "Synthetic Co", "XLS-1", "10/03/2026", 1000, 180, 0, 0, "Y"])
    ws_b2ba = wb.create_sheet("B2BA")
    ws_b2ba.append(["GSTIN of supplier", "Original invoice number", "Invoice number", "Taxable Value"])
    ws_b2ba.append(["07AAAAA0000A1Z5", "XLS-1", "XLS-1", 1200])
    ws_cdnr = wb.create_sheet("CDNR")
    ws_cdnr.append(["GSTIN of supplier", "Note number", "Note type", "Taxable Value"])
    ws_cdnr.append(["07AAAAA0000A1Z5", "CN-XLS-1", "C", 100])
    path = tmp_path / "synthetic-adjustments.xlsx"
    wb.save(path)

    summary = {}
    clean, flagged = ingest_excel(str(path), filing_period="2026-03", summary=summary)
    assert summary["unsupported_sections"] == {"B2BA": 1, "CDNR": 1}
    assert sum(summary["unsupported_sections"].values()) == 2
    rows = [{**row, "recipient_gstin": "29AAAAA0000A1Z5", "gstr2b_id": f"xls:{row['source_row_number']}"} for row in [*clean, *flagged]]
    assert_sql_parity([], rows)
