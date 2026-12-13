https://learn-mcp-step-03.liaqat-mcp.workers.dev/mcp

# Step 03 notes: notes as resources, and one prompt

## What I built

I copied step 02 into `step-03-resources-and-prompts/` and renamed the Worker and
server to `learn-mcp-step-03`. The four notes tools (`list_notes`, `get_note`,
`create_note`, `delete_note`) are unchanged. On top of them I added:

- a `note://{id}` resource template, so every note has an address;
- `resources/list`, filled from Workers KV with the newest notes;
- `resources/read`, returning the note's text as `text/plain`;
- a `notifications/resources/list_changed` notice when a note is created or
  deleted, sent on the handler's subscriptions bus;
- one prompt, `summarize_notes`, with an optional `tag` argument.

The handler is now created once at module scope in `src/handler.ts`, so all
requests share one subscriptions bus. The factory still builds a fresh
`McpServer` per request, and the notes still live in KV, never in memory.

## Why MCP prompts are rarely used, and how a skill differs

A prompt is a message template that **the user** picks from the client's prompt
menu. The server does not run it: the client fetches the messages with
`prompts/get` and adds them to the conversation. That makes prompts useful for a
small set of deliberate, user-invoked workflows, but most clients either hide
the menu, bury it, or do not implement prompts at all. Many users also never
notice it exists. So a prompt cannot be the way a server teaches the model a
reusable procedure.

A **skill over MCP** (step 10) works the other way around:

- **Who picks it:** the model picks a skill from its name and description, the
  same way it picks a tool. The user does not choose from a menu.
- **When it loads:** the client sees the skill's short metadata with the other
  server capabilities. The full instructions are loaded only when the model
  decides the skill applies, so they cost context only when used.
- **Why it works better across clients:** skills travel through standard MCP
  primitives that every client already handles, so the same server behaves the
  same way in Claude and ChatGPT. They also let a server ship procedures and
  supporting files, not just one block of text.

Prompts are still in the MCP specification, and this step teaches them because
they are part of the protocol. In a real product, `summarize_notes` would move to
a skill in step 10, and the prompt would remain only as an optional shortcut for
clients that show prompts.

## Tool, resource or prompt?

| Feature                           | Kind                         | Why                                                                                                                                                                                              |
| --------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `list_notes`                      | Tool                         | The model asks for a page of summaries during a conversation, chooses a limit and follows `nextCursor`. That is an action with arguments and a structured result, not context the host attaches. |
| `get_note`                        | Tool                         | The model reads one note when the user asks what it says. A tool result comes back as part of the tool call the model just made, which is the right shape for a conversational read.             |
| `create_note`                     | Tool                         | It writes data and needs input validation, so it is an action. It also returns the new id and marks itself as not read-only.                                                                     |
| `delete_note`                     | Tool                         | It is destructive and must be confirmed by the user, which the tool description and `destructiveHint` handle.                                                                                    |
| Each note at `note://{id}`        | Resource                     | The note text is data with a stable address. A user or host can attach it to the conversation, and a client can read it without asking the model to call a tool first.                           |
| `resources/list` (the note index) | Resource list                | It gives clients a browsable index of the resources this server offers. It is read-only discovery, not an action.                                                                                |
| `resources/list_changed`          | Resource subscription notice | It tells an open `subscriptions/listen` stream that the list changed. It is a hint, not content, and clients still refresh on their own schedule.                                                |
| `summarize_notes`                 | Prompt                       | It is a reusable message template that the user invokes. The server supplies instructions; the model does the summarizing with the tools and resources. It does not write or read data itself.   |

### What could move

- **`summarize_notes` should become a skill in step 10.** Prompts depend on the
  client showing a menu and on the user finding it. A skill lets the model choose
  the procedure, which is what should happen when someone says "summarize my
  notes".
- **`get_note` overlaps with the `note://{id}` resource.** Both return the same
  text. I kept both because this step is about teaching the difference, and many
  clients only surface one of them. In a later step I would keep the resource as
  the canonical read and drop `get_note` if the clients I test use resources
  well.
