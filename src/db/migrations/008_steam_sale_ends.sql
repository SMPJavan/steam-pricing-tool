-- When the discount seen at the last check ends (Steam's discount_end_date). The price is rechecked once it
-- passes, and until then the summary shows the regular price instead of the expired sale.
ALTER TABLE steam_price_checks ADD COLUMN sale_ends_at timestamptz;
