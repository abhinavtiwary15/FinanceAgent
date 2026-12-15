#!/usr/bin/env python3
"""
pipeline/ingest_gstr2b.py
=========================
Real GSTR-2B ingestion module.

Accepts EITHER a GSTR-2B JSON export or a GSTR-2B Excel (.xlsx) export from the
GST portal and normalises both into the gstr2b_raw schema used by the rest of
the pipeline:

    vendor_gstin    : str   – 15-char GSTIN of the supplier
    vendor_name     : str | None – trade name (if present in source)
    invoice_number  : str   – supplier invoice number
    invoice_date    : str   – YYYY-MM-DD (normalised from DD/MM/YYYY portal format)
    taxable_value   : float
    cgst            : float
    sgst            : float
    igst            : float
    itc_available   : float – total ITC (cgst+sgst+igst when flag is Y/Yes/1/True)
    filing_period   : str   – YYYY-MM

Scope (v1)
----------
B2B and the documented same-period adjustment JSON profile are parsed.
Other sections and adjustment worksheets are disclosed as skipped.

Architectural note
------------------
GSTIN validation is performed via the existing validate_gstin() from
pipeline/validators.py — the same function used by risk_scorer.py and
generate_synthetic_data.py. Invalid-GSTIN rows are flagged in a separate
data_quality_flags list, NOT dropped and NOT mixed into financial reconciliation
output. This mirrors the existing data_quality_flags architectural separation.

Windows console safety
----------------------
sys.stdout and sys.stderr are reconfigured to UTF-8 at import time, matching
the pattern already established in generate_explanation.py and
generate_communication.py. Trade names may contain non-ASCII characters and
this script runs in the same Windows/cp1252 environment that crashed during
earlier T3 testing.
"""

from __future__ import annotations

import io
import json
import os
import sys

# ── UTF-8 console output (must be before any print) ─────────────────────────
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8")

import logging
import re
from datetime import date, datetime
from math import isfinite
from decimal import Decimal
from typing import Optional

# ── Validator import — supports both script and module usage ─────────────────
_THIS_DIR = os.path.dirname(os.path.abspath(__file__))
_PROJ_DIR = os.path.dirname(_THIS_DIR)
if _PROJ_DIR not in sys.path:
    sys.path.insert(0, _PROJ_DIR)
try:
    from pipeline.validators import validate_gstin
    from pipeline.gstr2b_adjustments import SECTIONS, paise, resolve_adjustments, rupees
except ImportError:
    from validators import validate_gstin  # type: ignore[no-redef]

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s - %(levelname)s - %(message)s",
)
logger = logging.getLogger(__name__)

# ── Types ────────────────────────────────────────────────────────────────────
Gstr2bRow = dict  # keys match the gstr2b_raw schema above


# ═══════════════════════════════════════════════════════════════════════════════
# Internal helpers
# ═══════════════════════════════════════════════════════════════════════════════

def _normalise_date(raw: str | None) -> str | None:
    """
    Convert the GST portal's DD/MM/YYYY date format to YYYY-MM-DD.
    Passes through anything that already looks like YYYY-MM-DD unchanged.
    Returns None if raw is None or unparseable.
    """
    if not raw:
        return None
    raw = str(raw).strip()
    for fmt in ("%d/%m/%Y", "%Y-%m-%d", "%d-%m-%Y", "%d/%m/%y"):
        try:
            return datetime.strptime(raw, fmt).strftime("%Y-%m-%d")
        except ValueError:
            continue
    logger.warning("Could not parse an invoice date.")
    return raw


def _normalise_period(raw: str | None) -> str | None:
    """
    Normalise the filing period to YYYY-MM.
    Handles: 'MMYYYY' (GST portal format), 'MM/YYYY', 'YYYY-MM'.
    """
    if not raw:
        return None
    raw = str(raw).strip()
    # MMYYYY (e.g. '032026')
    if re.match(r"^\d{6}$", raw):
        return f"{raw[2:]}-{raw[:2]}"
    # MM/YYYY
    m = re.match(r"^(\d{1,2})/(\d{4})$", raw)
    if m:
        return f"{m.group(2)}-{int(m.group(1)):02d}"
    # YYYY-MM already
    if re.match(r"^\d{4}-\d{2}$", raw):
        return raw
    logger.warning("Could not normalize a filing period.")
    return raw


def _safe_float(val, field_name: str, invoice_ref: str, default=0.0):
    if val is None or (isinstance(val, str) and not val.strip()):
        return default
    try:
        if isinstance(val, bool):
            raise ValueError("invalid boolean amount")
        if isinstance(val, str):
            text = val.strip()
            decimal = r"[+-]?(?:[0-9]+(?:[.][0-9]*)?|[.][0-9]+)"
            grouped = r"[+-]?(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]{1,2}(?:,[0-9]{2})*,[0-9]{3})(?:[.][0-9]+)?"
            if not re.fullmatch(decimal, text) and not re.fullmatch(grouped, text):
                raise ValueError("invalid decimal")
            val = text.replace(",", "")
        value = float(val)
        if not isfinite(value):
            raise ValueError("non-finite")
        return value
    except (ValueError, TypeError):
        logger.warning("Invalid %s in an invoice row.", field_name)
        return default


def _first(row, *fields):
    return next((row[field] for field in fields if row.get(field) is not None), None)


def _normalise_id(value):
    return str(value or "").strip().upper() or None


def _recipient(values):
    recipients = {_normalise_id(value) for value in values} - {None}
    if len(recipients) > 1:
        raise ValueError("Conflicting recipient GSTINs in the GSTR-2B header.")
    return next(iter(recipients), None)


def _eligible(flag):
    if flag is None or not str(flag).strip():
        return None
    label = str(flag).strip().lower()
    if label in ("ip", "inputs", "itc", "y", "yes", "1", "1.0", "true"):
        return True
    if label in ("inelg", "ineligible", "n", "no", "0", "0.0", "false"):
        return False
    return None


def _credit(eligibility, taxes):
    if eligibility is False:
        return 0.0
    known = [tax for tax in taxes if tax is not None]
    return round(sum(known), 2) if eligibility is True and known else None


def _explicit_itc(value, invoice):
    if isinstance(value, bool):
        return None
    return _safe_float(value, "itc_available", invoice, None)


