from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from hashlib import sha256
import json
import re

try:
    from .validators import validate_gstin
    from .gstr2b_adjustments import resolve_adjustments, rupees
except ImportError:
    from validators import validate_gstin
    from gstr2b_adjustments import resolve_adjustments, rupees

AMOUNT_TOLERANCE = Decimal("100")
ITC_CRITICAL_THRESHOLD = Decimal("50000")
ITC_HIGH_AM_THRESHOLD = Decimal("25000")

QUALITY_MESSAGES = {
    "INVALID_GSTIN": "Vendor GSTIN is missing or structurally invalid.",
    "UNKNOWN_RECIPIENT": "Recipient GSTIN is missing or structurally invalid.",
    "UNKNOWN_INVOICE": "Invoice number is missing.",
    "UNKNOWN_AMOUNT": "Taxable value or ITC is missing or invalid on a present source row.",
    "UNKNOWN_PERIOD": "The GSTR-2B filing period or Purchase Register invoice date is missing or invalid.",
}


@dataclass
class ReconciliationResult:
    invoice_number: str | None
    vendor_gstin: str | None
    client_gstin: str | None
    mismatch_type: str | None
    itc_at_risk: float
    risk_label: str | None
    explanation: str
    reconciliation_id: str
    occurrence_index: int
    invoice_id: str | None
    gstr2b_id: str | None
    flag_type: str | None = None
    taxable_diff: float | None = None
    tax_diff: float | None = None
    itc_variance: float | None = None
    dup_count: int = 0
    validation_error: str | None = None
    gstin_source: str | None = None
    is_credit_adjustment: bool = False
    pr_adjustment_itc: float | None = None
    b_adjustment_itc: float | str | None = None
    document_section: str | None = None
    original_gstr2b_id: str | None = None
    adjustment_itc_paise: int | None = None


def normalize(value):
    return (str(value).strip().upper() or None) if value is not None else None


def identity(row, recipient_field):
    return tuple(normalize(row.get(field)) for field in (recipient_field, "vendor_gstin", "invoice_number"))


def reconciliation_id(key, pr_row, statement_row):
    is_pr = pr_row is not None
    row = pr_row if is_pr else statement_row
    side = "PR" if is_pr else "2B"
    raw_id = str(row.get("invoice_id" if is_pr else "gstr2b_id") or "").strip()
    ordinal = row.get("source_row_number")
    source_id = "id:" + raw_id if raw_id else "row:" + (str(ordinal) if ordinal not in (None, "") else "")
    raw_period = _month(row.get("invoice_date"), "%Y-%m-%d") if is_pr else str(row.get("filing_period") or "").strip()
    payload = json.dumps(["source-v2", *(part or "" for part in key), side, source_id, raw_period or ""],
                         ensure_ascii=False, separators=(",", ":"))
    return sha256(payload.encode("utf-8")).hexdigest()


def _amount(row, key):
    try:
        amount = Decimal(str((row or {}).get(key)))
    except InvalidOperation:
        return None
    return amount if amount.is_finite() else None


def _month(value, form):
    if form == "%Y-%m-%d" and isinstance(value, date):
        return f"{value.year:04d}-{value.month:02d}"
    if value is None:
        return None
    text = str(value).strip()
    if form == "%Y-%m-%d" and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", text):
        return None
    if form == "%Y-%m" and not re.fullmatch(r"\d{4}-\d{2}", text):
        return None
    try:
        parsed = datetime.strptime(text, form)
        return f"{parsed.year:04d}-{parsed.month:02d}"
    except (ValueError, TypeError):
        return None


def _sign_state(row, fields):
    if row is None:
        return False, False
    amounts = [amount for amount in (_amount(row, field) for field in fields) if amount is not None]
    return any(amount > 0 for amount in amounts), any(amount < 0 for amount in amounts)


def _valid_amounts(row, itc_field):
    if _amount(row, "taxable_value") is None or _amount(row, itc_field) is None:
        return False
    pos, neg = _sign_state(row, ("taxable_value", itc_field, "cgst", "sgst", "igst"))
    return not (pos and neg)


def _source_order(row, id_field):
    value = row.get("invoice_date")
    if isinstance(value, datetime):
        value = value.date()
    day = value.isoformat() if isinstance(value, date) else str(value or "")
    raw_position = row.get("source_row_number")
    position = int(raw_position) if raw_position not in (None, "") else None
    return position is None, position or 0, day, str(row.get(id_field) or "")


