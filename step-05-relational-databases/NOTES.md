Live /mcp URL: _(fill in after deploy)_

# Step 05: Relational Databases and Normal Forms with Neon

## The walkthrough

### 1NF — one value per cell, no repeating groups

`staging.flat_sales` breaks the rule in `product_names`, `categories` and
`unit_prices` on SO-1003, SO-1009 and SO-1016: each cell holds a comma-separated
list. The three lists are parallel, so the migration splits them with
`unnest(...) WITH ORDINALITY` and joins on that position. Every product now has
its own row in `staging.sales_1nf`, with a numeric price. 24 spreadsheet rows
become 27. The key is `(org_id, order_id, product_name)`.

### 2NF — every non-key column depends on the whole key

With that composite key, `order_date`, `customer_name`, `customer_email` and
`customer_city` depend only on `(org_id, order_id)`, and `category` depends only
on `(org_id, product_name)`. Migration `0003` moves each fact to the table its
key describes:

- `sales.customers`, key `(org_id, customer_email)` — the spreadsheet gave
  Karachi Foods two cities. Normalization forces one answer, so we kept the
  city on the most order lines: Karachi (8) rather than Lahore (1).
- `sales.products`, key `(org_id, product_name)` — keeps `category` and, for
  now, `category_description`. `list_price` is the most recent sale price,
  1250.00 for Basmati; the 1275.00 on SO-1018 is kept on its order line.
- `sales.orders`, key `(org_id, order_id)`, points to its customer.
- `sales.order_items`, key `(org_id, order_id, product_name)`, keeps `unit_price`
  and `quantity`.

### 3NF — no non-key column depends on another non-key column

`sales.products.category_description` depends on `category`, not on the product
key. Migration `0004` creates `sales.categories`, key `(org_id, category)`,
moves the description there, adds a foreign key from `products`, and drops the
column. The five business tables are now `customers`, `categories`, `products`,
`orders` and `order_items`. `staging.flat_sales` and `staging.sales_1nf` stay so
`compare_designs` can show the anomalies later.

### The copy we keep on purpose

`products.list_price` is the catalog price today. `order_items.unit_price` is
the price charged on that particular sale. If the order line had no price of
its own, raising the Basmati catalog price would silently rewrite last year's
invoices — the exact anomaly the spreadsheet showed with 1250.00 and 1275.00.
Keeping both is a deliberate, documented break from 3NF: the price is a fact
about the sale, not about the product.

### Tenant keys and constraints

Every business row carries `org_id`. Primary keys are composite and start with
it, for example `(org_id, order_id)` and `(org_id, order_id, product_name)`.
Every foreign key includes `org_id` too, so a row in one company cannot point at
another company's customer, category, product or order. All business columns
are NOT NULL; CHECK constraints keep quantities and prices positive and emails
well-formed; the primary keys are the UNIQUE constraints.

## Seed data

The migrations load a year of sales into the demo company (`org_id = 'demo'`).
To copy it into your own signed-in company, find your Better Auth organization
id and run:

```bash
npm run db:seed -- --org <your-company-id>
```

The script copies parent tables before child tables and is safe to re-run.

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

## Reflection

- What I learned:
- What was hard and how I got past it:
- What I will learn next on my own:
