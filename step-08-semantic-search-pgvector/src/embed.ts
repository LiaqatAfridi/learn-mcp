/**
 * Embeddings for step 08. The same model embeds passages and questions: vectors
 * from two models cannot be compared (book lesson 19.14).
 *
 * In production the Worker's `AI` binding runs bge-m3 (1,024 dimensions).
 * Unit tests and CI set EMBED_TEST_MODEL to use a deterministic lexicon
 * embedder of the same dimension, so they need no network or Cloudflare login.
 */
export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const EMBEDDING_DIMENSIONS = 1024;
export const TEST_EMBEDDING_MODEL = "test-lexicon-v1";

export type EmbedderEnv = {
	AI?: Ai;
	EMBED_TEST_MODEL?: string;
};

export type EmbeddingResult = {
	model: string;
	vectors: number[][];
};

/** Fail loudly on a wrong vector count or dimension: a vector(1024) column
 * would reject a mismatched insert, and mixing models silently ruins search. */
export function assertVectors(vectors: number[][], count: number, model: string): void {
	if (vectors.length !== count) {
		throw new Error(`${model} returned ${vectors.length} embeddings for ${count} text(s).`);
	}
	for (const [index, vector] of vectors.entries()) {
		if (vector.length !== EMBEDDING_DIMENSIONS) {
			throw new Error(
				`${model} returned ${vector.length} dimensions for text ${index}; expected ${EMBEDDING_DIMENSIONS}.`,
			);
		}
		if (vector.some((value) => !Number.isFinite(value))) {
			throw new Error(`${model} returned a non-finite number for text ${index}.`);
		}
	}
}

/**
 * Deterministic concept-lexicon embedder for tests and CI, mirroring the book's
 * `test-lexicon-v1` stand-in (lesson 19.14): a small fixed list of meanings,
 * each with its own dimension, so related words land together and no hash
 * collision can mix unrelated rules. Unknown words contribute nothing, so an
 * off-topic question has no concept in common with the policies.
 */
const CONCEPTS = [
	"discount", "percent", "rebate", "promotion", "approval", "new", "first", "order", "volume", "combine",
	"return", "refund", "opened", "unopened", "defective", "damaged", "inspection", "shipping", "perishable", "cold",
	"vaccine", "credit", "terms", "payment", "invoice", "overdue", "interest", "hold", "limit", "signoff",
	"net", "day", "week", "month", "customer", "enterprise", "finance", "sales", "director", "account",
	"executive", "controller", "lead", "written", "spec", "replace", "seal", "delivery", "receipt", "check",
	"plan", "annual", "stockroom", "error", "paid", "units", "original", "method", "food", "item",
] as const;

const DIMENSION = new Map<string, number>(CONCEPTS.map((concept, index) => [concept, index]));

const PHRASES: Record<string, string[]> = {
	"first order": ["first", "order"],
	"first-order": ["first", "order"],
	"business days": ["day"],
	"six weeks": ["week"],
	"written specification": ["written", "spec"],
	"written approval": ["written", "approval"],
	"written sign-off": ["written", "signoff"],
	"sign off": ["signoff"],
	"credit limit": ["credit", "limit"],
	"placed on hold": ["hold"],
	"take back": ["return"],
	"send back": ["return"],
	"pay back": ["refund"],
	"at most": ["limit"],
	"more than": ["limit"],
	"above": ["limit"],
	"capped at": ["limit"],
	"on receipt": ["receipt"],
	"cold-chain": ["cold", "perishable"],
	"cold chain": ["cold", "perishable"],
};

