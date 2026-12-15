#!/usr/bin/env python3
"""Load synthetic PR and GSTR-2B CSVs into empty tables of a staging dataset."""

import argparse
import csv
import re
from pathlib import Path
from tempfile import TemporaryDirectory

try:
    from .gstr2b_adjustments import FIELDS
except ImportError:
    from gstr2b_adjustments import FIELDS


PR_FIELDS = (
    ("invoice_id", "STRING"), ("vendor_gstin", "STRING"), ("vendor_name", "STRING"),
    ("invoice_date", "DATE"), ("invoice_number", "STRING"), ("taxable_value", "NUMERIC"),
    ("cgst", "NUMERIC"), ("sgst", "NUMERIC"), ("igst", "NUMERIC"),
    ("total_itc_claimed", "NUMERIC"), ("client_gstin", "STRING"), ("source_row_number", "INT64"),
)
B_FIELDS = (
    ("gstr2b_id", "STRING"), ("vendor_gstin", "STRING"), ("invoice_number", "STRING"),
    ("invoice_date", "DATE"), ("taxable_value", "NUMERIC"), ("cgst", "NUMERIC"),
    ("sgst", "NUMERIC"), ("igst", "NUMERIC"), ("itc_available", "NUMERIC"),
    ("filing_period", "STRING"), ("recipient_gstin", "STRING"), ("source_row_number", "INT64"),
    *((field, "DATE" if field.endswith("_date") else "INT64" if field == "itc_paise" else "STRING")
      for field in FIELDS),
)


def normalized_rows(path, fields):
    accepted_missing = {"source_row_number", "recipient_gstin", *FIELDS}
    names = [column for column, _ in fields]
    with path.open(newline="", encoding="utf-8-sig") as handle:
        reader = csv.DictReader(handle)
        header = reader.fieldnames or []
        if len(set(header)) != len(header) or set(header) - set(names) or set(names) - set(header) - accepted_missing:
            raise ValueError(f"{path} does not match the expected CSV header.")
        for ordinal, row in enumerate(reader, 1):
            if None in row or any(value is None for value in row.values()):
                raise ValueError(f"{path} contains a malformed CSV record at row {ordinal + 1}.")
            row["source_row_number"] = row.get("source_row_number") or str(ordinal)
            yield [row.get(name, "") for name in names]


def validate_inputs(dataset, inputs, allow_demo_target=False):
    if not re.fullmatch(r"[A-Za-z0-9_]+", dataset) or (not allow_demo_target and dataset.lower() == "gst_notices"):
        raise ValueError("Specify a separate staging dataset. The gst_notices dataset is excluded.")
    for file, table, fields in inputs:
        count = sum(1 for _ in normalized_rows(file, fields))
        print(f"{table}: {count} CSV rows validated.")



def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", required=True)
    parser.add_argument("--dataset", required=True)
    parser.add_argument("--pr", required=True, type=Path)
    parser.add_argument("--gstr2b", required=True, type=Path)
    parser.add_argument("--apply", action="store_true", help="Submit load jobs to the empty staging tables.")
    parser.add_argument("--allow-demo-target", action="store_true", help="Allow loading into the synthetic demo gst_notices dataset.")
    args = parser.parse_args()
    inputs = [
        (args.pr, "purchase_register_raw", PR_FIELDS),
        (args.gstr2b, "gstr2b_raw", B_FIELDS),
    ]
    try:
        validate_inputs(args.dataset, inputs, allow_demo_target=args.allow_demo_target)
    except (OSError, ValueError) as error:
        parser.error(str(error))

    if not args.apply:
        print("Validated both CSV files. No load jobs submitted.")
        return

    from google.cloud import bigquery

    client = bigquery.Client(project=args.project)
    for file, table, fields in inputs:
        config = bigquery.LoadJobConfig(
            schema=[bigquery.SchemaField(name, kind) for name, kind in fields],
            skip_leading_rows=1,
            source_format=bigquery.SourceFormat.CSV,
            write_disposition=bigquery.WriteDisposition.WRITE_EMPTY,
        )
        with TemporaryDirectory(prefix="decisionforge-loader-") as scratch:
            migrated = Path(scratch) / "staging.csv"
            with migrated.open("w", newline="", encoding="utf-8") as handle:
                writer = csv.writer(handle)
                writer.writerow([name for name, _ in fields])
                writer.writerows(normalized_rows(file, fields))
            with migrated.open("rb") as handle:
                job = client.load_table_from_file(handle, f"{args.project}.{args.dataset}.{table}", job_config=config)
                job.result()
        print(f"{table}: loaded {job.output_rows} rows into staging.")


if __name__ == "__main__":
    main()