def _flag_gstin(row: Gstr2bRow, quality_flags: list[dict]) -> bool:
    """
    Validate vendor_gstin.  If invalid, append a data-quality record and return
    False.  The caller must NOT include this row in financial reconciliation
    output — only the data_quality_flags list should hold it.
    """
    gstin = row.get("vendor_gstin")
    valid, err = validate_gstin(gstin or "")
    if not valid:
        quality_flags.append({
            **row,
            "recipient_gstin": row.get("recipient_gstin"),
            "vendor_gstin":    gstin,
            "vendor_name":     row.get("vendor_name"),
            "invoice_number":  row.get("invoice_number"),
            "invoice_date":    row.get("invoice_date"),
            "flag_type":       "INVALID_GSTIN",
            "flag_detail":     err,
        })
        return False
    return True


def _check_required_fields(row: Gstr2bRow, missing_count: list[int]) -> Gstr2bRow:
    """
    Log a warning for each missing required field and increment the counter.
    The row is still returned (not dropped) so downstream code can decide.
    """
    required = ("vendor_gstin", "invoice_number", "invoice_date",
                 "taxable_value", "filing_period")
    missing = [f for f in required if row.get(f) in (None, "")]
    if missing:
        logger.warning(
            "An invoice row is missing required fields: %s",
            ", ".join(missing),
        )
        missing_count[0] += 1
    return row


# ═══════════════════════════════════════════════════════════════════════════════
# JSON ingestion
# ═══════════════════════════════════════════════════════════════════════════════

# Ordered candidate paths to the B2B table.  The GST portal JSON and various
# third-party exporters (Tally, Zoho, ClearTax) differ in their root structure.
# We try these in order and use the first one that contains data.
#
# If a real-world file needs a 5th path, add it here and log which path matched.
_B2B_PATHS = [
    ("data", "docdata", "b2b"),   # ClearTax / Tally nested export
    ("data", "b2b"),              # GSTZen / Zoho flat-under-data
    ("docdata", "b2b"),           # Portal direct download (some versions)
    ("b2b",),                     # Fully flat / minimal exports
]


def _resolve_b2b_table(data: dict) -> tuple[list, str]:
    """
    Walk _B2B_PATHS in order; return (b2b_list, matched_path_description).
    Raises ValueError with a clear user message if no path yields data.
    """
    for path in _B2B_PATHS:
        node = data
        try:
            for key in path:
                node = node[key]
        except (KeyError, TypeError):
            continue

        if isinstance(node, list):
            path_str = ".".join(path)
            logger.info("B2B table found at path: %s", path_str)
            return node, path_str

    raise ValueError(
        "Could not find B2B table in this JSON — please confirm this is a "
        "valid GSTR-2B export.  Tried paths: "
        + ", ".join(".".join(p) for p in _B2B_PATHS)
    )


SUPPORTED_SECTION = "B2B"
UNSUPPORTED_SECTIONS = ("B2BA", "CDNR", "CDNRA", "ISD", "ISDA", "IMPG", "IMPGSEZ", "IMPGSEZA", "ECO", "ECOA")
TOTAL_FIELDS = {
    "taxable_value": ("taxable_value", "txval", "ttl_txval"),
    "cgst": ("cgst", "camt", "ttl_cgst"),
    "sgst": ("sgst", "samt", "ttl_sgst"),
    "igst": ("igst", "iamt", "ttl_igst"),
    "itc_available": ("itc_available", "itc_amount", "itc_amt", "total_itc"),
    "row_count": ("row_count", "invoice_count", "record_count"),
}


_TAX_FIELDS = (("cgst", "camt"), ("sgst", "samt"), ("igst", "iamt"))


def _blank(value):
    return value is None or isinstance(value, str) and not value.strip()


def _taxes(raw, invoice):
    values, reasons = [], []
    for (field, _), value in zip(_TAX_FIELDS, raw):
        amount = _safe_float(value, field, invoice, None)
        if not _blank(value) and amount is None:
            reasons.append(f"Malformed {field.upper()} component.")
        values.append(amount)
    return values, reasons


def _line_credit(detail, wrapper, inherited, components, issues):
    detail_flag = _eligible(_first(detail, "elg", "eligibility", "itc_avl"))
    wrapper_flag = _eligible(_first(wrapper, "elg", "eligibility", "itc_avl")) if wrapper is not detail else None
    if wrapper_flag is not None and (
        detail_flag is not None and detail_flag != wrapper_flag
        or detail_flag is None and inherited is not None and inherited != wrapper_flag
    ):
        issues.append("Contradictory eligibility flags in the item wrapper.")
    current = detail_flag if detail_flag is not None else wrapper_flag
    return _credit(inherited if current is None else current, components)


def _check_explicit_credit(raw, amount, eligibility, calculated, issues):
    if not _blank(raw) and amount is None:
        issues.append("Malformed explicit ITC amount.")
    if amount is not None and (
        eligibility is False and amount != 0
        or calculated is not None and abs(Decimal(str(calculated)) - Decimal(str(amount))) > Decimal("0.01")
    ):
        issues.append("Explicit ITC amount contradicts reported eligibility and tax components.")


def _parse_json_b2b(b2b_list, filing_period, recipient_gstin):
    rows = []
    row_cap = 10000
    for supplier in b2b_list:
        vendor = _normalise_id(supplier.get("ctin") or supplier.get("vendor_gstin"))
        name = supplier.get("trdnm") or supplier.get("tradeName")
        for invoice in supplier.get("inv") or supplier.get("invoices") or []:
            if len(rows) >= row_cap:
                raise ValueError("GSTR-2B exceeds 10,000 B2B invoices.")
            number = _normalise_id(invoice.get("inum") or invoice.get("invoice_number"))
            inherited = _eligible(_first(invoice, "itc_avl", "elg", "eligibility"))
            wrappers = invoice.get("itms") or [invoice]
            details = [line.get("itm_det") or line for line in wrappers]
            taxable = [_safe_float(_first(line, "txval", "taxable_value"), "taxable_value", number, None)
                       for line in details]
            parsed = [_taxes([_first(line, short, field) for field, short in _TAX_FIELDS], number) for line in details]
            taxes = [values for values, _ in parsed]
            issues = [issue for _, errors in parsed for issue in errors]
            line_itc = [_line_credit(detail, wrapper, inherited, components, issues)
                        for detail, wrapper, components in zip(details, wrappers, taxes)]
            calculated = round(sum(line_itc), 2) if None not in line_itc else None
            explicit_key = next((key for key in ("itc_available", "itc_amount", "itc_amt") if key in invoice), None)
            if explicit_key:
                itc = _explicit_itc(invoice[explicit_key], number)
                _check_explicit_credit(invoice[explicit_key], itc, inherited, calculated, issues)
            else:
                itc = calculated
            cgst, sgst, igst = [round(sum(value or 0 for value in component), 2) for component in zip(*taxes)]
            rows.append({
                "source_row_number": len(rows) + 1,
                "recipient_gstin": recipient_gstin,
                "vendor_gstin": vendor,
                "vendor_name": name,
                "invoice_number": number,
                "invoice_date": _normalise_date(invoice.get("idt") or invoice.get("invoice_date")),
                "taxable_value": round(sum(taxable), 2) if None not in taxable else None,
                "cgst": cgst, "sgst": sgst, "igst": igst,
                "itc_available": None if issues else itc,
                "_itc_issues": issues,
                "filing_period": _normalise_period(invoice.get("fp") or invoice.get("filing_period") or filing_period),
            })
    return rows


