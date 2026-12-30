ALTER TABLE stock_transactions ADD COLUMN reinvestment INTEGER NOT NULL DEFAULT 0
  CHECK (reinvestment = 0 OR (reinvestment = 1 AND kind = 'A' AND units > 0 AND price_minor = 0 AND total_cents = 0));
ALTER TABLE stock_transactions ADD COLUMN dividend_id INTEGER REFERENCES stock_dividends(id) ON DELETE SET NULL
  CHECK (dividend_id IS NULL OR reinvestment = 1);
CREATE UNIQUE INDEX stock_reinvestment_dividend ON stock_transactions(dividend_id) WHERE dividend_id IS NOT NULL;
