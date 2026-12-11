https://learn-mcp-step-01.liaqat-mcp.workers.dev/mcp

## What this is

A minimal Stockroom hello-world remote MCP server on Cloudflare Workers, served over Streamable HTTP at `/mcp` with no auth.

## Tools

- `greet`: returns a friendly greeting for a person. Input: required `name` string (1-80 characters).
- `get_time`: returns the current date and time in a time zone. Input: optional `timezone` string (IANA name such as `Asia/Karachi`, defaults to `UTC`).

## Run locally

```bash
npm install
npm run dev
```

Local MCP endpoint: `http://localhost:5173/mcp` (the URL `cf dev` prints).

## Test

- `npm run typecheck` — ran `cf workers types && tsc`; passed.
- `npm test` — ran 3 tests with the Cloudflare Vitest plugin; all passed, including the 20 concurrent `greet` call test (each response matched its own name).
- MCP Inspector — pointed at the local `/mcp` URL to list tools and call `greet` and `get_time`; both returned the expected results.

## Deploy

```bash
npx cf auth login
npx cf deploy
```

Deployed to the `workers.dev` subdomain `liaqat-mcp` as `learn-mcp-step-01`.

## Connected clients

- Claude: added as a custom connector. Screenshot: `claude.png` (connector screenshot: `claude-connector.png`).
- ChatGPT: added as a custom MCP server. Screenshot: `chatgpt.png` (connector screenshot: `chatgpt-connector.png`).

What I learned: I deployed a remote MCP server on Cloudflare Workers, and the server must be created fresh for each request.
What was hard and how I got past it: the Cloudflare subdomain page gave a 404, and I found the subdomain under Workers & Pages.
What I will learn next on my own: how to add login (auth) to the server in the next steps.
