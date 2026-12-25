-- 0001_staging_flat_sales.sql
-- A raw spreadsheet import, not a designed schema. Stockroom receives a CSV
-- with one row per order line, and every row repeats the customer's and the
-- product's details. The duplicates, the multi-product cells and the inconsistent
-- values here are deliberate: the next migrations exist to remove them.

create schema if not exists staging;

-- Everything is text because that is how a CSV arrives: a spreadsheet does not
-- enforce types, and a comma-separated cell cannot be a numeric column. There
-- is no primary key because order_id repeats for each line of one order and
-- the spreadsheet has no stable line id.
create table staging.flat_sales (
  org_id text not null,
  order_id text not null,
  order_date date not null,
  customer_name text not null,
  customer_email text not null,
  customer_city text not null,
  product_names text not null,
  categories text not null,
  unit_prices text not null,
  quantity integer not null
);

-- A year of sales (January to December 2026) for one demo company. Single-product
-- rows repeat the same customer and product facts; SO-1003, SO-1009 and SO-1016
-- put several products, categories and prices in one cell. SO-1005 gives
-- Karachi Foods the wrong city, SO-1018 gives Basmati a different price, and
-- Faisalabad Distributors appears on only one line.
insert into staging.flat_sales
  (org_id, order_id, order_date, customer_name, customer_email, customer_city,
   product_names, categories, unit_prices, quantity)
values
  ('demo', 'SO-1001', '2026-01-06', 'Karachi Foods', 'billing@karachifoods.pk', 'Karachi', 'Basmati Rice 5kg', 'Staples', '1250.00', 2),
  ('demo', 'SO-1002', '2026-01-19', 'Lahore Retail Co', 'ops@lahoreretail.pk', 'Lahore', 'Sunflower Oil 1L', 'Staples', '480.00', 5),
  ('demo', 'SO-1003', '2026-02-03', 'Islamabad Mart', 'hello@islamabadmart.pk', 'Islamabad', 'Green Tea 100g, Chocolate Biscuits 200g', 'Beverages, Snacks', '650.00, 260.00', 1),
  ('demo', 'SO-1004', '2026-02-17', 'Karachi Foods', 'billing@karachifoods.pk', 'Karachi', 'Wheat Flour 10kg', 'Staples', '890.00', 3),
  ('demo', 'SO-1005', '2026-03-04', 'Karachi Foods', 'billing@karachifoods.pk', 'Lahore', 'Basmati Rice 5kg', 'Staples', '1250.00', 1),
  ('demo', 'SO-1006', '2026-03-21', 'Lahore Retail Co', 'ops@lahoreretail.pk', 'Lahore', 'Laundry Detergent 1kg', 'Cleaning', '720.00', 2),
  ('demo', 'SO-1007', '2026-04-08', 'Islamabad Mart', 'hello@islamabadmart.pk', 'Islamabad', 'Sunflower Oil 1L', 'Staples', '480.00', 4),
  ('demo', 'SO-1008', '2026-04-22', 'Karachi Foods', 'billing@karachifoods.pk', 'Karachi', 'Green Tea 100g', 'Beverages', '650.00', 2),
  ('demo', 'SO-1009', '2026-05-05', 'Lahore Retail Co', 'ops@lahoreretail.pk', 'Lahore', 'Basmati Rice 5kg, Sunflower Oil 1L', 'Staples, Staples', '1250.00, 480.00', 1),
  ('demo', 'SO-1010', '2026-05-19', 'Islamabad Mart', 'hello@islamabadmart.pk', 'Islamabad', 'Chocolate Biscuits 200g', 'Snacks', '260.00', 6),
  ('demo', 'SO-1011', '2026-06-02', 'Karachi Foods', 'billing@karachifoods.pk', 'Karachi', 'Wheat Flour 10kg', 'Staples', '890.00', 2),
  ('demo', 'SO-1012', '2026-06-16', 'Lahore Retail Co', 'ops@lahoreretail.pk', 'Lahore', 'Green Tea 100g', 'Beverages', '650.00', 3),
  ('demo', 'SO-1013', '2026-07-07', 'Islamabad Mart', 'hello@islamabadmart.pk', 'Islamabad', 'Laundry Detergent 1kg', 'Cleaning', '720.00', 2),
  ('demo', 'SO-1014', '2026-07-21', 'Karachi Foods', 'billing@karachifoods.pk', 'Karachi', 'Sunflower Oil 1L', 'Staples', '480.00', 4),
  ('demo', 'SO-1015', '2026-08-04', 'Lahore Retail Co', 'ops@lahoreretail.pk', 'Lahore', 'Basmati Rice 5kg', 'Staples', '1250.00', 2),
  ('demo', 'SO-1016', '2026-08-18', 'Islamabad Mart', 'hello@islamabadmart.pk', 'Islamabad', 'Wheat Flour 10kg, Laundry Detergent 1kg', 'Staples, Cleaning', '890.00, 720.00', 1),
  ('demo', 'SO-1017', '2026-09-01', 'Karachi Foods', 'billing@karachifoods.pk', 'Karachi', 'Chocolate Biscuits 200g', 'Snacks', '260.00', 5),
  ('demo', 'SO-1018', '2026-09-15', 'Lahore Retail Co', 'ops@lahoreretail.pk', 'Lahore', 'Basmati Rice 5kg', 'Staples', '1275.00', 1),
  ('demo', 'SO-1019', '2026-10-06', 'Islamabad Mart', 'hello@islamabadmart.pk', 'Islamabad', 'Green Tea 100g', 'Beverages', '650.00', 3),
  ('demo', 'SO-1020', '2026-10-20', 'Karachi Foods', 'billing@karachifoods.pk', 'Karachi', 'Laundry Detergent 1kg', 'Cleaning', '720.00', 2),
  ('demo', 'SO-1021', '2026-11-03', 'Lahore Retail Co', 'ops@lahoreretail.pk', 'Lahore', 'Wheat Flour 10kg', 'Staples', '890.00', 3),
  ('demo', 'SO-1022', '2026-11-17', 'Islamabad Mart', 'hello@islamabadmart.pk', 'Islamabad', 'Sunflower Oil 1L', 'Staples', '480.00', 2),
  ('demo', 'SO-1023', '2026-12-01', 'Karachi Foods', 'billing@karachifoods.pk', 'Karachi', 'Basmati Rice 5kg', 'Staples', '1250.00', 1),
  ('demo', 'SO-1024', '2026-12-14', 'Faisalabad Distributors', 'sales@faisalabad.dist.pk', 'Faisalabad', 'Chocolate Biscuits 200g', 'Snacks', '260.00', 4);
