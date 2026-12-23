-- 0004_3nf.sql
-- Rule: no non-key column depends on another non-key column.
-- Broken column in sales.products: category_description depends on category,
-- not on the key (org_id, product_name). It moves into categories, and
-- products keeps only the category key as a foreign key.

create table sales.categories (
  org_id text not null,
  category text not null check (length(category) > 0),
  category_description text not null check (length(category_description) > 0),
  primary key (org_id, category)
);

insert into sales.categories (org_id, category, category_description)
select distinct org_id, category, category_description
from sales.products;

alter table sales.products
  add constraint products_category_fkey
  foreign key (org_id, category) references sales.categories (org_id, category);

alter table sales.products drop column category_description;
