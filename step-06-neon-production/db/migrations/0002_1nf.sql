-- 0002_1nf.sql
-- Rule: one value per cell, no repeating groups.
-- Broken columns in staging.flat_sales: product_names, categories and
-- unit_prices on SO-1003, SO-1009 and SO-1016 hold comma-separated lists.
-- The three lists are parallel: the nth product, nth category and nth price
-- belong together. WITH ORDINALITY gives us that position to join on.

create table staging.sales_1nf (
  org_id text not null,
  order_id text not null,
  order_date date not null,
  customer_name text not null,
  customer_email text not null,
  customer_city text not null,
  product_name text not null,
  category text not null,
  unit_price numeric(10,2) not null check (unit_price > 0),
  quantity integer not null check (quantity > 0),
  primary key (org_id, order_id, product_name)
);

insert into staging.sales_1nf
  (org_id, order_id, order_date, customer_name, customer_email, customer_city,
   product_name, category, unit_price, quantity)
select
  f.org_id,
  f.order_id,
  f.order_date,
  f.customer_name,
  f.customer_email,
  f.customer_city,
  btrim(p.product_name),
  btrim(c.category),
  btrim(pr.price)::numeric(10,2),
  f.quantity
from staging.flat_sales as f
cross join lateral unnest(string_to_array(f.product_names, ',')) with ordinality as p(product_name, ord)
cross join lateral unnest(string_to_array(f.categories, ',')) with ordinality as c(category, ord)
cross join lateral unnest(string_to_array(f.unit_prices, ',')) with ordinality as pr(price, ord)
where p.ord = c.ord and c.ord = pr.ord;
