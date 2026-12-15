from pathlib import Path

import pytest

from pipeline.ingest_tally import read_tally_purchase_table


FIXTURE = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "tally-purchase-register.xml"


def test_tally_accounting_export_reports_amounts_and_exclusions(tmp_path):
    parsed = read_tally_purchase_table(FIXTURE)
    assert parsed["rows"] == [["INV-1", "07AAAAA0000A1Z5", "Fixture & Supply Ltd", "2026-03-10",
                               "1000.00", "0.00", "0.00", "180.00"]]
    assert parsed["source_rows"] == [1]
    assert parsed["source_ids"] == ["tally:26cc5321-772c-43f1-9bdc-a52dd80d18ad-0000003f"]
    assert parsed["tally_source"]["filing_period"] == "2026-03"
    assert parsed["tally_source"]["totals"]["igst"] == "180.00"
    assert parsed["tally_source"]["issues"][0]["row"] == 2
    assert "Item-wise" in parsed["tally_source"]["issues"][0]["problem"]
    utf16 = tmp_path / "unicode.xml"
    utf16.write_text(FIXTURE.read_text().replace("UTF-8", "UTF-16"), encoding="utf-16")
    assert read_tally_purchase_table(utf16) == parsed


@pytest.mark.parametrize(("source", "edited", "reason"), [
    ("<REFERENCE>INV-1</REFERENCE>", "", "supplier invoice reference"),
    ("<REFERENCEDATE>20260310</REFERENCEDATE>", "<REFERENCEDATE>20260231</REFERENCEDATE>", "date is invalid"),
    ("<AMOUNT>1180.00</AMOUNT>", "<AMOUNT>1179.99</AMOUNT>", "Supplier credit differs"),
    ("<ASSESSABLEVALUE>1000.00</ASSESSABLEVALUE>", "", "explicit taxable value"),
    ("00000040", "0000003f", "unique Tally voucher GUID"),
    ("<GSTDUTYHEAD>Integrated Tax</GSTDUTYHEAD>", "<GSTDUTYHEAD>State Tax</GSTDUTYHEAD>", "inconsistent"),
])
def test_tally_never_commits_ambiguous_vouchers(tmp_path, source, edited, reason):
    file = tmp_path / "bad.xml"
    file.write_text(FIXTURE.read_text().replace(source, edited), encoding="utf-8")
    result = read_tally_purchase_table(file)
    assert result["rows"] == []
    assert result["tally_source"]["skipped"] == 2
    assert reason in result["tally_source"]["issues"][0]["problem"]


def test_tally_rejects_dtds_and_mixed_companies(tmp_path):
    file = tmp_path / "bad.xml"
    file.write_text('<!DOCTYPE ENVELOPE [<!ENTITY a "fixture">]><ENVELOPE><BODY>&a;</BODY></ENVELOPE>', encoding="utf-8")
    with pytest.raises(ValueError, match="DTDs"):
        read_tally_purchase_table(file)
    xml = FIXTURE.read_text().replace("29BBBBB1111B2Z6", "27AAAAA0000A1Z5", 1)
    file.write_text(xml, encoding="utf-8")
    with pytest.raises(ValueError, match="exactly one valid company GSTIN"):
        read_tally_purchase_table(file)


def test_tally_keeps_supplier_date_separate_from_booking_period_and_splits_local_tax(tmp_path):
    file = tmp_path / "local-tax.xml"
    combined = '<LEDGERNAME>Input IGST</LEDGERNAME><GSTDUTYHEAD>Integrated Tax</GSTDUTYHEAD><AMOUNT>-180.00</AMOUNT>'
    local = ('<LEDGERNAME>Input CGST</LEDGERNAME><AMOUNT>-90.00</AMOUNT></ALLLEDGERENTRIES.LIST>'
             '<ALLLEDGERENTRIES.LIST><LEDGERNAME>Input SGST</LEDGERNAME><AMOUNT>-90.00</AMOUNT>')
    xml = FIXTURE.read_text().replace(combined, local).replace("20260310", "20260227", 1)
    file.write_text(xml, encoding="utf-8")
    result = read_tally_purchase_table(file)
    assert result["rows"][0][3:] == ["2026-02-27", "1000.00", "90.00", "90.00", "0.00"]
    assert result["tally_source"]["filing_period"] == "2026-03"
