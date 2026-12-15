import pytest

from pipeline.sqlite_views_test_support import ROOT, validate_google_sql


@pytest.mark.parametrize("filename", [
    "bigquery_views.sql",
    "bigquery_recipient_schema.sql",
    "bigquery_gstr2b_adjustments_schema.sql",
])
def test_canonical_migrations_pass_google_sql_lexical_guard(filename):
    validate_google_sql((ROOT / "pipeline" / filename).read_text(encoding="utf-8"))


@pytest.mark.parametrize(("sql", "message"), [
    ("SELECT 'Credit exceeds the allocated invoice''s available ITC.'", "adjacent quoted literals"),
    ("SELECT 'left'\"right\"", "adjacent quoted literals"),
    (r"SELECT '\q'", "unrecognized backslash escape"),
    ("SELECT 'unterminated", "unterminated literal"),
    ("SELECT 1 == 1", "unexpected operator"),
    ("SELECT 1::INT64", "unexpected operator"),
    ("PRAGMA journal_mode = WAL", "unsupported statement"),
    ("SELECT 1; /* ignored */ INSERT OR REPLACE INTO t VALUES (1)", "unsupported statement"),
])
def test_lexical_guard_rejects_invalid_google_sql(sql, message):
    with pytest.raises(ValueError, match=message):
        validate_google_sql(sql)


def test_lexical_guard_accepts_empty_and_separated_quotes_and_ignores_comments():
    validate_google_sql(
        r"""SELECT '', "invoice's ITC", 'invoice\'s ITC', r'^\d+',
        'a' /* valid separator: ''== */ 'b' -- PRAGMA is a comment
        """
    )

