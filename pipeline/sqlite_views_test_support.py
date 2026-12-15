from datetime import datetime
import hashlib
import re
import sqlite3
from pathlib import Path

from pipeline.gstr2b_adjustments import FIELDS

ROOT = Path(__file__).resolve().parents[1]
DATASET = "decisionforge-501312.gst_notices."
PR_FIELDS = ("invoice_id", "client_gstin", "vendor_gstin", "vendor_name", "invoice_number", "invoice_date",
             "taxable_value", "cgst", "sgst", "igst", "total_itc_claimed", "source_row_number", "scored_at")
B_FIELDS = ("gstr2b_id", "recipient_gstin", "vendor_gstin", "invoice_number", "invoice_date",
            "taxable_value", "cgst", "sgst", "igst", "itc_available", "filing_period", "source_row_number", "scored_at", *FIELDS)
MONEY = {"taxable_value", "cgst", "sgst", "igst", "total_itc_claimed", "itc_available"}



_SQL_TOKEN = re.compile(
    r"""(?P<comment>--[^\n]*|\#[^\n]*|/\*[\s\S]*?\*/)|(?P<space>\s+)|"""
    r"""(?P<identifier>\x60(?:\\[\s\S]|[^\x60\\])*\x60)|"""
    r"""(?P<literal>(?P<prefix>(?i:br|rb|r|b))?(?P<quote>\x27{3}|\x22{3}|\x27|\x22)"""
    r"""(?P<body>(?:\\[\s\S]|(?!(?P=quote))[^\\])*)(?P=quote))|"""
    r"""(?P<word>[A-Za-z_][A-Za-z0-9_]*)|(?P<symbol>==|::|/\*|[\s\S])"""
)
_SQL_ESCAPE = re.compile(r"""\\(["'\x60?\\abfnrtv]|[0-7]{3}|[xX][0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8})""")
_ESCAPED_CHARS = dict(zip("abfnrtv", "\a\b\f\n\r\t\v", strict=True))
_SQLITE_STATEMENT = re.compile(r"(?:^|;)\s*(PRAGMA\b|CREATE\s+VIRTUAL\s+TABLE\b|INSERT\s+OR\s+(?:REPLACE|IGNORE)\b)", re.I)


def _invalid_sql(sql, offset, reason):
    line = sql.count("\n", 0, offset) + 1
    column = offset - sql.rfind("\n", 0, offset)
    raise ValueError(f"Invalid GoogleSQL at {line}:{column}: {reason}")


def _literal_body(sql, token):
    body = token["body"]
    if len(token["quote"]) == 1 and ("\n" in body or "\r" in body):
        _invalid_sql(sql, token.start(), "single-line literal contains a newline")
    if "r" in (token["prefix"] or "").lower():
        return body

    def decode(match):
        escape = match[1]
        if escape[0] in "xXuU01234567" and len(escape) > 1:
            value = int(escape, 8) if escape[0].isdigit() else int(escape[1:], 16)
            if value > 0x10FFFF or 0xD800 <= value <= 0xDFFF or (escape[0].isdigit() and value > 0xFF):
                _invalid_sql(sql, token.start("body") + match.start(), "escape is out of range")
            return chr(value)
        return _ESCAPED_CHARS.get(escape, escape)

    parts = []
    cursor = 0
    for backslash in re.finditer(r"\\", body):
        if backslash.start() < cursor:
            continue
        match = _SQL_ESCAPE.match(body, backslash.start())
        if match is None:
            _invalid_sql(sql, token.start("body") + backslash.start(), "unrecognized backslash escape")
        parts.extend((body[cursor:backslash.start()], decode(match)))
        cursor = match.end()
    parts.append(body[cursor:])
    return "".join(parts)


def _google_sql_tokens(sql):
    tokens = list(_SQL_TOKEN.finditer(sql))
    literal_end = None
    masked = []
    for token in tokens:
        text = token[0]
        if token["literal"] is not None:
            if literal_end == token.start():
                _invalid_sql(sql, token.start(), "adjacent quoted literals require whitespace or a comment")
            _literal_body(sql, token)
            literal_end = token.end()
        elif token["symbol"] in ("'", '"', chr(96), "/*"):
            _invalid_sql(sql, token.start(), "unterminated literal, identifier or comment")
        elif token["symbol"] in ("==", "::"):
            _invalid_sql(sql, token.start(), f"unexpected operator {text}")
        masked.append(" " * len(text) if any(token[name] is not None for name in
                                              ("literal", "identifier", "comment")) else text)
    unsupported = _SQLITE_STATEMENT.search("".join(masked))
    if unsupported:
        _invalid_sql(sql, unsupported.start(1), f"unsupported statement {unsupported[1]}")
    return tokens


def validate_google_sql(sql):
    """Static lexical guard for the migration files, not a native BigQuery parser."""
    _google_sql_tokens(sql)


def _sqlite_sql(sql):
    parts = []
    for token in _google_sql_tokens(sql):
        if token["literal"] is None:
            parts.append(token[0])
            continue
        if "b" in (token["prefix"] or "").lower():
            raise ValueError("The SQLite parity shim does not emulate GoogleSQL byte literals")
        value = _literal_body(sql, token)
        parts.append("'" + value.replace("'", "''") + "'")
    return "".join(parts)



class CountIf:
    def __init__(self):
        self.total = 0

    def step(self, value):
        self.total += bool(value)

    def finalize(self):
        return self.total


def open_views(purchase, statement):
    """Execute canonical view queries in SQLite, adapting only dialect primitives."""
    sql = _sqlite_sql((ROOT / "pipeline" / "bigquery_views.sql").read_text(encoding="utf-8"))
    db = sqlite3.connect(":memory:")
    db.row_factory = sqlite3.Row
    db.create_function("REGEXP_CONTAINS", 2, lambda value, pattern: bool(re.search(pattern, value)) if value else None)
    def format_date(_pattern, value):
        if value is None:
            return None
        text = str(value).strip()
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", text):
            return None
        try:
            parsed = datetime.strptime(text, "%Y-%m-%d")
            return f"{parsed.year:04d}-{parsed.month:02d}"
        except (ValueError, TypeError):
            return None
    db.create_function("FORMAT_DATE", 2, format_date)
    db.create_function("SHA256", 1, lambda value: hashlib.sha256(value.encode("utf-8")).digest())
    db.create_function("TO_HEX", 1, lambda value: value.hex())
    db.create_aggregate("COUNTIF", 1, CountIf)
    for table, fields, rows in (("purchase_register_raw", PR_FIELDS, purchase), ("gstr2b_raw", B_FIELDS, statement)):
        columns = ", ".join(f"{key} {'INTEGER' if key in ('source_row_number', 'itc_paise') else 'REAL' if key in MONEY else 'TEXT'}" for key in fields)
        db.execute(f"CREATE TABLE {table} ({columns})")
        placeholders = ", ".join("?" for _ in fields)
        db.executemany(f"INSERT INTO {table} VALUES ({placeholders})",
                       [[None if row.get(field) == "" else row.get(field) for field in fields] for row in rows])

    sql = sql.replace(DATASET, "").replace("CREATE OR REPLACE VIEW", "CREATE VIEW")
    sql = sql.replace("TO_JSON_STRING([", "JSON_ARRAY(").replace("])))) AS reconciliation_id", ")))) AS reconciliation_id")
    sql = sql.replace(" AS STRING)", " AS TEXT)")
    db.executescript(sql)
    return db