def _eligible_key(key):
    return key[2] is not None and all(validate_gstin(part)[0] for part in key[:2])


def _financial_class(pr_row, b_row, extra_claim, taxable_diff, itc_variance, pr_month, b_month, opposite_sign=False):
    if extra_claim:
        return "DUPLICATE_CLAIM"
    if b_row is None:
        return "MISSING_IN_2B"
    if pr_row is None:
        return "MISSING_IN_REGISTER"
    if taxable_diff > AMOUNT_TOLERANCE or abs(itc_variance) > AMOUNT_TOLERANCE or opposite_sign:
        return "AMOUNT_MISMATCH"
    return "CLEAN_MATCH" if pr_month == b_month else "TIMING_DIFFERENCE"


def _risk(mismatch, pr_itc):
    if mismatch == "MISSING_IN_2B":
        return ("CRITICAL" if pr_itc > ITC_CRITICAL_THRESHOLD else "HIGH"), max(pr_itc, Decimal("0"))
    if mismatch == "AMOUNT_MISMATCH":
        return ("HIGH" if pr_itc > ITC_HIGH_AM_THRESHOLD else "MEDIUM"), max(pr_itc, Decimal("0"))
    if mismatch == "DUPLICATE_CLAIM":
        return "MEDIUM", max(pr_itc, Decimal("0"))
    if mismatch in ("MISSING_IN_REGISTER", "TIMING_DIFFERENCE"):
        return "LOW", 0
    return ("NONE" if mismatch == "CLEAN_MATCH" else None), 0


def score_invoice(pr_row, gstr2b_row, dup_count=1, *, occurrence_index=1):
    """Score a single, already paired occurrence. Use score_dataset to pair source rows."""
    if pr_row is None and gstr2b_row is None:
        raise ValueError("At least one of pr_row or gstr2b_row must be non-None.")
    key = identity(pr_row, "client_gstin") if pr_row is not None else identity(gstr2b_row, "recipient_gstin")
    client, vendor, invoice = key
    if pr_row is not None and gstr2b_row is not None and key != identity(gstr2b_row, "recipient_gstin"):
        raise ValueError("Cannot score rows with different reconciliation identities.")

    pt, bt = _amount(pr_row, "taxable_value"), _amount(gstr2b_row, "taxable_value")
    pi, bi = _amount(pr_row, "total_itc_claimed"), _amount(gstr2b_row, "itc_available")
    pr_month = _month((pr_row or {}).get("invoice_date"), "%Y-%m-%d")
    raw_period = str((gstr2b_row or {}).get("filing_period") or "").strip()
    b_month = _month(raw_period, "%Y-%m")
    if b_month != raw_period:
        b_month = None
    taxable_diff = abs(pt - bt) if pt is not None and bt is not None else None
    itc_variance = pi - bi if pi is not None and bi is not None else None
    taxes = ("cgst", "sgst", "igst")
    pr_pos, pr_neg = _sign_state(pr_row, ("taxable_value", "total_itc_claimed", *taxes))
    b_pos, b_neg = _sign_state(gstr2b_row, ("taxable_value", "itc_available", *taxes))
    pr_mixed = pr_pos and pr_neg
    b_mixed = b_pos and b_neg
    pr_credit = pr_neg and not pr_mixed
    b_credit = b_neg and not b_mixed
    opposite_sign = pr_row is not None and gstr2b_row is not None and (pr_credit != b_credit)
    credit = (pr_credit or b_credit) and not opposite_sign

    flag = None
    if not validate_gstin(vendor)[0]:
        flag = "INVALID_GSTIN"
    elif not validate_gstin(client)[0]:
        flag = "UNKNOWN_RECIPIENT"
    elif invoice is None:
        flag = "UNKNOWN_INVOICE"
    elif (pr_row is not None and (None in (pt, pi) or pr_mixed)) or (gstr2b_row is not None and (None in (bt, bi) or b_mixed)):
        flag = "UNKNOWN_AMOUNT"
    elif gstr2b_row is not None and (b_month is None or (pr_row is not None and pr_month is None)):
        flag = "UNKNOWN_PERIOD"

    mismatch = None
    if not (flag or credit):
        mismatch = _financial_class(
            pr_row, gstr2b_row, pr_row is not None and occurrence_index > 1, taxable_diff, itc_variance,
            pr_month, b_month, opposite_sign=opposite_sign,
        )
    risk, exposure = _risk(mismatch, pi)
    explanation = QUALITY_MESSAGES.get(flag)
    if not explanation:
        explanations = {
            None: "Credit or adjustment excluded from exposure.",
            "CLEAN_MATCH": f"Invoice {invoice} matches within tolerance in filing period {b_month}.",
            "TIMING_DIFFERENCE": f"Invoice {invoice} matches within tolerance, but the GSTR-2B filing period is {b_month} and the PR invoice month is {pr_month}.",
            "MISSING_IN_2B": f"Invoice {invoice} has no matching GSTR-2B record.",
            "MISSING_IN_REGISTER": f"Invoice {invoice} has no matching Purchase Register record.",
            "AMOUNT_MISMATCH": f"Invoice {invoice} exceeds tolerance. Taxable difference ₹{taxable_diff} and signed ITC variance ₹{itc_variance}.",
            "DUPLICATE_CLAIM": f"Invoice {invoice} is occurrence {occurrence_index} of {dup_count} Purchase Register claims.",
        }
        explanation = explanations[mismatch]
    return ReconciliationResult(
        invoice, vendor, client, mismatch, float(exposure), risk, explanation,
        reconciliation_id(key, pr_row, gstr2b_row), occurrence_index, (pr_row or {}).get("invoice_id"),
        (gstr2b_row or {}).get("gstr2b_id"), flag_type=flag,
        taxable_diff=float(taxable_diff) if taxable_diff is not None else None,
        tax_diff=float(abs(itc_variance)) if itc_variance is not None else None,
        itc_variance=float(itc_variance) if itc_variance is not None else None,
        dup_count=dup_count if pr_row is not None else 0,
        validation_error=QUALITY_MESSAGES.get(flag),
        gstin_source=("purchase_register" if pr_row is not None else "gstr2b") if flag else None,
        is_credit_adjustment=credit,
        pr_adjustment_itc=float(pi) if credit and pr_credit and pi is not None else None,
        b_adjustment_itc=float(bi) if credit and b_credit and bi is not None else None,
        document_section=(gstr2b_row or {}).get("document_section"),
        original_gstr2b_id=(gstr2b_row or {}).get("original_gstr2b_id"),
    )


