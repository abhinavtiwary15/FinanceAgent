"""Read the supported TallyPrime accounting purchase voucher export profile."""

from collections import Counter
from datetime import date
from decimal import Decimal
from pathlib import Path
import re
from xml.etree.ElementTree import ParseError

from defusedxml.ElementTree import fromstring
from defusedxml.common import DefusedXmlException
from pipeline.validators import validate_gstin
from pipeline.workbook_input import MAX_FILE_BYTES, MAX_ROWS

HEADERS = ("Invoice number", "Vendor GSTIN", "Vendor name", "Invoice date",
           "Taxable value", "CGST", "SGST", "IGST")
OFFICE_FIELDS = {"CMPGSTIN", "COMPANYGSTIN"}
VOUCHER_LISTS = {"LEDGERENTRIES.LIST", "ALLLEDGERENTRIES.LIST"}
BASE_LEDGERS = {"purchase", "purchases", "purchase account", "purchase accounts"}
TAX = {
    "cgst": 0, "central tax": 0, "input cgst": 0,
    "sgst": 1, "state tax": 1, "state tax/ut tax": 1, "input sgst": 1,
    "utgst": 1, "sgst/utgst": 1,
    "igst": 2, "integrated tax": 2, "input igst": 2,
}
AMOUNT = re.compile(r"[+-]?\d{1,12}(?:\.\d{1,2})?")
SOURCE_ID = re.compile(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}(?:-[0-9a-fA-F]{4,16})?")


def _tag(node):
    return node.tag.rsplit("}", 1)[-1].upper()


def _values(node, names):
    return {child.text.strip() for child in node if _tag(child) in names and child.text and child.text.strip()}


def _field(node, *names):
    values = _values(node, set(names))
    if len(values) > 1:
        raise ValueError(f"Conflicting {names[0]} fields.")
    return next(iter(values), "")


def _date(raw, field="supplier invoice reference date"):
    if not re.fullmatch(r"\d{8}", raw):
        raise ValueError(f"The {field} must use YYYYMMDD.")
    try:
        return date(int(raw[:4]), int(raw[4:6]), int(raw[6:])).isoformat()
    except ValueError:
        raise ValueError(f"The {field} is invalid.") from None


def _amounts(voucher):
    bases, parties = [], []
    taxes = [Decimal(0), Decimal(0), Decimal(0)]
    for ledger in (node for node in voucher if _tag(node) in VOUCHER_LISTS):
        raw = _field(ledger, "AMOUNT")
        if not AMOUNT.fullmatch(raw):
            raise ValueError("A ledger amount is missing or is not a plain INR decimal.")
        amount = Decimal(raw)
        name = _field(ledger, "LEDGERNAME").casefold()
        duty = _field(ledger, "GSTDUTYHEAD").casefold()
        if _field(ledger, "ISPARTYLEDGER").casefold() == "yes":
            parties.append(amount)
        elif duty in TAX or (not duty and name in TAX):
            index = TAX[duty or name]
            if (name in TAX and TAX[name] != index) or amount > 0:
                raise ValueError("The GST duty head, ledger name or debit sign is inconsistent.")
            taxes[index] -= amount
        elif not duty and (name in BASE_LEDGERS or _field(ledger, "LEDGERGROUP").casefold() == "purchase accounts"):
            declared = _field(ledger, "GSTOVRDNASSESSABLEVALUE", "ASSESSABLEVALUE", "TAXABLEVALUE")
            if not AMOUNT.fullmatch(declared) or abs(Decimal(declared)) != -amount:
                raise ValueError("The purchase debit must agree with its explicit taxable value.")
            bases.append(amount)
        elif amount:
            raise ValueError("An unrecognized ledger affects the voucher total. Review it outside this import.")
    if len(parties) != 1 or len(bases) != 1 or bases[0] >= 0:
        raise ValueError("One supplier credit and one taxable purchase debit are required.")
    if not sum(taxes) or (taxes[2] and (taxes[0] or taxes[1])) or (not taxes[2] and taxes[0] != taxes[1]):
        raise ValueError("The voucher must show positive IGST or equal CGST and SGST/UTGST.")
    taxable = -bases[0]
    if parties[0] != taxable + sum(taxes):
        raise ValueError("Supplier credit differs from taxable value plus GST.")
    return [str(value.quantize(Decimal("0.01"))) for value in (taxable, *taxes)]


