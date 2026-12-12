https://learn-mcp-step-02.liaqat-mcp.workers.dev/mcp

## Screenshots

`claude.png` and `chatgpt.png` are not in this folder yet. These screenshots are saved here:

![Claude using the notes tools](claude1.png)

![Claude using the notes tools](claude2.png)

![ChatGPT using the notes tools](chatgpt1.png)

![ChatGPT using the notes tools](chatgpt2.png)

![ChatGPT using the notes tools](chatgpt3.png)

## Tested

I tested the deployed server myself in Claude and in ChatGPT with the same five prompts (save, list, get, delete, search).

Learned: Tools must be stateless on Workers, so notes live in KV and not in memory. Clear names, tight schemas, annotations like destructiveHint and recoverable errors make the model call the right tool.
Hard (and how I got past it): Setting up the KV namespace with the cf CLI and not wrangler, and a 1042 error right after deploy; I read the help output, used npx cf with --title, and retried the deploy check.
Next on my own: Step 03, then practice pagination and better error messages in my own tools.