const WORDS: Record<string, string[]> = {
	po: ["order"], "purchase": ["order"], "orders": ["order"],
	discount: ["discount"], discounts: ["discount"], off: ["discount"], rebate: ["rebate", "discount"],
	promotions: ["promotion"], promotion: ["promotion"],
	biggest: ["limit"], highest: ["limit"], maximum: ["limit"], cap: ["limit"], capped: ["limit"],
	approval: ["approval"], approve: ["approval"], approved: ["approval"],
	signoff: ["signoff", "approval"], "sign-off": ["signoff", "approval"], sign: ["signoff"],
	new: ["new"], first: ["first"], volume: ["volume"], combined: ["combine"], combine: ["combine"],
	percent: ["percent"], "%": ["percent"], "10%": ["percent"], "15%": ["percent"], "20%": ["percent"],
	return: ["return"], returns: ["return"], refund: ["refund", "return"], refunds: ["refund", "return"],
	opened: ["opened"], unopened: ["unopened"], defective: ["defective"], damaged: ["damaged"],
	inspection: ["inspection"], inspect: ["inspection"], shipping: ["shipping"], ship: ["shipping"],
	perishable: ["perishable"], cold: ["cold"], freezer: ["cold"], cooler: ["cold"], vaccine: ["vaccine"],
	vaccines: ["vaccine"], food: ["food"], biscuits: ["food"], items: ["item"], item: ["item"],
	credit: ["credit"], terms: ["terms"], payment: ["payment"], pay: ["payment"], invoice: ["invoice"],
	invoices: ["invoice"], overdue: ["overdue"], late: ["overdue"], interest: ["interest"], hold: ["hold"],
	limit: ["limit"], limits: ["limit"], net: ["net"], day: ["day"], days: ["day"], week: ["week"],
	weeks: ["week"], month: ["month"], months: ["month"], due: ["day"],
	customer: ["customer"], customers: ["customer"], business: ["customer"], enterprise: ["enterprise"],
	finance: ["finance"], sales: ["sales"], director: ["director"], account: ["account"],
	executive: ["executive"], controller: ["controller"], lead: ["lead"], written: ["written"],
	spec: ["spec"], specification: ["spec"], replaced: ["replace"], replacement: ["replace"],
	seal: ["seal"], delivery: ["delivery"], delivered: ["delivery"], receipt: ["receipt"],
	check: ["check"], plan: ["plan"], annual: ["annual"], stockroom: ["stockroom"],
	error: ["error"], paid: ["paid"], units: ["units"], original: ["original"], method: ["method"],
};

/** Replace known phrases before tokenising so paraphrases line up. */
function normalise(text: string): string {
	let out = text.toLowerCase().replace(/[^a-z0-9%]+/g, " ").trim();
	for (const [phrase, concepts] of Object.entries(PHRASES)) {
		const pattern = new RegExp(`\\b${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g");
		out = out.replace(pattern, " " + concepts.join(" ") + " ");
	}
	return out;
}

/** Deterministic 1,024-dimension concept embedder for tests and CI. */
export function testEmbed(texts: string[]): number[][] {
	return texts.map((text) => {
		const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
		for (const token of normalise(text).split(/\s+/)) {
			for (const concept of WORDS[token] ?? []) {
				const index = DIMENSION.get(concept);
				if (index !== undefined) vector[index]! += 1;
			}
		}
		const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
		if (norm === 0) {
			// An unused dimension keeps cosine distance defined (0 similarity) and
			// avoids pgvector's NaN for a zero vector.
			vector[EMBEDDING_DIMENSIONS - 1] = 1;
		} else {
			for (let i = 0; i < vector.length; i += 1) vector[i] = Number((vector[i]! / norm).toFixed(6));
		}
		return vector;
	});
}

/** Embed one or more texts through the Worker's AI binding, or through the
 * deterministic test model when EMBED_TEST_MODEL is set. */
export async function embedTexts(env: EmbedderEnv, texts: string[]): Promise<EmbeddingResult> {
	if (texts.length === 0) return { model: env.EMBED_TEST_MODEL ? TEST_EMBEDDING_MODEL : EMBEDDING_MODEL, vectors: [] };
	const model = env.EMBED_TEST_MODEL ? TEST_EMBEDDING_MODEL : EMBEDDING_MODEL;
	const vectors = env.EMBED_TEST_MODEL
		? testEmbed(texts)
		: await (async () => {
			if (!env.AI) throw new Error("AI binding is missing; cannot embed with " + EMBEDDING_MODEL);
			const result = (await env.AI.run(EMBEDDING_MODEL, { text: texts })) as { data?: number[][] };
			if (!Array.isArray(result?.data)) throw new Error(`${EMBEDDING_MODEL} returned no data array.`);
			return result.data;
		})();
	assertVectors(vectors, texts.length, model);
	return { model, vectors };
}

/** pgvector literal for a 1,024-number vector, passed as a bound parameter. */
export function vectorLiteral(vector: number[]): string {
	return `[${vector.map((value) => value.toFixed(6)).join(",")}]`;
}

export type Passage = { line: number; content: string };

/** Split a policy file into one passage per numbered rule. A rule is what a
 * person cites, so a match, a citation and an answer all refer to one rule.
 * Line numbers are 1-based in the document text (title and blanks count). */
export function splitPolicyDocument(content: string): Passage[] {
	const lines = content.replace(/\r\n/g, "\n").split("\n");
	const passages: Passage[] = [];
	let current: Passage | undefined;
	for (let i = 0; i < lines.length; i += 1) {
		const text = lines[i]!.trim();
		const isRule = /^\d+[.)]\s+\S/.test(text);
		if (isRule) {
			if (current) passages.push(current);
			current = { line: i + 1, content: text };
		} else if (current && text) {
			// A continuation line belongs to the rule above it.
			current.content += " " + text;
		}
	}
	if (current) passages.push(current);
	return passages;
}