def _case_value(node, key):
    return next((value for field, value in node.items() if field.upper() == key.upper()), None)


def _document_count(data):
    if isinstance(data, list):
        return sum(_document_count(item) for item in data)
    if isinstance(data, dict):
        children = [_case_value(data, field) for field in ("inv", "invoices", "nt", "notes", "cdn", "records", "boe")]
        lists = [child for child in children if isinstance(child, list)]
        if lists:
            return sum(_document_count(child) for child in lists)
    return 1


def _declared_b2b(metadata):
    for node in reversed(metadata):
        declared = _case_value(node, "b2b_totals")
        if not isinstance(declared, dict):
            totals = next((value for key in ("totals", "section_totals", "total", "summary")
                           if isinstance(value := _case_value(node, key), dict)), {})
            declared = _case_value(totals, "B2B") if isinstance(totals, dict) else None
        if isinstance(declared, dict):
            normalized = {key.lower(): value for key, value in declared.items()}
            return {field: _first(normalized, *aliases) for field, aliases in TOTAL_FIELDS.items()
                    if any(alias in normalized for alias in aliases)}
    return {}


def _summarize(summary, rows, unsupported, declared, recipient, return_period):
    computed = {"row_count": len(rows)}
    for field in TOTAL_FIELDS:
        if field == "row_count":
            continue
        values = [row.get(field) for row in rows]
        computed[field] = float(sum(Decimal(str(value)) for value in values)) if None not in values else None
    checks = {}
    for field, value in declared.items():
        expected = _safe_float(value, field, "section total", None)
        actual = computed.get(field)
        delta = float(Decimal(str(actual)) - Decimal(str(expected))) if actual is not None and expected is not None else None
        checks[field] = {"declared": expected, "parsed": actual, "difference": delta,
                         "matches": delta is not None and abs(delta) <= (0 if field == "row_count" else 0.01)}
    warnings = [f"Unsupported section {section}: {count} rows skipped" for section, count in sorted(unsupported.items())]
    if any(not check["matches"] for check in checks.values()):
        warnings.append("Declared B2B totals do not reconcile with parsed rows.")
    section = {"totals": computed, "checks": checks,
               "status": "mismatch" if any(not check["matches"] for check in checks.values()) else "matched" if checks else "not_provided"}
    result = {"recipient_gstin": recipient, "return_period": _normalise_period(return_period), "sections": {"B2B": section},
              "unsupported_sections": unsupported, "warnings": warnings}
    if summary is not None:
        summary.update(result)
    for warning in warnings:
        print(warning)



def _adjustment_date(value):
    normalized = _normalise_date(value)
    try:
        return date.fromisoformat(normalized).isoformat()
    except (TypeError, ValueError):
        return None


def _parse_adjustment(document, section, vendor, recipient, period, ordinal):
    note = section != "B2BA"
    number = _normalise_id(document.get("ntnum" if note else "inum"))
    day = _adjustment_date(document.get("ntdt" if note else "idt"))
    row_period = _normalise_period(document.get("filing_period") or document.get("fp") or period)
    original = _normalise_id(document.get("ontnum" if note else "oinum"))
    original_day = _adjustment_date(document.get("ontdt" if note else "oidt"))
    note_type = _normalise_id(document.get("ntty")) if note else None
    issues = []
    if row_period != _normalise_period(period):
        issues.append("Document period contradicts the statement period.")
    inherited = _eligible(_first(document, "itc_avl", "elg", "eligibility"))
    totals = dict.fromkeys(("taxable_value", "cgst", "sgst", "igst"), 0)
    items = document.get("itms", [document])
    if not isinstance(items, list) or not items or any(not isinstance(item, dict) for item in items):
        items = []
        issues.append("Invalid adjustment item detail.")
    for wrapper in items:
        detail = wrapper.get("itm_det", wrapper)
        if not isinstance(detail, dict):
            issues.append("Invalid adjustment item detail.")
            continue
        flags = [value for source in (document, wrapper, detail)
                 for name in ("itc_avl", "elg", "eligibility")
                 if name in source and (value := _eligible(source[name])) is not True]
        explicit_flags = any(_eligible(_first(source, "itc_avl", "elg", "eligibility")) is True
                             for source in (wrapper, detail))
        if flags or inherited is not True and not explicit_flags:
            issues.append("Adjustment eligibility is absent, ineligible or contradictory.")
        taxes = [_first(detail, alias, field) for field, alias in _TAX_FIELDS]
        if all(_blank(value) for value in taxes):
            issues.append("Adjustment tax heads are missing.")
        cess = _first(detail, "csamt", "cess")
        if not _blank(cess) and paise(cess) != 0:
            issues.append("Cess requires review.")
        for (field, _), value in zip((("taxable_value", "txval"), *_TAX_FIELDS),
                                     [_first(detail, "txval", "taxable_value"), *taxes]):
            cents = 0 if field != "taxable_value" and _blank(value) else paise(value)
            if cents is None:
                issues.append(f"Invalid unsigned adjustment {field} amount.")
            else:
                totals[field] += cents
    itc = sum(totals[field] for field, _ in _TAX_FIELDS)
    if any(paise(rupees(cents)) is None for cents in (*totals.values(), itc)):
        issues.append("Adjustment totals exceed the supported paise range.")
    for name in ("itc_available", "itc_amount", "itc_amt"):
        if name in document and paise(document[name]) != itc:
            issues.append("Explicit adjustment ITC contradicts the tax components.")
    for name in ("rev", "reverse_charge", "rchrg"):
        if name in document and _eligible(document[name]) is not False:
            issues.append("Reverse-charge treatment requires review.")
    return {
        "source_row_number": ordinal, "recipient_gstin": recipient, "vendor_gstin": vendor,
        "invoice_number": number, "invoice_date": day, "filing_period": row_period,
        **{field: rupees(cents) for field, cents in totals.items()},
        "itc_available": rupees(itc), "itc_paise": itc,
        "document_section": section, "note_type": note_type,
        "original_document_number": original, "original_document_date": original_day,
        "allocated_invoice_number": _normalise_id(document.get("original_invoice_number")),
        "allocated_invoice_date": _adjustment_date(document.get("original_invoice_date")),
        "adjustment_error": " ".join(dict.fromkeys(issues)) or None,
    }


