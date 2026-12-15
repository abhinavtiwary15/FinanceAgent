"""Resolve the documented, same-statement GSTR-2B adjustment profile."""

from collections import Counter, defaultdict
from datetime import date
from decimal import Decimal, InvalidOperation

try:
    from .validators import validate_gstin
except ImportError:
    from validators import validate_gstin

SECTIONS = ("B2BA", "CDNR", "CDNRA")
FIELDS = ("document_section", "original_document_number", "original_document_date",
          "allocated_invoice_number", "allocated_invoice_date", "note_type", "itc_paise", "adjustment_error")
MAX_PAISE = 9_000_000_000_000


def key(value):
    return str(value or "").strip().upper() or None


def paise(value):
    try:
        number = Decimal(str(value))
    except InvalidOperation:
        return None
    if not number.is_finite() or not 0 <= number <= MAX_PAISE // 100:
        return None
    rounded = number.quantize(Decimal("0.01"))
    return int(rounded * 100) if number == rounded else None


def rupees(value):
    return format(Decimal(value).scaleb(-2), ".2f")


def _scope(row):
    return key(row.get("recipient_gstin")), key(row.get("vendor_gstin")), row.get("filing_period")


def _document(row):
    return (*_scope(row), key(row.get("invoice_number")), row.get("invoice_date"))


def _reference(row, number, day):
    return (*_scope(row), key(row.get(number)), row.get(day))


def _valid(row):
    # The raw-table profile can also be loaded outside of the JSON parser.
    source = _document(row)
    try:
        period = date.fromisoformat(f"{source[2]}-01").isoformat()[:7]
        day = date.fromisoformat(str(source[4]))
    except (TypeError, ValueError):
        return False
    value = row.get("itc_paise")
    heads = [paise(row.get(field)) for field in ("cgst", "sgst", "igst")]
    return (period == source[2] and str(day) == str(source[4]) and source[3]
            and all(validate_gstin(part)[0] for part in source[:2])
            and type(value) is int and 0 <= value <= MAX_PAISE
            and paise(row.get("taxable_value")) is not None and None not in heads
            and paise(row.get("itc_available")) == value == sum(heads))


def resolve_adjustments(rows):
    """Return active statements and (row, reason, original row, signed paise) note/exception facts."""
    invoices, notes, revisions = defaultdict(list), defaultdict(list), defaultdict(list)
    invoice_rows = []
    for row in rows:
        section = row.get("document_section")
        if section == "CDNR":
            notes[_document(row)].append(row)
        elif section in ("B2BA", "CDNRA"):
            revisions[(section, *_reference(row, "original_document_number", "original_document_date"))].append(row)
        else:
            invoices[_document(row)].append(row)
            invoice_rows.append(row)

    original_note_counts = Counter(_document(row)[:-1] for group in notes.values() for row in group)
    replacements, outcomes = {}, []
    note_replacements = {}
    for (section, *original_key), candidates in revisions.items():
        originals = (invoices if section == "B2BA" else notes)[tuple(original_key)]
        for row in candidates:
            reason = row.get("adjustment_error")
            if not reason and (not _valid(row) or not all(original_key[-2:])):
                reason = "Invalid amendment detail or original reference."
            if not reason and (len(candidates) != 1 or len(originals) != 1
                               or section == "CDNRA" and original_note_counts[tuple(original_key[:-1])] != 1):
                reason = "Original document or amendment is missing or ambiguous in this filing period."
            original = originals[0] if not reason else None
            if not reason and section == "B2BA":
                if (_document(row) != tuple(original_key) and invoices.get(_document(row))) or paise(original.get("itc_available")) is None:
                    reason = "Invoice amendment conflicts with another invoice or has unusable original ITC."
                elif key(row.get("invoice_number")) != key(original.get("invoice_number")):
                    reason = "Invoice number changed; books allocation requires review."
                else:
                    replacements[id(original)] = {**row, "original_gstr2b_id": original.get("gstr2b_id")}
            if not reason and section == "CDNRA":
                if (not _valid(original) or original.get("adjustment_error")
                        or row.get("note_type") != original.get("note_type")
                        or _reference(row, "allocated_invoice_number", "allocated_invoice_date")
                        != _reference(original, "allocated_invoice_number", "allocated_invoice_date")
                        or (_document(row) != tuple(original_key) and notes.get(_document(row)))):
                    reason = "Amended note changes its type or allocation, or conflicts with another note."
                else:
                    note_replacements[id(original)] = row
            if reason:
                outcomes.append((row, reason, None, None))

    active = [replacements.get(id(row), row) for row in invoice_rows]
    allocated = defaultdict(list)
    for original in invoice_rows:
        allocated[_document(original)].append(replacements.get(id(original), original))
    # Materialize active notes before testing budget and revised identity collisions.
    active_notes = [(note_replacements.get(id(original), original), original)
                    for group in list(notes.values()) for original in group]
    counts = Counter(_document(row)[:-1] for row, _ in active_notes)
    acceptable = []
    for row, original in active_notes:
        reason = row.get("adjustment_error")
        allocation = _reference(row, "allocated_invoice_number", "allocated_invoice_date")
        suppliers = allocated.get(allocation, [])
        if not reason and (not _valid(row) or row.get("note_type") not in ("C", "D")):
            reason = "Invalid note detail or type."
        if not reason and counts[_document(row)[:-1]] != 1:
            reason = "Duplicate note identity."
        if not reason and (not all(allocation[-2:]) or len(suppliers) != 1
                           or paise(suppliers[0].get("itc_available")) is None):
            reason = "Unique eligible invoice allocation not found in this filing period."
        if reason:
            outcomes.append((row, reason, None, None))
        else:
            acceptable.append((row, original, suppliers[0]))
    charges = Counter()
    for row, _, invoice in acceptable:
        if row["note_type"] == "C":
            charges[id(invoice)] += row["itc_paise"]
    for row, original, invoice in acceptable:
        credit = row["note_type"] == "C"
        if credit and charges[id(invoice)] > paise(invoice["itc_available"]):
            outcomes.append((row, "Credit exceeds the allocated invoice's available ITC.", None, None))
        else:
            outcomes.append((row, None, original if row is not original else None,
                             (-1 if credit else 1) * row["itc_paise"]))
    return active, outcomes
