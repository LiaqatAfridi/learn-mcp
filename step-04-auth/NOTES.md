https://learn-mcp-step-04.liaqat-mcp.workers.dev/mcp

Sign-in flow:
- Users add the connector in Claude or ChatGPT, which discovers the auth server at /.well-known/oauth-authorization-server and /.well-known/openid-configuration
- Better Auth initiates the OAuth 2.1 sign-in flow: user is redirected to /login with a signed oauth_query parameter
- After consent on /consent, Better Auth issues an access token bound to the MCP resource
- The token (with orgId, userId claims) is sent as Bearer auth on every /mcp request
- Tool handlers read identity from the verified token claims (orgId, userId, role)

Client registration method:
- Claude and ChatGPT use Client ID Metadata Documents (CIMD) to register with the auth server
- The auth server fetches the client's metadata document from https://chatgpt.com/oauth/client.json (ChatGPT) or similar
- CIMD plugin validates the document, rejects redirects, and caches the validated client
- This is the preferred method per the MCP 2026-07-28 spec; Dynamic Client Registration is deprecated

Tenant isolation decision:
- Every user belongs to a company (tenant) with a role (member or admin)
- Notes KV keys are prefixed per-user: org:<orgId>:user:<userId>:note:<noteId>
- Each user only sees their own notes (tools list/create/delete filter by prefix)
- Admin-only list_company_members tool checks role from membership table on every request
- Data isolation is enforced at the KV prefix level and via role checks in tool handlers

Screenshots:

![Claude connector](claude.png)

![ChatGPT connector](chatgpt.png)

Tested:
I tested sign-in and the notes tools myself on the deployed server, in Claude and in ChatGPT. Automated tests: npm test runs 34 tests; they use a fake identity and do not cover a real signed token, so the real sign-in flow was only checked by hand in the two clients.

Defence:
Defence video: <link>

MANUAL
========
1. Create the KV namespace and the D1 database:
   - npx cf kv namespaces create --title learn-mcp-step-04-notes
   - npx cf d1 create --name learn-mcp-step-04-auth --mode apac
   - Paste the printed IDs into cloudflare.config.ts (notesNamespaceId and authDbId).

2. Apply the migration to the remote D1. This command needs the D1 UUID, not the database name:
   - npx cf d1 migrations apply 7170788c-5c77-484e-82d6-b6629737b975

3. Deploy the first time, so the Worker exists and the secret can be attached to it:
   - npx cf deploy

4. Set the secret. This only works after the first deploy:
   - npx cf workers secrets update BETTER_AUTH_SECRET --type secret_text
   - Run it in your own terminal and paste the value at the prompt; do not put it in a chat or a file.

5. Deploy again so the running Worker picks up the secret:
   - npx cf deploy

Learned: The caller's identity and company must come from the verified token, never from a tool argument, so notes are stored under org and user prefixed keys and isolation is built into the key. The role is read from D1 on every request, and the server refuses a call that has no identity.
Hard (and how I got past it): The AI agent kept reporting things as done that were not, like a missing login page, an empty secret and an unapplied migration. I checked each claim with real commands (curl, d1 query, the test output) and made it fix them.
Next on my own: Step 05, then try adding SSO for a client company.