def _parse_adjustment_sections(metadata, period, recipient, ordinal, unsupported):
    rows = []
    for section in SECTIONS:
        if section not in unsupported:
            continue
        suppliers = next(node_section for node in reversed(metadata)
                         if isinstance(node_section := _case_value(node, section), list))
        for supplier in suppliers:
            if not isinstance(supplier, dict):
                continue
            vendor = _normalise_id(supplier.get("ctin") or supplier.get("vendor_gstin"))
            documents = supplier.get("inv" if section == "B2BA" else "nt")
            if not isinstance(documents, list):
                continue
            for document in documents:
                if not isinstance(document, dict) or not any(
                    name in document for name in ("itms", "txval", "taxable_value", "ntty", "oinum", "ontnum")
                ):
                    continue
                if ordinal + len(rows) >= 10000:
                    raise ValueError("GSTR-2B exceeds 10,000 supported documents.")
                rows.append(_parse_adjustment(document, section, vendor, recipient, period, ordinal + len(rows) + 1))
                unsupported[section] -= 1
        if not unsupported[section]:
            del unsupported[section]
    return rows


def ingest_json(
    source: str | dict | io.IOBase,
    filing_period: str | None = None,
    *, summary: dict | None = None,
) -> tuple[list[Gstr2bRow], list[dict]]:
    """
    Ingest a GSTR-2B JSON export.

    Parameters
    ----------
    source : filepath str, already-loaded dict, or file-like object
    filing_period : fallback YYYY-MM period if the JSON doesn't embed it

    Returns
    -------
    (records, data_quality_flags)
        records             – normalised gstr2b_raw rows (valid GSTINs only)
        data_quality_flags  – rows with INVALID_GSTIN (not included in records)
    """
    # Load JSON from whatever form was provided
    if isinstance(source, dict):
        data = source
    elif isinstance(source, str):
        with open(source, "r", encoding="utf-8-sig") as fh:
            data = json.load(fh, parse_float=Decimal)
    else:
        data = json.load(source, parse_float=Decimal)

    if not isinstance(data, dict):
        raise ValueError("GSTR-2B JSON must contain an object.")
    metadata = [data]
    for keys in (("data",), ("docdata",), ("data", "docdata")):
        node = data
        for key in keys:
            node = node.get(key) if isinstance(node, dict) else None
        if isinstance(node, dict):
            metadata.append(node)
    unsupported = {}
    for name in UNSUPPORTED_SECTIONS:
        section = next((section for node in reversed(metadata)
                        if isinstance(section := _case_value(node, name), list)), [])
        if section:
            unsupported[name] = _document_count(section)
    try:
        b2b_list, matched_path = _resolve_b2b_table(data)
    except ValueError:
        if not unsupported:
            raise
        b2b_list, matched_path = [], None

    recipient = _recipient(node.get(field) for node in metadata
                           for field in ("gstin", "recipient_gstin", "recipientGstin", "rgstin"))
    header_period = next((node.get("fp") or node.get("filing_period") or node.get("rtnprd")
                          for node in reversed(metadata) if node.get("fp") or node.get("filing_period") or node.get("rtnprd")),
                         filing_period)
    raw_rows = _parse_json_b2b(b2b_list, header_period, recipient)
    adjustments = _parse_adjustment_sections(metadata, header_period, recipient, len(raw_rows), unsupported)
    _summarize(summary, raw_rows, unsupported, _declared_b2b(metadata), recipient, header_period)
    clean, flags = _apply_quality_checks(raw_rows, fmt="JSON", matched_path=matched_path)
    # Keep the source history intact. The scorer and canonical SQL independently
    # resolve the same rows; the receipt records exclusions before reconciliation.
    _, outcomes = resolve_adjustments([*clean, *adjustments])
    reasons = {row["source_row_number"]: reason for row, reason, _, _ in outcomes if reason}
    if summary is not None and adjustments:
        for name in SECTIONS:
            scoped = [row for row in adjustments if row["document_section"] == name]
            if not scoped:
                continue
            rejected = sum(row["source_row_number"] in reasons for row in scoped)
            summary["sections"][name] = {
                "status": "partial" if rejected or unsupported.get(name) else "parsed",
                "totals": {"row_count": len(scoped)}, "checks": {}, "quarantined_rows": rejected,
            }
            if rejected:
                summary["warnings"].append(f"Section {name}: {rejected} rows quarantined for review.")
    for row in adjustments:
        if reason := reasons.get(row["source_row_number"]):
            flags.append({**row, "flag_type": "QUARANTINED_ADJUSTMENT", "flag_detail": reason})
        else:
            clean.append(row)
    return clean, flags


# ═══════════════════════════════════════════════════════════════════════════════
# Excel ingestion
# ═══════════════════════════════════════════════════════════════════════════════

