"""Worker entry point for bounded workbook ingestion and local reconciliation."""

from contextlib import redirect_stdout
from dataclasses import asdict
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from pipeline.ingest_gstr2b import ingest_excel, ingest_json
from pipeline.ingest_purchase_register import read_workbook_table
from pipeline.risk_scorer import score_dataset


def reconcile_records(data):
    purchase = {row.get("invoice_id"): row for row in data["pr"]}
    statements = {row.get("gstr2b_id"): row for row in data["gstr2b"]}
    output = []
    for row in score_dataset(data["pr"], data["gstr2b"]):
        pr = purchase.get(row.invoice_id, {}) if row.invoice_id else {}
        statement = statements.get(row.gstr2b_id, {}) if row.gstr2b_id else {}
        fields = {f"{prefix}_{field}": source.get(field) for prefix, source in (("pr", pr), ("b", statement))
                  for field in ("invoice_date", "taxable_value", "cgst", "sgst", "igst")}
        output.append(asdict(row) | fields | {
            "vendor_name": pr.get("vendor_name") or statement.get("vendor_name"),
            "pr_total_itc_claimed": pr.get("total_itc_claimed"), "b_itc_available": statement.get("itc_available"),
            "filing_period": statement.get("filing_period"),
        })
    return output


def run(action, filename):
    if action == "workbook":
        return read_workbook_table(filename)
    if action == "tally":
        from pipeline.ingest_tally import read_tally_purchase_table
        return read_tally_purchase_table(filename)
    if action == "gstr2b":
        summary = {}
        reader = ingest_json if filename.lower().endswith(".json") else ingest_excel
        records, flags = reader(filename, summary=summary)
        return {"records": records, "flagged_records": flags, "section_summary": summary, "issues": [
            {"row": row["source_row_number"], "invoice_number": row["invoice_number"],
             "field": {"INVALID_ITC": "itc_available", "QUARANTINED_ADJUSTMENT": "document_section"}.get(row["flag_type"], "vendor_gstin"),
             "problem": row["flag_detail"]} for row in flags
        ]}
    if action == "reconcile":
        with open(filename, encoding="utf-8") as stream:
            return reconcile_records(json.load(stream))
    if action == "reconcile-batch":
        with open(filename, encoding="utf-8") as stream:
            jobs = json.load(stream)
        return {job["id"]: reconcile_records(job) for job in jobs}
    raise ValueError("Unknown worker action.")


def main():
    try:
        with redirect_stdout(sys.stderr):
            result = run(*sys.argv[1:])
        print(json.dumps({"data": result}, ensure_ascii=True, allow_nan=False))
    except ImportError:
        print(json.dumps({"error": "Required Python workbook dependency is unavailable.", "unavailable": True}))
    except (OSError, ValueError, TypeError, KeyError, IndexError, AttributeError, OverflowError):
        error = sys.exc_info()[1]
        print(json.dumps({"error": str(error)}))


if __name__ == "__main__":
    main()
