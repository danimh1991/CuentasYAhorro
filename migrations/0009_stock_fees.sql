ALTER TABLE stock_transactions ADD COLUMN fee_cents INTEGER NOT NULL DEFAULT 0
  CHECK (fee_cents >= 0 AND typeof(fee_cents) = 'integer');
ALTER TABLE stock_transactions ADD COLUMN saveback INTEGER NOT NULL DEFAULT 0
  CHECK (saveback = 0 OR (saveback = 1 AND kind = 'A' AND reinvestment = 0));
ALTER TABLE stock_transactions ADD COLUMN reinvestment_price REAL;
ALTER TABLE stock_transactions ADD COLUMN reward_date TEXT;
ALTER TABLE stock_transactions ADD COLUMN reward_cents INTEGER;
ALTER TABLE stock_transactions ADD COLUMN reward_tax_cents INTEGER;
ALTER TABLE stock_transactions ADD COLUMN trade_tax_cents INTEGER NOT NULL DEFAULT 0 CHECK (trade_tax_cents >= 0);
ALTER TABLE stock_dividends ADD COLUMN withholding_cents INTEGER NOT NULL DEFAULT 0 CHECK (withholding_cents >= 0);

-- Signed cost to the investor. Sales have a negative gross cost.
CREATE VIEW stock_ledger AS
SELECT t.*, (CASE WHEN saveback=1 THEN 0 ELSE total_cents END) + fee_cents + trade_tax_cents AS net_cents
FROM stock_transactions t;