# Column name mapping: handles common portal / third-party name variations.
# Key = canonical internal name; value = list of known aliases (lowercased, stripped).
_COL_ALIASES: dict[str, list[str]] = {
    "recipient_gstin": ["recipient gstin", "gstin of recipient", "gstin of taxpayer", "gstin/uin of recipient", "rgstin"],
    "vendor_gstin":   [
        "supplier gstin", "gstin of supplier", "gstin/uin of supplier",
        "vendor gstin", "ctin",
    ],
    "vendor_name":    [
        "trade name", "trade name of the supplier", "supplier name",
        "vendor name", "trdnm",
    ],
    "invoice_number": [
        "invoice number", "invoice no", "invoice no.", "bill number",
        "bill no", "inum",
    ],
    "invoice_date":   [
        "invoice date", "bill date", "idt",
    ],
    "taxable_value":  [
        "taxable value", "taxable amount", "taxable value (rs.)",
        "txval",
    ],
    "cgst":           ["cgst", "central tax", "camt"],
    "sgst":           ["sgst", "state/ut tax", "state tax", "samt"],
    "igst":           ["igst", "integrated tax", "iamt"],
    "itc_available": ["itc available", "itc amount", "eligible itc"],
    "eligibility": ["itc availability", "eligibility for itc", "itc avl", "elg"],
    "filing_period":  [
        "return period", "filing period", "gstr-2b period", "fp",
    ],
}


def _map_excel_headers(raw_headers: list[str]) -> dict[str, str]:
    """
    Map raw column headers from the Excel file to our canonical field names.
    Returns dict: {canonical_name -> raw_header_as_found_in_file}.
    Unrecognised headers are silently ignored.
    """
    mapping: dict[str, str] = {}
    for raw_hdr in raw_headers:
        normalised = str(raw_hdr).strip().lower()
        for canonical, aliases in _COL_ALIASES.items():
            if normalised in aliases or normalised == canonical:
                if canonical not in mapping:  # first match wins
                    mapping[canonical] = raw_hdr
                break
    return mapping


def _worksheet_section(name):
    compact = re.sub(r"[^A-Z0-9]", "", name.upper())
    return next((section for section in sorted((*UNSUPPORTED_SECTIONS, SUPPORTED_SECTION), key=len, reverse=True)
                 if compact.startswith(section)), None)


def _visible_row(row):
    return any(value is not None and str(value).strip() for value in row)


def _worksheet_records(iterator, filing_period):
    header_recipients = []
    header_labels = {"gstin", "recipient_gstin", *_COL_ALIASES["recipient_gstin"]}
    for cells in iterator:
        headers = [str(cell).strip() if cell is not None else "" for cell in cells]
        mapping = _map_excel_headers(headers)
        if "vendor_gstin" in mapping and "invoice_number" in mapping:
            break
        for index, value in enumerate(headers):
            label, _, inline = value.partition(":")
            if label.strip().lower() in header_labels:
                header_recipients.append(inline or next((cell for cell in headers[index + 1:] if cell), None))
            if label.strip().lower() in {"return period", "filing period", "gstr-2b period"}:
                filing_period = inline or next((cell for cell in headers[index + 1:] if cell), filing_period)
    else:
        raise ValueError("Excel file has no GSTR-2B invoice header.")

    header_recipient = _recipient(header_recipients)
    recipients = [header_recipient]
    rows = []
    declared = {}
    for values in iterator:
        if not _visible_row(values):
            continue
        cells = dict(zip(headers, values))
        def get(field):
            return cells.get(mapping.get(field))

        invoice = _normalise_id(get("invoice_number"))
        vendor = _normalise_id(get("vendor_gstin"))
        number = invoice or "worksheet row"
        if not invoice and any(str(cell).strip().lower() in {"total", "grand total"} for cell in values):
            declared = {field: get(field) for field in TOTAL_FIELDS if get(field) not in (None, "")}
            continue
        recipient = _recipient((header_recipient, get("recipient_gstin")))
        recipients.append(recipient)
        taxes, issues = _taxes([get(field) for field, _ in _TAX_FIELDS], number)
        eligibility = _eligible(get("eligibility"))
        explicit = get("itc_available")
        flag_in_amount = _eligible(explicit) if isinstance(explicit, bool) or (isinstance(explicit, str) and not re.search(r"\d", explicit)) else None
        if flag_in_amount is not None:
            if eligibility is not None and eligibility != flag_in_amount:
                issues.append("Contradictory eligibility and availability flags.")
            itc = _credit(flag_in_amount, taxes)
        elif not _blank(explicit):
            itc = _explicit_itc(explicit, number)
            _check_explicit_credit(explicit, itc, eligibility, _credit(eligibility, taxes), issues)
        else:
            itc = _credit(eligibility, taxes)
        rows.append({
            "source_row_number": len(rows) + 1,
            "recipient_gstin": recipient,
            "vendor_gstin": vendor,
            "vendor_name": get("vendor_name") or None,
            "invoice_number": invoice,
            "invoice_date": _normalise_date(str(get("invoice_date") or "")[:10]),
            "taxable_value": _safe_float(get("taxable_value"), "taxable_value", number, None),
            "cgst": taxes[0] or 0.0, "sgst": taxes[1] or 0.0, "igst": taxes[2] or 0.0,
            "itc_available": None if issues else itc,
            "_itc_issues": issues,
            "filing_period": _normalise_period(get("filing_period") or filing_period),
        })
    recipient = _recipient(recipients)
    return rows, declared, recipient, filing_period


def _unsupported_worksheet_count(iterator):
    rows = [row for row in iterator if _visible_row(row)]
    # Skip metadata before a recognizable invoice/note header. If there is
    # no recognizable header, report the count of nonblank rows after row 1.
    for index, row in enumerate(rows):
        if any(re.search(r"(invoice|note|document|bill) (number|no)", str(cell), re.I) for cell in row):
            rows = rows[index:]
            break
    return sum(not any(str(cell).strip().lower() in {"total", "grand total"} for cell in row)
               for row in rows[1:])


def ingest_excel(source, filing_period=None, *, summary=None):
    from pipeline.workbook_input import open_workbook

    with open_workbook(source, legacy=isinstance(source, str) and source.lower().endswith(".xls")) as (names, worksheets):
        by_section = {name: _worksheet_section(name) for name in names}
        unsupported = {}
        for name, section in by_section.items():
            if section in UNSUPPORTED_SECTIONS:
                count = _unsupported_worksheet_count(worksheets(name))
                if count:
                    unsupported[section] = unsupported.get(section, 0) + count
        b2b_sheets = [name for name, section in by_section.items() if section == SUPPORTED_SECTION]
        if len(b2b_sheets) > 1:
            raise ValueError("Multiple B2B worksheets. Upload one B2B sheet per statement.")
        if b2b_sheets or not unsupported:
            name = b2b_sheets[0] if b2b_sheets else names[0]
            rows, declared, recipient, header_period = _worksheet_records(worksheets(name), filing_period)
        else:
            rows, declared, recipient, header_period = [], {}, None, None
    _summarize(summary, rows, unsupported, declared, recipient, header_period)
    return _apply_quality_checks(rows, fmt="Excel")


