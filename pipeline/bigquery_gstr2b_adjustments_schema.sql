-- Manual migration. Use a reviewed staging dataset first, before applying the canonical views.
ALTER TABLE `decisionforge-501312.gst_notices.gstr2b_raw`
ADD COLUMN IF NOT EXISTS document_section STRING,
ADD COLUMN IF NOT EXISTS original_document_number STRING,
ADD COLUMN IF NOT EXISTS original_document_date DATE,
ADD COLUMN IF NOT EXISTS allocated_invoice_number STRING,
ADD COLUMN IF NOT EXISTS allocated_invoice_date DATE,
ADD COLUMN IF NOT EXISTS note_type STRING,
ADD COLUMN IF NOT EXISTS itc_paise INT64,
ADD COLUMN IF NOT EXISTS adjustment_error STRING;
