-- 0009_pgvector.sql
-- Search by meaning lives inside the same Neon database, under the same forced
-- row-level security as every other business table. The company (org_id) and the
-- vector share a row: that is what lets the database narrow to one company
-- before searching by distance (book lesson 19.13).
create extension if not exists vector;

create table if not exists sales.policy_documents (
  org_id text not null,
  document_id text not null,
  title text not null,
  file text not null,
  updated_at timestamptz not null default now(),
  primary key (org_id, document_id)
);

create table if not exists sales.policy_passages (
  org_id text not null,
  document_id text not null,
  line integer not null check (line > 0),
  content text not null,
  embedding vector(1024) not null,
  embedding_model text not null,
  primary key (org_id, document_id, line),
  foreign key (org_id, document_id)
    references sales.policy_documents (org_id, document_id) on delete cascade
);

-- One plain sentence per sample product, so product descriptions can be
-- embedded and searched by meaning as well as exact names.
alter table sales.products add column if not exists description text;
alter table sales.products add column if not exists description_embedding vector(1024);
alter table sales.products add column if not exists description_model text;

update sales.products set description = case product_name
  when 'Basmati Rice 5kg' then 'A five-kilogram bag of fragrant long-grain basmati rice for everyday meals.'
  when 'Sunflower Oil 1L' then 'One litre of refined sunflower cooking oil for frying and baking.'
  when 'Wheat Flour 10kg' then 'A ten-kilogram sack of wheat flour for bread and general baking.'
  when 'Green Tea 100g' then 'A hundred-gram packet of loose-leaf green tea for hot drinks.'
  when 'Chocolate Biscuits 200g' then 'A two-hundred-gram pack of chocolate-coated biscuits for snacks.'
  when 'Laundry Detergent 1kg' then 'A one-kilogram box of household laundry detergent for washing clothes.'
  else description
end
where org_id = 'demo' and description is null;

-- Cold-chain items give product search by meaning a realistic example
-- ("something for keeping vaccines cold") without changing the sales tables'
-- design; they are demo rows like the other sample products.
insert into sales.categories (org_id, category, category_description)
values ('demo', 'Cold Chain', 'Temperature-controlled storage and transport supplies')
on conflict (org_id, category) do nothing;

insert into sales.products (org_id, product_name, category, list_price, description)
values
  ('demo', 'Vaccine Cooler Box 12L', 'Cold Chain', 850.00,
   'A twelve-litre insulated cooler box for keeping vaccines and medicines cold during transport.'),
  ('demo', 'Insulated Cold Pack 500g', 'Cold Chain', 180.00,
   'A reusable frozen gel pack for keeping vaccine coolers at a safe temperature on delivery rounds.')
on conflict (org_id, product_name) do nothing;

-- Same forced RLS as 0007: USING and WITH CHECK on current_setting, set for one
-- transaction by forTenant. No policy ever takes a company id from a tool.
alter table sales.policy_documents enable row level security;
alter table sales.policy_documents force row level security;
create policy tenant_isolation on sales.policy_documents for all to public
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

alter table sales.policy_passages enable row level security;
alter table sales.policy_passages force row level security;
create policy tenant_isolation on sales.policy_passages for all to public
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));

grant select, insert, update, delete on sales.policy_documents, sales.policy_passages to learn_mcp_connector;
revoke truncate on sales.policy_documents, sales.policy_passages from public, learn_mcp_connector;