def _purchase_row(voucher):
    if _field(voucher, "ISCANCELLED").casefold() == "yes" or _field(voucher, "ISOPTIONAL").casefold() == "yes":
        raise ValueError("Cancelled and optional vouchers are excluded.")
    if any("INVENTORYENTRIES" in _tag(child) for child in voucher):
        raise ValueError("Item-wise vouchers need a separate taxable-value review.")
    reference = _field(voucher, "REFERENCE")
    if not reference or len(reference) > 120:
        raise ValueError("A supplier invoice reference is required. The internal voucher number is not used.")
    gstin = _field(voucher, "PARTYGSTIN").upper()
    if not validate_gstin(gstin)[0]:
        raise ValueError("The supplier GSTIN is missing or invalid.")
    invoice_date = _date(_field(voucher, "REFERENCEDATE"))
    return [reference, gstin, _field(voucher, "PARTYLEDGERNAME")[:240], invoice_date, *_amounts(voucher)]


def read_tally_purchase_table(filename):
    source = Path(filename)
    if not 0 < source.stat().st_size <= MAX_FILE_BYTES:
        raise ValueError("Tally XML must be non-empty and no larger than 4 MiB.")
    try:
        root = fromstring(source.read_bytes(), forbid_dtd=True)
    except (ParseError, DefusedXmlException, LookupError):
        raise ValueError("Invalid or unsupported Tally XML. DTDs and external entities are prohibited.") from None
    bodies = [child for child in root if _tag(child) == "BODY"]
    if _tag(root) != "ENVELOPE" or len(bodies) != 1:
        raise ValueError("An XML voucher export with a Tally ENVELOPE and BODY is required.")

    # Only read voucher records in Tally's direct message wrapper, excluding nested allocations.
    vouchers = [node for message in bodies[0].iter() if _tag(message) == "TALLYMESSAGE"
                for node in message if _tag(node) == "VOUCHER"]
    if not vouchers or len(vouchers) > MAX_ROWS:
        raise ValueError("A Tally export must contain between 1 and 10,000 vouchers.")

    companies = set()
    pending = [root]
    while pending:
        node = pending.pop()
        if _tag(node) == "VOUCHER":
            companies.update(gstin.upper() for gstin in _values(node, OFFICE_FIELDS))
            continue
        if _tag(node) in OFFICE_FIELDS and node.text and node.text.strip():
            companies.add(node.text.strip().upper())
        pending.extend(node)
    if len(companies) != 1 or not validate_gstin(next(iter(companies), ""))[0]:
        raise ValueError("The export must identify exactly one valid company GSTIN.")
    company = companies.pop()
    # A recipient field on each purchase voucher is required to prevent missing-company rows being pooled.
    ids = [_values(voucher, {"GUID"}) for voucher in vouchers]
    counts = Counter(guid.lower() for values in ids for guid in values)
    rows, source_rows, source_ids, issues, periods = [], [], [], [], set()
    for index, voucher in enumerate(vouchers, start=1):
        try:
            category = _field(voucher, "VOUCHERTYPENAME") or voucher.attrib.get("VCHTYPE", "")
            if category.casefold() != "purchase":
                raise ValueError("Only Purchase vouchers in the supported accounting format are imported.")
            if _field(voucher, *sorted(OFFICE_FIELDS)).upper() != company:
                raise ValueError("This purchase voucher is missing the verified company GSTIN.")
            guid = _field(voucher, "GUID")
            if not SOURCE_ID.fullmatch(guid) or counts[guid.lower()] != 1:
                raise ValueError("A unique Tally voucher GUID is required.")
            booking = _date(_field(voucher, "DATE"), "voucher booking date")
            rows.append(_purchase_row(voucher))
            periods.add(booking[:7])
            source_rows.append(index)
            source_ids.append("tally:" + guid.lower())
        except ValueError as error:
            issues.append({"row": index, "field": "tally_voucher", "problem": str(error)})
    if len(periods) > 1:
        raise ValueError("Export purchase vouchers for one booking month at a time.")
    totals = {name: format(sum((Decimal(row[index]) for row in rows), Decimal(0)), ".2f")
              for index, name in enumerate(("taxable_value", "cgst", "sgst", "igst"), start=4)}
    return {"headers": list(HEADERS), "rows": rows, "source_rows": source_rows, "source_ids": source_ids,
            "tally_source": {"company_gstin": company, "filing_period": next(iter(periods), None),
                             "total": len(vouchers), "accepted": len(rows), "skipped": len(issues),
                             "totals": totals, "issues": issues}}
