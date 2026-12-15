import csv
import json
from collections import defaultdict
from contextlib import closing

import pytest

from pipeline.risk_scorer import identity, score_dataset
from pipeline.sqlite_views_test_support import ROOT, open_views

COMPARE = (
    "reconciliation_id", "occurrence_index", "client_gstin", "vendor_gstin", "invoice_number",
    "invoice_id", "gstr2b_id", "flag_type", "mismatch_type", "risk_label", "dup_count", "itc_at_risk",
    "taxable_diff", "tax_diff", "itc_variance", "is_credit_adjustment", "pr_adjustment_itc", "b_adjustment_itc",
    "document_section", "original_gstr2b_id", "adjustment_itc_paise",
)


def assert_sql_parity(purchase, statement):
    expected = {r.reconciliation_id: r for r in score_dataset(purchase, statement)}
    with closing(open_views(purchase, statement)) as db:
        actual = db.execute("SELECT * FROM reconciliation_matches").fetchall()
        assert len(actual) == len(expected)
        assert len({r["reconciliation_id"] for r in actual}) == len(actual)
        for row in actual:
            result = expected[row["reconciliation_id"]]
            for field in COMPARE:
                value = getattr(result, field)
                if field == "b_adjustment_itc" and isinstance(value, str):
                    assert row[field] == pytest.approx(float(value), abs=1e-7), (field, result)
                elif isinstance(value, float):
                    # SQLite stores REAL. BigQuery NUMERIC and Python Decimal
                    # perform the comparison before rounding for display.
                    assert row[field] == pytest.approx(value, abs=1e-7), (field, result)
                else:
                    assert row[field] == value, (field, result)
        assert {r["reconciliation_id"] for r in db.execute("SELECT reconciliation_id FROM reconciliation_risk_ranked")} == {
            r.reconciliation_id for r in expected.values() if r.risk_label is not None
        }
        quality = {r["reconciliation_id"]: (r["flag_type"], r["validation_error"], r["source"])
                   for r in db.execute("SELECT * FROM data_quality_flags")}
        assert quality == {r.reconciliation_id: (r.flag_type, r.validation_error, r.gstin_source)
                           for r in expected.values() if r.flag_type}
        risk_total = db.execute("SELECT SUM(total_itc_at_risk) FROM reconciliation_summary_by_client").fetchone()[0]
        assert (risk_total or 0) == pytest.approx(sum(r.itc_at_risk for r in expected.values()))
        adjustment_count = db.execute("SELECT SUM(credit_adjustment_count) FROM reconciliation_summary_by_client").fetchone()[0]
        assert (adjustment_count or 0) == sum(r.is_credit_adjustment for r in expected.values())
    return len(actual)


def read_csv(name):
    with (ROOT / "data" / name).open(newline="", encoding="utf-8-sig") as csv_file:
        return list(csv.DictReader(csv_file))


@pytest.mark.parametrize("with_recipient_fixture", [False, True], ids=["legacy", "recipient-fixture"])
def test_500_row_dataset_sql_parity(with_recipient_fixture):
    purchase = read_csv("purchase_register_500.csv")
    statement = read_csv("gstr2b_500.csv")
    if with_recipient_fixture:
        recipients = defaultdict(set)
        for row in purchase:
            client, vendor, invoice = identity(row, "client_gstin")
            recipients[vendor, invoice].add(client)
        for row in statement:
            _, vendor, invoice = identity(row, "recipient_gstin")
            # Synthetic test enrichment only. Historical live data needs
            # recipient identity from authoritative upload metadata.
            keys = recipients[vendor, invoice]
            assert len(keys) <= 1
            row["recipient_gstin"] = next(iter(keys), "07AAAAA0000A1Z5")
    count = assert_sql_parity(purchase, statement)
    print(f"SQLite parity: PR={len(purchase)} 2B={len(statement)} output={count} recipient_fixture={with_recipient_fixture}")


def test_canonical_views_provide_api_columns():
    contract_file = ROOT / "server" / "config" / "view-contract.json"
    contract = json.loads(contract_file.read_text(encoding="utf-8"))
    with closing(open_views([], [])) as db:
        for view, required in contract.items():
            actual = {row["name"] for row in db.execute("SELECT * FROM pragma_table_info(?)", (view,))}
            assert set(required) <= actual, (view, sorted(set(required) - actual))
            print(f"{view}: {len(required)} API columns present")


