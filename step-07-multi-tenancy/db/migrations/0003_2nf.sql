-- 0003_2nf.sql
-- Rule: every non-key column depends on the whole key, not part of it.
-- Key of staging.sales_1nf is (org_id, order_id, product_name). Broken columns:
--   order_date, customer_name, customer_email, customer_city -> (org_id, order_id)
--   category -> (org_id, product_name)
-- Each fact moves to the table whose key it describes. org_id is in every key,
-- so a foreign key can never cross from one company to another.

create schema if not exists sales;

create table sales.customers (
  org_id text not null,
  customer_email text not null,
  customer_name text not null check (length(customer_name) > 0),
  customer_city text not null check (length(customer_city) > 0),
  primary key (org_id, customer_email),
  constraint customers_email_shape check (customer_email like '%@%')
);

-- The spreadsheet gave Karachi Foods two cities. Normalization forces one
-- answer: keep the city that appears on the most order lines.
insert into sales.customers (org_id, customer_email, customer_name, customer_city)
select distinct on (org_id, customer_email)
  org_id, customer_email, customer_name, customer_city
from (
  select org_id, customer_email, customer_name, customer_city, count(*)::int as occurrences
  from staging.sales_1nf
  group by org_id, customer_email, customer_name, customer_city
) as by_city
order by org_id, customer_email, occurrences desc, customer_city;

-- category_description is deliberately still here: it is the 3NF violation
-- that migration 0004 removes. list_price is the latest catalog price; the
-- price actually charged stays on the order line as a copy on purpose.
create table sales.products (
  org_id text not null,
  product_name text not null check (length(product_name) > 0),
  category text not null,
  list_price numeric(10,2) not null check (list_price > 0),
  category_description text not null,
  primary key (org_id, product_name)
);

insert into sales.products
  (org_id, product_name, category, list_price, category_description)
select
  org_id,
  product_name,
  category,
  unit_price,
  case category
    when 'Staples' then 'Everyday staple foods'
    when 'Beverages' then 'Drinks and hot beverages'
    when 'Cleaning' then 'Household cleaning supplies'
    when 'Snacks' then 'Snack foods'
    else 'Other goods'
  end
from (
  select distinct on (org_id, product_name) org_id, product_name, category, unit_price
  from staging.sales_1nf
  order by org_id, product_name, order_date desc
) as latest;

create table sales.orders (
  org_id text not null,
  order_id text not null,
  order_date date not null,
  customer_email text not null,
  primary key (org_id, order_id),
  constraint orders_customer_fkey
    foreign key (org_id, customer_email) references sales.customers (org_id, customer_email)
);

insert into sales.orders (org_id, order_id, order_date, customer_email)
select distinct org_id, order_id, order_date, customer_email
from staging.sales_1nf;

create table sales.order_items (
  org_id text not null,
  order_id text not null,
  product_name text not null,
  unit_price numeric(10,2) not null check (unit_price > 0),
  quantity integer not null check (quantity > 0),
  primary key (org_id, order_id, product_name),
  constraint order_items_order_fkey
    foreign key (org_id, order_id) references sales.orders (org_id, order_id),
  constraint order_items_product_fkey
    foreign key (org_id, product_name) references sales.products (org_id, product_name)
);

insert into sales.order_items (org_id, order_id, product_name, unit_price, quantity)
select org_id, order_id, product_name, unit_price, quantity
from staging.sales_1nf;
