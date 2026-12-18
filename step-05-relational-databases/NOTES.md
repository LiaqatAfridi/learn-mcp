https://learn-mcp-step-05.liaqat-mcp.workers.dev/mcp

# Step 05: Relational Databases and Normal Forms with Neon

## What I built

The step 4 server now stores business data in Neon Postgres while D1 stays auth-only. The KV notes tools were replaced by three read-only sales tools over fixed SQL. Four migrations take a flat sales spreadsheet through 1NF, 2NF and 3NF, and the demo company's data is seeded into my own company so my signed-in account sees it.

## How to run it

- `npm install`, `npm run dev`, `npm test`, `npm run typecheck`, `npm run deploy`.
- `npm run db:migrate` applies the numbered files in `db/migrations/` in order to the branch named by `DATABASE_URL`. D1 auth migrations, only if needed: `npx cf d1 migrations apply <authDbId from cloudflare.config.ts>` (remote; omit no flags).
- `npm run db:seed -- --org <company-id>` copies the demo company into my own company. It reads `DATABASE_URL` from `.dev.vars` and the company id from `--org` or `SEED_ORG_ID`. Safe to re-run.
- Secret names only: `BETTER_AUTH_SECRET`, `DATABASE_URL`, `TEST_DATABASE_URL` (test-only). `BETTER_AUTH_URL` is a text binding, not a secret. No values are recorded here.

## The walkthrough

### 1NF — one value per cell, no repeating groups

`staging.flat_sales` breaks the rule in `product_names`, `categories` and `unit_prices` on SO-1003, SO-1009 and SO-1016: each cell holds a comma-separated list. The three lists are parallel, so `0002_1nf.sql` splits them with `unnest(...) WITH ORDINALITY` and joins on that position. Every product now has its own row in `staging.sales_1nf`, with a numeric price. 24 spreadsheet rows become 27. The key is `(org_id, order_id, product_name)`.

### 2NF — every non-key column depends on the whole key

With that composite key, `order_date`, `customer_name`, `customer_email` and `customer_city` depend only on `(org_id, order_id)`, and `category` depends only on `(org_id, product_name)`. `0003_2nf.sql` moves each fact to the table its key describes:

- `sales.customers`, key `(org_id, customer_email)` — the spreadsheet gave Karachi Foods two cities. Normalization forces one answer, so we kept the city on the most order lines: Karachi (8) rather than Lahore (1).
- `sales.products`, key `(org_id, product_name)` — keeps `category` and, for now, `category_description`. `list_price` is the most recent sale price, 1250.00 for Basmati; the 1275.00 on SO-1018 is kept on its order line.
- `sales.orders`, key `(org_id, order_id)`, points to its customer.
- `sales.order_items`, key `(org_id, order_id, product_name)`, keeps `unit_price` and `quantity`.

### 3NF — no non-key column depends on another non-key column

`sales.products.category_description` depends on `category`, not on the product key. `0004_3nf.sql` creates `sales.categories`, key `(org_id, category)`, moves the description there, adds a foreign key from `products`, and drops the column. The five business tables are now `customers`, `categories`, `products`, `orders` and `order_items`. `staging.flat_sales` and `staging.sales_1nf` stay so `compare_designs` can show the anomalies.

### Tenant keys and constraints

Every business row carries `org_id`. Primary keys are composite and start with it, for example `(org_id, order_id)` and `(org_id, order_id, product_name)`. Every foreign key includes `org_id` too, so a row in one company cannot point at another company's customer, category, product or order. All business columns are NOT NULL; CHECK constraints keep quantities and prices positive and emails well-formed; the primary keys are the UNIQUE constraints.

## Entity relationships

```mermaid
erDiagram
  CUSTOMERS ||--o{ ORDERS : "org_id + customer_email"
  CATEGORIES ||--o{ PRODUCTS : "org_id + category"
  PRODUCTS ||--o{ ORDER_ITEMS : "org_id + product_name"
  ORDERS ||--o{ ORDER_ITEMS : "org_id + order_id"

  CUSTOMERS {
    text org_id PK "tenant"
    text customer_email PK
    text customer_name
    text customer_city
  }
  CATEGORIES {
    text org_id PK "tenant"
    text category PK
    text category_description
  }
  PRODUCTS {
    text org_id PK "tenant"
    text product_name PK
    text category FK
    numeric list_price
  }
  ORDERS {
    text org_id PK "tenant"
    text order_id PK
    date order_date
    text customer_email FK
  }
  ORDER_ITEMS {
    text org_id PK "tenant"
    text order_id PK
    text product_name PK
    numeric unit_price "price at time of sale"
    integer quantity
  }
```

## Why unit_price on order_items is a deliberate copy

`products.list_price` is the catalog price today. `order_items.unit_price` is the price charged on that particular sale. If the order line had no price of its own, raising the Basmati catalog price would silently rewrite last year's invoices — the exact anomaly the spreadsheet showed with 1250.00 and 1275.00. Keeping both is a deliberate, documented break from 3NF: the price is a fact about the sale, not about the product.

## Fresh-branch check

A throwaway Neon branch was emptied with `drop schema if exists sales cascade`, `drop schema if exists staging cascade` and `drop table if exists public.schema_migrations`; a catalog query confirmed no tables remained. Then `npm run db:migrate -- --from-env FRESH_DATABASE_URL` reported `4 applied, 0 already recorded`.

## Tool design

`describe_schema`, `answer_business_question` and `compare_designs` run fixed, parameterized SQL; `org_id` always comes from the verified session, never from tool input, and no tool accepts SQL. Tests run against the Neon test branch with real queries, not mocks. The cross-company test is named `another company's rows never come back for our company`, with a companion `counts are scoped to the verified company, not to the whole database`.

## Problems and fixes

- The tools first returned only a one-line summary in the text content, so Claude could not see table names or monthly rows. The full result was added to the text content, then redeployed and retested in a new chat.
- The first "fresh" branch was not empty because a child branch copies its parent; the throwaway branch was emptied before the migrations were applied.
- The first deploy needed `--secrets-file` because the Worker did not exist yet; creating the Worker first made secret updates possible.
- The `This socket has been closed` log lines are harmless workerd teardown noise after `client.end()`, not failed queries; expected closes can be logged at debug level so real drops stand out.

## Screenshots

claude.png, claude-mcp.png, chatgpt.png, chatgpt-mcp.png.

## Reflection

- What I learned: I learned that each fact should be stored once, in the table it belongs to. Customer details live in customers and product details live in products, so a city or a product name can't end up different in two rows. The one exception I chose on purpose is unit_price on order_items, because the price at the time of sale must not change when the catalog price changes later.
- What was hard and how I got past it: The hardest part was that Claude could not see my schema or my monthly revenue, even though the tools worked and the tests passed. The tools were returning only a one-line summary, so the model never received the table names or the rows. I found it when Claude told me it had no table names or monthly figures, and I fixed it by putting the full result in the text content of the tool response, then redeploying and testing again in a new chat.
- What I will learn next on my own: Before step 6 I will study how Hyperdrive pools connections to Neon, because my server opens a new database connection on every tool call and I want to understand why that matters in production.