# ═══════════════════════════════════════════════════════════════════════════════
# Shared post-parse quality checks + summary
# ═══════════════════════════════════════════════════════════════════════════════

def _apply_quality_checks(
    raw_rows: list[Gstr2bRow],
    fmt: str = "",
    matched_path: str | None = None,
) -> tuple[list[Gstr2bRow], list[dict]]:
    """
    Run GSTIN validation and required-field checks across all rows.
    Returns (clean_records, data_quality_flags).
    """
    clean: list[Gstr2bRow] = []
    quality_flags: list[dict] = []
    missing_count = [0]

    for row in raw_rows:
        issues = row.pop("_itc_issues", [])
        if issues:
            quality_flags.append({**row, "flag_type": "INVALID_ITC", "flag_detail": " ".join(dict.fromkeys(issues))})
            continue
        if not _flag_gstin(row, quality_flags):
            continue  # row goes to quality_flags only; excluded from financials
        _check_required_fields(row, missing_count)
        clean.append(row)

    _print_summary(fmt, len(raw_rows), len(quality_flags), missing_count[0], matched_path)
    return clean, quality_flags


def _print_summary(
    fmt: str,
    total: int,
    quarantined: int,
    missing_fields: int,
    matched_path: str | None,
):
    """Print a concise ingestion summary."""
    print(f"\n{'='*60}")
    print(f"GSTR-2B Ingestion Summary ({fmt})")
    print(f"{'='*60}")
    if matched_path:
        print(f"  JSON B2B path matched : {matched_path}")
    print(f"  Total invoices parsed : {total}")
    print(f"  Quarantined records    : {quarantined}")
    print(f"  Missing required fields: {missing_fields}")
    print(f"  Clean records          : {total - quarantined}")
    print(f"{'='*60}\n")


# ═══════════════════════════════════════════════════════════════════════════════
# Public entry point (CLI)
# ═══════════════════════════════════════════════════════════════════════════════

def ingest(
    filepath: str,
    filing_period: str | None = None,
) -> tuple[list[Gstr2bRow], list[dict]]:
    """
    Auto-detect format (JSON / Excel) from the file extension and ingest.

    Returns
    -------
    (records, data_quality_flags)
    """
    ext = os.path.splitext(filepath)[1].lower()
    if ext == ".json":
        return ingest_json(filepath, filing_period)
    elif ext in (".xlsx", ".xls"):
        return ingest_excel(filepath, filing_period)
    else:
        raise ValueError(
            f"Unsupported file extension '{ext}'. "
            "Only .json, .xlsx and .xls files are supported."
        )


# ═══════════════════════════════════════════════════════════════════════════════
# Test suite
# ═══════════════════════════════════════════════════════════════════════════════