def test_f027_malformed_pr_date_unknown_period_sql_parity():
    from pipeline.test_phase2_cases import b2b, pr
    purchase = [pr(invoice_date="31-03-2026")]
    statement = [b2b(filing_period="2026-03")]
    results = score_dataset(purchase, statement)
    assert len(results) == 1
    assert (results[0].mismatch_type, results[0].flag_type, results[0].risk_label, results[0].itc_at_risk) == (
        None, "UNKNOWN_PERIOD", None, 0.0
    )
    assert_sql_parity(purchase, statement)


def test_f028_credit_sign_contradictions_and_mismatch_sql_parity():
    from pipeline.test_phase2_cases import b2b, pr
    # E10: negative taxable + positive ITC on same row -> UNKNOWN_AMOUNT
    mixed_pr_1 = score_dataset([pr(taxable_value=-1000, total_itc_claimed=180)], [])
    assert (mixed_pr_1[0].mismatch_type, mixed_pr_1[0].flag_type, mixed_pr_1[0].is_credit_adjustment) == (
        None, "UNKNOWN_AMOUNT", False
    )
    assert_sql_parity([pr(taxable_value=-1000, total_itc_claimed=180)], [])

    # E27: positive taxable + negative tax/ITC on same row -> UNKNOWN_AMOUNT
    mixed_pr_2 = score_dataset([pr(taxable_value=1000, total_itc_claimed=-10)], [])
    assert (mixed_pr_2[0].mismatch_type, mixed_pr_2[0].flag_type, mixed_pr_2[0].is_credit_adjustment) == (
        None, "UNKNOWN_AMOUNT", False
    )
    assert_sql_parity([pr(taxable_value=1000, total_itc_claimed=-10)], [])

    # E11: negative PR credit note paired with positive GSTR-2B invoice -> AMOUNT_MISMATCH (not hidden as credit)
    opp_pr = [pr(taxable_value=-1000, total_itc_claimed=-180)]
    opp_b = [b2b(taxable_value=1000, itc_available=180)]
    opp = score_dataset(opp_pr, opp_b)
    assert (opp[0].mismatch_type, opp[0].flag_type, opp[0].risk_label, opp[0].is_credit_adjustment, opp[0].itc_at_risk) == (
        "AMOUNT_MISMATCH", None, "MEDIUM", False, 0.0
    )
    assert_sql_parity(opp_pr, opp_b)

    # Small opposite-sign pair inside tolerance (e.g. -40 vs +40) must still raise AMOUNT_MISMATCH
    small_opp = score_dataset([pr(taxable_value=-40, total_itc_claimed=-10)], [b2b(taxable_value=40, itc_available=10)])
    assert small_opp[0].mismatch_type == "AMOUNT_MISMATCH"
    assert_sql_parity([pr(taxable_value=-40, total_itc_claimed=-10)], [b2b(taxable_value=40, itc_available=10)])

    # Matched negative credit notes on both sides remain valid credit adjustments
    matched_credit = score_dataset([pr(taxable_value=-1000, total_itc_claimed=-180)], [b2b(taxable_value=-1000, itc_available=-180)])
    assert (matched_credit[0].mismatch_type, matched_credit[0].flag_type, matched_credit[0].is_credit_adjustment) == (
        None, None, True
    )
    assert_sql_parity([pr(taxable_value=-1000, total_itc_claimed=-180)], [b2b(taxable_value=-1000, itc_available=-180)])


def test_f029_unknown_amount_occurrence_does_not_suppress_valid_clean_match():
    from pipeline.test_phase2_cases import b2b, pr
    purchase = [
        pr(invoice_id="p-unknown", source_row_number=1, taxable_value=None, total_itc_claimed=None),
        pr(invoice_id="p-valid", source_row_number=2, taxable_value=1000, total_itc_claimed=180),
    ]
    statement = [b2b(gstr2b_id="b1", source_row_number=1, taxable_value=1000, itc_available=180)]
    results = {r.invoice_id: r for r in score_dataset(purchase, statement)}
    assert (results["p-valid"].mismatch_type, results["p-valid"].risk_label, results["p-valid"].itc_at_risk) == (
        "CLEAN_MATCH", "NONE", 0.0
    )
    assert (results["p-unknown"].flag_type, results["p-unknown"].mismatch_type) == ("UNKNOWN_AMOUNT", None)
    assert_sql_parity(purchase, statement)
