# Step 00: Readiness Check Notes

Started Wed 9 Dec 2026.

## Tool versions

| Tool | Version |
| --- | --- |
| Node.js | v24.24.0 |
| npm | 11.21.3 |
| Git | 2.53.0 |
| Wrangler | 4.172.1 |
| OpenCode | v2.4.5 |

All four commands print a version. Node was v26.13.1 at the first check, which is newer than the required 24.22.1 but not the 24 LTS line the step asks for, so I installed Node 24 with `nvm install 24`. Wrangler was not installed globally, so `npx` fetched it on demand; every step from Step 01 installs it locally in that step's own `package.json`.

## The seven checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Pass (after I push) | — |
| 2. The terminal | Pass | — |
| 3. Reading TypeScript | Pass (3 of 3) | — |
| 4. HTTP, JSON and APIs | Pass | — |
| 5. SQL basics | Pass (1 of 1) | — |
| 6. Keeping secrets safe | Pass | — |
| 7. Working with Claude in a Claude project | Not yet | — |

## Notes

- **Check 1:** forked and cloned with the `gh` CLI in WSL rather than GitHub Desktop. I read the diff and do the commit, tag and push myself; the check passes once the commit and the `step-00-done` tag are visible on my fork.
- **Check 2:** `export STOCKROOM_ENV=dev` then `echo` printed `dev`; a new tab printed nothing, because the variable lives only in the shell session that set it.
- **Check 4:** `curl -i https://api.github.com/repos/panaversity/learn-mcp` returned `HTTP/2 200`, `content-type: application/json; charset=utf-8` and `"default_branch": "main"`; a repo that does not exist returns `404`.
- **Check 6:** `.gitignore` lines 11 to 13 keep `.dev.vars` out of git: `.dev.vars`, `.dev.vars.*`, with `!.dev.vars.example` as the committed exception.
- **Check 7:** adapted for OpenCode rather than a Claude project. Still to do: approve one command and refuse another, to prove the permission gate works. On my first attempt both commands ran without a prompt, so the gate is currently auto-allowing, and that is a gap to close before Step 01.

## Reflection

What I learned: environment variables belong to one shell session, and secrets stay in git-ignored files.
What was hard and how I got past it: my Node version was 26 instead of 24, and I fixed it with nvm install 24.
What I will learn next on my own: Cloudflare Workers and how to build a remote MCP server.