def _group(rows, recipient_field):
    groups = defaultdict(list)
    for row in rows:
        groups[identity(row, recipient_field)].append(row)
    return groups


def build_dup_map(pr_rows):
    return {key: len(rows) for key, rows in _group(pr_rows, "client_gstin").items()}


def score_dataset(pr_rows, gstr2b_rows):
    """Pair only the first PR and 2B occurrences for each valid recipient/vendor/invoice."""
    purchase = _group(pr_rows, "client_gstin")
    active, adjustments = resolve_adjustments(gstr2b_rows)
    statement = _group(active, "recipient_gstin")
    results = []
    for row, reason, original, signed_paise in adjustments:
        key = identity(row, "recipient_gstin")
        client, vendor, invoice = key
        results.append(ReconciliationResult(
            invoice, vendor, client, None, 0, None,
            reason or "Statement credit/debit note excluded from exposure.",
            reconciliation_id(key, None, row), 1, None, row.get("gstr2b_id"),
            flag_type="QUARANTINED_ADJUSTMENT" if reason else None,
            validation_error=reason, gstin_source="gstr2b" if reason else None,
            is_credit_adjustment=reason is None,
            b_adjustment_itc=rupees(signed_paise) if signed_paise is not None else None,
            document_section=row["document_section"],
            original_gstr2b_id=original.get("gstr2b_id") if original else None,
            adjustment_itc_paise=signed_paise,
        ))
    for key in dict.fromkeys([*purchase, *statement]):
        pr_group = sorted(purchase[key], key=lambda row: (not _valid_amounts(row, "total_itc_claimed"), *_source_order(row, "invoice_id")))
        b_group = sorted(statement[key], key=lambda row: (not _valid_amounts(row, "itc_available"), *_source_order(row, "gstr2b_id")))
        paired = bool(pr_group and b_group and _eligible_key(key))
        for index, row in enumerate(pr_group, 1):
            counterpart = b_group[0] if index == 1 and paired else None
            results.append(score_invoice(row, counterpart, len(pr_group), occurrence_index=index))
        for index, row in enumerate(b_group[int(paired):], len(pr_group) + 1):
            results.append(score_invoice(None, row, occurrence_index=index))
    if len({row.reconciliation_id for row in results}) != len(results):
        raise ValueError("Duplicate source row identity. Provide distinct immutable source row IDs.")
    return results


def get_data_quality_flags(results):
    return [row for row in results if row.flag_type is not None]
