from copy import deepcopy
from decimal import Decimal
import json

import pytest

from pipeline.ingest_gstr2b import ingest_json
from pipeline.risk_scorer import score_dataset
from pipeline.test_sql_parity import ROOT, assert_sql_parity

FIXTURE = ROOT / "tests/fixtures/gstr2b/amendments-synthetic.json"


def fixture():
    return json.loads(FIXTURE.read_text(encoding="utf-8"))


def load(data):
    summary = {}
    clean, flagged = ingest_json(data, summary=summary)
    rows = [{**row, "gstr2b_id": f"synthetic:{row['source_row_number']}"} for row in [*clean, *flagged]]
    return rows, summary


def evaluate(rows, purchase=()):
    assert_sql_parity(purchase, rows)
    return {result.gstr2b_id: result for result in score_dataset(purchase, rows)}


@pytest.mark.parametrize("before", [True, False], ids=["amendment-first", "original-first"])
def test_supersede_b2ba_and_cdnra_with_audit_links(before):
    rows, summary = load(fixture())
    ids = {row["invoice_number"]: row["gstr2b_id"] for row in rows}
    invoice_ids = {row.get("document_section", "B2B"): row["gstr2b_id"]
                   for row in rows if row["invoice_number"] == "TARGET"}
    rows.sort(key=lambda row: (row.get("document_section") in ("B2BA", "CDNRA")) != before)
    pr = dict(invoice_id="synthetic-purchase", client_gstin="29AAAAA0000A1Z5", vendor_gstin="07AAAAA0000A1Z5",
              invoice_number="TARGET", invoice_date="2026-03-10", taxable_value="2200.10", total_itc_claimed="396.02")
    results = evaluate(rows, [pr])
    assert set(results).isdisjoint((invoice_ids["B2B"], ids["CN-A"]))
    assert results[invoice_ids["B2BA"]].original_gstr2b_id == invoice_ids["B2B"]
    assert results[invoice_ids["B2BA"]].mismatch_type == "CLEAN_MATCH"
    assert results[ids["CN-A-REVISED"]].original_gstr2b_id == ids["CN-A"]
    assert summary["unsupported_sections"] == {}
    assert summary["sections"]["B2BA"]["quarantined_rows"] == 0
    assert summary["sections"]["CDNR"]["quarantined_rows"] == 1
    print("Superseded invoice and note with source links, mixed sections accounted for.")


def test_credit_sign_and_exact_paise():
    rows, _ = load(fixture())
    results = evaluate(rows)
    credit = next(row for row in results.values() if row.invoice_number == "CN-A-REVISED")
    debit = next(row for row in results.values() if row.invoice_number == "DN-A")
    assert [(row.adjustment_itc_paise, Decimal(row.b_adjustment_itc), row.itc_at_risk, row.mismatch_type)
            for row in (credit, debit)] == [(-362, Decimal("-3.62"), 0, None), (541, Decimal("5.41"), 0, None)]
    print("Signed exact note movements (paise):", credit.adjustment_itc_paise, debit.adjustment_itc_paise)


@pytest.mark.parametrize(("section", "update", "reason"), [
    ("B2BA", {"oinum": "UNKNOWN"}, "missing or ambiguous"),
    ("B2BA", {"fp": "042026"}, "contradicts the statement period"),
    ("B2BA", {"inum": "RENAMED"}, "books allocation"),
    ("CDNR", {"iamt": "396.03"}, "exceeds the allocated invoice"),
    ("CDNR", {"fp": "042026"}, "contradicts the statement period"),
    ("CDNR", {"original_invoice_date": "2026-02-10"}, "allocation not found"),
    ("CDNR", {"ntdt": "31/02/2026"}, "Invalid note detail"),
    ("CDNR", {"ntty": "X"}, "Invalid note detail"),
    ("CDNR", {"iamt": "-1.82"}, "Invalid unsigned adjustment"),
    ("CDNR", {"iamt": "1.821"}, "Invalid unsigned adjustment"),
    ("CDNR", {"iamt": "1.82", "itc_available": "1.81"}, "contradicts"),
    ("CDNR", {"itc_avl": "N"}, "ineligible or contradictory"),
    ("CDNRA", {"ontnum": "UNKNOWN"}, "missing or ambiguous"),
    ("CDNRA", {"ntty": "D"}, "changes its type"),
])
def test_quarantine_reason_and_scope(section, update, reason):
    data = fixture()
    if section == "CDNR":
        del data["cdnra"]
    data[section.lower()][0]["inv" if section == "B2BA" else "nt"][0].update(update)
    rows, summary = load(data)
    results = evaluate(rows)
    flagged = [result for result in results.values() if result.document_section == section
               and result.flag_type == "QUARANTINED_ADJUSTMENT"]
    assert any(reason in row.validation_error for row in flagged)
    assert all(row.adjustment_itc_paise is None and row.itc_at_risk == 0 for row in flagged)
    assert summary["sections"][section]["quarantined_rows"] == len(flagged)


@pytest.mark.parametrize("kind", ["duplicate", "duplicate-other-date", "over-reversal", "cross-recipient", "cross-period"])
def test_unusable_originals_and_aggregate_credits(kind):
    data = fixture()
    del data["cdnra"]
    notes = data["cdnr"][0]["nt"]
    base = notes[0]
    if kind == "duplicate":
        notes.append(deepcopy(base))
    if kind == "duplicate-other-date":
        notes.append({**base, "ntdt": "2026-03-15"})
    if kind == "over-reversal":
        base["iamt"] = "198.01"
        notes.append({**base, "ntnum": "SECOND-CREDIT", "iamt": "198.02"})
    rows, _ = load(data)
    if kind in ("cross-recipient", "cross-period"):
        # Same invoice/party, unavailable in the note's exact scope.
        for row in rows:
            if row["invoice_number"] == "TARGET":
                field, value = (("filing_period", "2026-02") if kind == "cross-period"
                                else ("recipient_gstin", "29BBBBB1111B2Z6"))
                row[field] = value
    results = evaluate(rows)
    expected = {"duplicate": "Duplicate note", "duplicate-other-date": "Duplicate note", "over-reversal": "exceeds the allocated invoice",
                "cross-recipient": "allocation not found", "cross-period": "allocation not found"}
    credit = [row for row in results.values() if row.invoice_number in ("CN-A", "SECOND-CREDIT")]
    assert len(credit) == (2 if kind in ("duplicate", "duplicate-other-date", "over-reversal") else 1)
    assert all(expected[kind] in row.validation_error and row.adjustment_itc_paise is None for row in credit)


@pytest.mark.parametrize("root", [(), ("data",), ("docdata",), ("data", "docdata")])
def test_profile_all_json_roots_and_unsupported_sections(root):
    data = fixture()
    data["isd"] = [{"ctin": "07AAAAA0000A1Z5", "docnum": "SKIPPED"}]
    for level in reversed(root):
        data = {level: data}
    rows, summary = load(data)
    assert len(rows) == 6
    assert summary["unsupported_sections"] == {"ISD": 1}
    assert len(evaluate(rows)) == 4