- **`list_notes` could also be a resource index (`notes://index`).** That is a
  reasonable addition for hosts that attach context, but it should not replace
  the tool: the tool paginates, takes a limit and returns structured summaries
  for the model to work with.
- **The list-changed notice is best effort and per Worker instance.** It reaches
  streams connected to the same handler in the same isolate. If Cloudflare runs
  another copy, a write there does not reach a listener here. That is acceptable
  for a hint. Cross-instance fan-out belongs to a later step with Durable Objects
  or Queues.

## Local verification I ran

These commands were run by the assistant on 2026-12-12 (UTC) in
`step-03-resources-and-prompts/`. Nothing was deployed and no Cloudflare
resource was created.

- `npm install` completed (201 packages added).
- `npm run typecheck` completed with no TypeScript errors.
- `npm test` reported `Test Files 1 passed (1)` and `Tests 9 passed (9)`. The
  tests cover create/read, paging, validation, deletion, the `note://{id}`
  template and list, a missing resource error, the prompt with and without
  `tag`, and the list-changed notice on an open `subscriptions/listen` stream.
- With `npm run dev` on `http://localhost:5173/`, I held a
  `subscriptions/listen` request open and, while it was open, called
  `create_note` with curl. The listen response contained:

  ```text
  event: message
  data: {"jsonrpc":"2.0","method":"notifications/subscriptions/acknowledged","params":{"notifications":{"resourcesListChanged":true},"_meta":{"io.modelcontextprotocol/subscriptionId":1}}}

  event: message
  data: {"jsonrpc":"2.0","method":"notifications/resources/list_changed","params":{"_meta":{"io.modelcontextprotocol/subscriptionId":1}}}
  ```

  The create call returned `Saved note "Curl test note" with id ...` and the
  note's structured content. This proves the notice reaches a separately opened
  stream in a local `cf dev` run.

## Screenshots

![Claude using the step 03 resources and prompt](claude.png)

![ChatGPT using the step 03 resources and prompt](chatgpt.png)

![The MCP Inspector showing the step 03 resources and prompt](inspector.png)

## Tested

I tested the deployed server myself in Claude, in ChatGPT and in the MCP Inspector, using the screenshots above.

## MANUAL

Run these yourself. The assistant did not create, deploy or publish anything.

1. Sign in to Cloudflare if you have not already:

   ```bash
   cd step-03-resources-and-prompts
   npx cf login
   ```

2. Create this step's own KV namespace and copy the ID it prints:

   ```bash
   npx cf kv namespaces create --title learn-mcp-step-03-notes
   ```

3. Paste that ID into `cloudflare.config.ts`, in
   `const notesNamespaceId = "";`, so it reads
   `const notesNamespaceId = "<the ID you copied>";`. Do not reuse step 02's
   namespace.

4. Install and check the project on your machine:

   ```bash
   npm install
   npm run typecheck
   npm test
   npm run dev
   ```

   The local server prints a URL such as `http://localhost:5173/`; the MCP
   endpoint is `/mcp` on it.

5. Deploy the Worker:

   ```bash
   npm run deploy
   ```

6. Connect both clients to the deployed server:

   - Claude: add a custom connector with the URL
     `https://learn-mcp-step-03.liaqat-mcp.workers.dev/mcp`.
   - ChatGPT: add it under ChatGPT Plugins (formerly developer mode) with the
     same URL.

7. In each client, save a note, list notes, read a note, ask for a summary (try
   both "summarize my notes" and the `summarize_notes` prompt with a tag), then
   delete the note. Save the screenshots as `claude.png` and `chatgpt.png` in
   this folder and fill in the Tested and Reflection lines above.

Live `/mcp` URL:
https://learn-mcp-step-03.liaqat-mcp.workers.dev/mcp

Learned: A tool is called by the model, a resource is attached by the user, and a prompt is picked by the user, so each one needs different design. Note text is untrusted user data, so the summarize prompt treats it as data and not as instructions.
Hard (and how I got past it): Finding where Claude shows resources and prompts, because the menus differ by client; I used the MCP Inspector to see the resource list and prompt clearly.
Next on my own: Step 04, then try making my own resource and prompt for a different kind of data.