def _run_tests():
    """
    Self-contained test suite.  Run with:  py pipeline/ingest_gstr2b.py --run-tests

    Test coverage:
      J1 – JSON with deep path (data.docdata.b2b)
      J2 – JSON with flat path (b2b) — proves defensive path-search works for
           a DIFFERENT root than J1
      J3 – JSON with no B2B at any known path — must raise ValueError with the
           exact user-friendly message, not a raw traceback
      J4 – JSON with one deliberately invalid GSTIN — must appear in
           data_quality_flags, not in clean records
      X1 – Excel with standard column names
      X2 – Excel with renamed column "GSTIN of Supplier" instead of
           "Supplier GSTIN" — proves the alias mapping catches it
      X3 – Excel with one deliberately invalid GSTIN — same flag check as J4
      EQ – JSON and Excel producing identical normalised rows for the same data
    """
    import io
    import openpyxl

    print("\n" + "="*70)
    print("RUNNING GSTR-2B INGESTION TESTS")
    print("="*70)

    PASS = "PASSED"
    FAIL = "FAILED"
    results = []

    # ── Shared fixture data ──────────────────────────────────────────────────
    # Four invoices: 3 valid GSTINs, 1 invalid
    VALID_GSTIN_1   = "27AABCU9603R1ZV"   # Maharashtra, valid
    VALID_GSTIN_2   = "29AADCB2230M1ZV"   # Karnataka, valid
    VALID_GSTIN_3   = "07AAACR5055K1Z6"   # Delhi, valid
    INVALID_GSTIN   = "99AABCU9603R1ZV"   # state code 99 — out of range

    INVOICE_1 = {
        "gstin": VALID_GSTIN_1, "name": "Reliance Industries Ltd",
        "inum": "RIL-2026-001", "idt": "05/04/2026",
        "txval": 100000.0, "cgst": 9000.0, "sgst": 9000.0, "iamt": 0.0,
        "period": "2026-04",
    }
    INVOICE_2 = {
        "gstin": VALID_GSTIN_2, "name": "Infosys Ltd",
        "inum": "INF-2026-055", "idt": "12/04/2026",
        "txval": 50000.0, "cgst": 0.0, "sgst": 0.0, "iamt": 9000.0,
        "period": "2026-04",
    }
    INVOICE_3 = {
        "gstin": VALID_GSTIN_3, "name": "HDFC Bank",
        "inum": "HDF-2026-300", "idt": "20/04/2026",
        "txval": 25000.0, "cgst": 2250.0, "sgst": 2250.0, "iamt": 0.0,
        "period": "2026-04",
    }
    INVOICE_INVALID = {
        "gstin": INVALID_GSTIN, "name": "Bad Vendor",
        "inum": "BAD-2026-001", "idt": "01/04/2026",
        "txval": 10000.0, "cgst": 900.0, "sgst": 900.0, "iamt": 0.0,
        "period": "2026-04",
    }

    def _make_supplier(inv: dict, include_invalid=False):
        """Build a GST portal B2B supplier node from fixture."""
        invoices_list = [inv] + ([INVOICE_INVALID] if include_invalid else [])
        suppliers = []
        for i in invoices_list:
            suppliers.append({
                "ctin": i["gstin"],
                "trdnm": i["name"],
                "inv": [{
                    "inum": i["inum"], "idt": i["idt"],
                    "fp": i["period"],
                    "itms": [{
                        "num": 1,
                        "itm_det": {
                            "txval": i["txval"],
                            "camt": i["cgst"],
                            "samt": i["sgst"],
                            "iamt": i["iamt"],
                            "elg": "ip",
                        }
                    }]
                }]
            })
        return suppliers

    # ────────────────────────────────────────────────────────────────────────
    # J1 – JSON with deep path: data.docdata.b2b
    # ────────────────────────────────────────────────────────────────────────
    print("\n--- [J1] JSON: deep path (data.docdata.b2b) ---")
    j1_data = {
        "data": {
            "docdata": {
                "b2b": _make_supplier(INVOICE_1) + _make_supplier(INVOICE_2)
            }
        }
    }
    try:
        records, flags = ingest_json(j1_data)
        ok = (
            len(records) == 2
            and len(flags) == 0
            and records[0]["invoice_number"] == "RIL-2026-001"
            and records[0]["invoice_date"] == "2026-04-05"
            and records[0]["taxable_value"] == 100000.0
        )
        results.append(("J1 deep-path (data.docdata.b2b)", PASS if ok else FAIL))
        print(f"  Records: {len(records)}, Flags: {len(flags)}")
        print(f"  First row: {records[0]}")
    except Exception as exc:
        results.append(("J1 deep-path (data.docdata.b2b)", FAIL))
        print(f"  ERROR: {exc}")

    # ────────────────────────────────────────────────────────────────────────
    # J2 – JSON with flat path: b2b  (different root than J1)
    # ────────────────────────────────────────────────────────────────────────
    print("\n--- [J2] JSON: flat path (b2b) ---")
    j2_data = {
        "b2b": _make_supplier(INVOICE_2) + _make_supplier(INVOICE_3)
    }
    try:
        records, flags = ingest_json(j2_data)
        ok = (
            len(records) == 2
            and len(flags) == 0
            and records[1]["invoice_number"] == "HDF-2026-300"
        )
        results.append(("J2 flat-path (b2b)", PASS if ok else FAIL))
        print(f"  Records: {len(records)}, Flags: {len(flags)}")
        print(f"  Second row: {records[1]}")
    except Exception as exc:
        results.append(("J2 flat-path (b2b)", FAIL))
        print(f"  ERROR: {exc}")

    # ────────────────────────────────────────────────────────────────────────
    # J3 – JSON with no B2B at any known path — must raise clear ValueError
    # ────────────────────────────────────────────────────────────────────────
    print("\n--- [J3] JSON: no B2B table at any known path ---")
    j3_data = {"randomKey": {"anotherKey": []}}
    try:
        ingest_json(j3_data)
        results.append(("J3 missing-B2B raises ValueError", FAIL))
        print("  ERROR: should have raised ValueError but did not")
    except ValueError as exc:
        msg = str(exc)
        ok = "Could not find B2B table" in msg and "valid GSTR-2B export" in msg
        results.append(("J3 missing-B2B raises ValueError", PASS if ok else FAIL))
        print(f"  Raised ValueError (expected): {msg[:120]}...")
    except Exception as exc:
        results.append(("J3 missing-B2B raises ValueError", FAIL))
        print(f"  Wrong exception type {type(exc).__name__}: {exc}")

    # ────────────────────────────────────────────────────────────────────────
    # J4 – JSON with one invalid GSTIN — flagged, not dropped silently
    # ────────────────────────────────────────────────────────────────────────
    print("\n--- [J4] JSON: invalid GSTIN row flagged ---")
    j4_suppliers = _make_supplier(INVOICE_1) + [{
        "ctin": INVALID_GSTIN,
        "trdnm": "Bad Vendor",
        "inv": [{
            "inum": "BAD-001", "idt": "01/04/2026", "fp": "2026-04",
            "itms": [{"num":1,"itm_det":{"txval":5000.0,"camt":450.0,"samt":450.0,"iamt":0.0,"elg":"ip"}}]
        }]
    }]
    j4_data = {"data": {"b2b": j4_suppliers}}
    try:
        records, flags = ingest_json(j4_data)
        ok = (
            len(records) == 1
            and len(flags) == 1
            and flags[0]["vendor_gstin"] == INVALID_GSTIN
            and flags[0]["flag_type"] == "INVALID_GSTIN"
        )
        results.append(("J4 invalid-GSTIN flagged (JSON)", PASS if ok else FAIL))
        print(f"  Clean records: {len(records)}, Quality flags: {len(flags)}")
        print(f"  Flag detail: {flags[0]['flag_detail']}")
    except Exception as exc:
        results.append(("J4 invalid-GSTIN flagged (JSON)", FAIL))
        print(f"  ERROR: {exc}")

    # ────────────────────────────────────────────────────────────────────────
    # Build Excel helper (shared by X1, X2, X3, EQ)
    # ────────────────────────────────────────────────────────────────────────
    def _make_excel(headers: list[str], invoice_rows: list[dict]) -> io.BytesIO:
        """Build an in-memory xlsx with one 'B2B' sheet."""
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "B2B"
        ws.append(headers)
        for r in invoice_rows:
            ws.append([r.get(h, "") for h in headers])
        buf = io.BytesIO()
        wb.save(buf)
        buf.seek(0)
        return buf

    STD_HEADERS = [
        "Supplier GSTIN", "Trade Name", "Invoice Number", "Invoice Date",
        "Taxable Value", "CGST", "SGST", "IGST", "ITC Availability",
        "Return Period",
    ]

    def _row(inv: dict) -> dict:
        return {
            "Supplier GSTIN":  inv["gstin"],
            "Trade Name":      inv["name"],
            "Invoice Number":  inv["inum"],
            "Invoice Date":    inv["idt"],
            "Taxable Value":   inv["txval"],
            "CGST":            inv["cgst"],
            "SGST":            inv["sgst"],
            "IGST":            inv["iamt"],
            "ITC Availability":"Yes",
            "Return Period":   inv["period"],
        }

    # ────────────────────────────────────────────────────────────────────────
    # X1 – Excel with standard column names
    # ────────────────────────────────────────────────────────────────────────
    print("\n--- [X1] Excel: standard column names ---")
    x1_buf = _make_excel(STD_HEADERS, [_row(INVOICE_1), _row(INVOICE_2), _row(INVOICE_3)])
    try:
        records, flags = ingest_excel(x1_buf)
        ok = (
            len(records) == 3
            and len(flags) == 0
            and records[0]["invoice_number"] == "RIL-2026-001"
            and records[0]["taxable_value"] == 100000.0
        )
        results.append(("X1 Excel standard headers", PASS if ok else FAIL))
        print(f"  Records: {len(records)}, Flags: {len(flags)}")
        print(f"  First row: {records[0]}")
    except Exception as exc:
        results.append(("X1 Excel standard headers", FAIL))
        print(f"  ERROR: {exc}")

    # ────────────────────────────────────────────────────────────────────────
    # X2 – Excel with renamed column "GSTIN of Supplier" (alias mapping test)
    # ────────────────────────────────────────────────────────────────────────
    print("\n--- [X2] Excel: renamed column 'GSTIN of Supplier' ---")
    ALT_HEADERS = [
        "GSTIN of Supplier",    # ← alias; canonical = vendor_gstin
        "Trade Name", "Invoice Number", "Invoice Date",
        "Taxable Value", "CGST", "SGST", "IGST", "ITC Availability",
        "Return Period",
    ]
    def _row_alt(inv: dict) -> dict:
        d = _row(inv)
        d["GSTIN of Supplier"] = d.pop("Supplier GSTIN")
        return d

    x2_buf = _make_excel(ALT_HEADERS, [_row_alt(INVOICE_1), _row_alt(INVOICE_2)])
    try:
        records, flags = ingest_excel(x2_buf)
        ok = (
            len(records) == 2
            and len(flags) == 0
            and records[0]["vendor_gstin"] == VALID_GSTIN_1
        )
        results.append(("X2 Excel renamed column alias", PASS if ok else FAIL))
        print(f"  Records: {len(records)}, Flags: {len(flags)}")
        print(f"  vendor_gstin resolved: {records[0]['vendor_gstin']}")
    except Exception as exc:
        results.append(("X2 Excel renamed column alias", FAIL))
        print(f"  ERROR: {exc}")

    # ────────────────────────────────────────────────────────────────────────
    # X3 – Excel with one invalid GSTIN — flagged, not dropped silently
    # ────────────────────────────────────────────────────────────────────────
    print("\n--- [X3] Excel: invalid GSTIN row flagged ---")
    inv_bad = {
        "gstin": INVALID_GSTIN, "name": "Bad Vendor",
        "inum": "BAD-2026-001", "idt": "01/04/2026",
        "txval": 10000.0, "cgst": 900.0, "sgst": 900.0, "iamt": 0.0,
        "period": "2026-04",
    }
    x3_buf = _make_excel(STD_HEADERS, [_row(INVOICE_1), _row(inv_bad)])
    try:
        records, flags = ingest_excel(x3_buf)
        ok = (
            len(records) == 1
            and len(flags) == 1
            and flags[0]["vendor_gstin"] == INVALID_GSTIN
            and flags[0]["flag_type"] == "INVALID_GSTIN"
        )
        results.append(("X3 Excel invalid-GSTIN flagged", PASS if ok else FAIL))
        print(f"  Clean records: {len(records)}, Quality flags: {len(flags)}")
        print(f"  Flag detail: {flags[0]['flag_detail']}")
    except Exception as exc:
        results.append(("X3 Excel invalid-GSTIN flagged", FAIL))
        print(f"  ERROR: {exc}")

    # ────────────────────────────────────────────────────────────────────────
    # EQ – JSON and Excel produce identical normalised output for same data
    # ────────────────────────────────────────────────────────────────────────
    print("\n--- [EQ] JSON == Excel: identical output for equivalent data ---")
    eq_invoices = [INVOICE_1, INVOICE_2]
    eq_json  = {"b2b": _make_supplier(INVOICE_1) + _make_supplier(INVOICE_2)}
    eq_excel = _make_excel(STD_HEADERS, [_row(INVOICE_1), _row(INVOICE_2)])
    try:
        j_recs, _ = ingest_json(eq_json)
        x_recs, _ = ingest_excel(eq_excel)

        fields_to_compare = (
            "vendor_gstin", "invoice_number", "invoice_date",
            "taxable_value", "cgst", "sgst", "igst", "itc_available",
            "filing_period",
        )
        mismatches = []
        for i, (jr, xr) in enumerate(zip(j_recs, x_recs)):
            for f in fields_to_compare:
                if jr.get(f) != xr.get(f):
                    mismatches.append(f"row {i} field {f}: JSON={jr.get(f)!r} Excel={xr.get(f)!r}")

        ok = len(j_recs) == len(x_recs) == len(eq_invoices) and len(mismatches) == 0
        results.append(("EQ JSON == Excel normalised output", PASS if ok else FAIL))
        if mismatches:
            for m in mismatches:
                print(f"  MISMATCH: {m}")
        else:
            print(f"  All {len(fields_to_compare)} fields match across {len(j_recs)} records.")
    except Exception as exc:
        results.append(("EQ JSON == Excel normalised output", FAIL))
        print(f"  ERROR: {exc}")

    # ── Final report ─────────────────────────────────────────────────────────
    print("\n" + "="*70)
    print("TEST RESULTS SUMMARY")
    print("="*70)
    all_pass = True
    for name, status in results:
        indicator = "[PASS]" if status == PASS else "[FAIL]"
        print(f"  {indicator} {name}")
        if status == FAIL:
            all_pass = False
    print("="*70)
    if all_pass:
        print("All ingestion tests passed.\n")
    else:
        print("Some tests FAILED.\n")
        sys.exit(1)


# ═══════════════════════════════════════════════════════════════════════════════
# CLI
# ═══════════════════════════════════════════════════════════════════════════════

if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(
        description="Ingest a GSTR-2B JSON or Excel file into the gstr2b_raw schema."
    )
    parser.add_argument("file", nargs="?", help="Path to GSTR-2B JSON or Excel file")
    parser.add_argument("--period", help="Fallback filing period (YYYY-MM)")
    parser.add_argument("--run-tests", action="store_true", help="Run the built-in test suite")
    args = parser.parse_args()

    if args.run_tests:
        _run_tests()
    elif args.file:
        records, quality_flags = ingest(args.file, filing_period=args.period)
        if quality_flags:
            print(f"Data quality flags ({len(quality_flags)} rows):")
            for flag in quality_flags:
                print(f"  {flag}")
    else:
        parser.print_help()
