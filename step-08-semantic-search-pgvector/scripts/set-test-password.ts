import { spawnSync } from "node:child_process";
import { hashPassword } from "better-auth/crypto";

/**
 * Set a password for one of the step-08 test logins in the remote auth D1.
 * Run in your own terminal: node scripts/set-test-password.ts <email>
 * The password is read from the TTY without echo and is never printed or
 * written to a file; only Better Auth's scrypt hash reaches D1.
 */
const DB_ID = "3ecdaa5c-d856-4378-b217-8f55e743895b";
const CF = new URL("../node_modules/.bin/cf", import.meta.url).pathname;
const email = process.argv[2];
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
	throw new Error("Usage: node scripts/set-test-password.ts <email>");
}

function query(sql: string, params: string[] = []): unknown {
	// `--params` takes raw values, not a JSON array string.
	const result = spawnSync(CF, [
		"d1", "query", DB_ID, "--sql", sql,
		"--params", ...params,
	], { encoding: "utf8" });
	if (result.status !== 0) {
		throw new Error(`cf d1 query failed: ${result.stderr.replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted]")}`);
	}
	return JSON.parse(result.stdout);
}

async function readPassword(): Promise<string> {
	process.stderr.write(`Password for ${email} (not echoed): `);
	const input = process.stdin;
	const wasRaw = input.isRaw;
	if (input.isTTY) input.setRawMode(true);
	const bytes: number[] = [];
	try {
		await new Promise<void>((resolve, reject) => {
			input.on("data", (chunk: Buffer) => {
				for (const byte of chunk) {
					if (byte === 13 || byte === 10) { resolve(); return; }
					if (byte === 3) { reject(new Error("Cancelled.")); return; }
					if (byte === 127 || byte === 8) { bytes.pop(); continue; }
					bytes.push(byte);
				}
			});
			input.resume();
		});
	} finally {
		if (input.isTTY) input.setRawMode(wasRaw ?? false);
		input.pause();
		process.stderr.write("\n");
	}
	const password = Buffer.from(bytes).toString("utf8");
	if (password.length < 8) throw new Error("Use a password of at least 8 characters.");
	return password;
}

async function main(): Promise<void> {
	const users = query(`select id, email from "user" where email = ?`, [email]) as Array<{
		results?: Array<{ id: string; email: string }>;
	}>;
	const user = users[0]?.results?.[0];
	if (!user) throw new Error(`No test user with email ${email} in the auth D1.`);

	const password = await readPassword();
	const hash = await hashPassword(password);
	const now = new Date().toISOString();
	// Replace any prior credential row; the hash is sent as a bound parameter.
	const batch = [{ sql: `delete from account where "userId" = ? and "providerId" = 'credential'`, params: [user.id] }, {
		sql: `insert into "account" (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
		      values (?, ?, 'credential', ?, ?, ?, ?)`,
		params: [`acct-${user.id}`, user.id, user.id, hash, now, now],
	}];
	const result = spawnSync(CF, ["d1", "query", DB_ID, "--batch", JSON.stringify(batch)], { encoding: "utf8" });
	if (result.status !== 0) {
		throw new Error(`Could not save the password hash: ${result.stderr.replace(hash, "[redacted]")}`);
	}
	console.log(`Password set for ${email}.`);
}

main().catch((error) => {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
});
