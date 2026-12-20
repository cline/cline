import type { ProjectMemoryRecord } from "../../types/project-memory";

const DEFAULT_MAX_RECORDS = 5;
const DEFAULT_MAX_CHARACTERS = 6000;
const HARD_MAX_RECORDS = 20;
const HARD_MAX_CHARACTERS = 12000;
const MAX_CANDIDATE_RECORDS = 500;
const MIN_TOKEN_LENGTH = 3;
const STOP_WORDS = new Set([
	"about", "after", "also", "and", "are", "because", "been", "before", "but", "can",
	"could", "dans", "des", "does", "for", "from", "have", "how", "into", "its", "les",
	"mais", "not", "our", "out", "que", "qui", "should", "that", "the", "their", "then",
	"there", "these", "this", "those", "through", "under", "was", "what", "when", "where",
	"which", "with", "would", "you", "your",
]);

export interface ProjectMemoryRetrievalOptions {
	maxRecords?: number;
	maxCharacters?: number;
}

export interface ProjectMemoryRetrievalResult {
	records: ProjectMemoryRecord[];
	totalCharacters: number;
}

/** Tokenize a request deterministically; this selector never calls a model or writes memory. */
function tokenize(value: string): Set<string> {
	return new Set(
		(value.toLowerCase().normalize("NFKC").match(/[\p{L}\p{N}_-]{3,}/gu) ?? [])
			.filter((token) => token.length >= MIN_TOKEN_LENGTH && !STOP_WORDS.has(token)),
	);
}

function validateLimit(value: number, name: string, maximum: number): void {
	if (!Number.isInteger(value) || value < 1 || value > maximum) {
		throw new Error(`${name} must be an integer between 1 and ${maximum}`);
	}
}

/**
 * Selects relevant records for one already-trusted workspace.
 * Workspace filtering is repeated here as a defence-in-depth boundary.
 * Returned records are copies; the persisted source is never modified.
 */
export function retrieveRelevantProjectMemory(
	workspaceId: string,
	query: string,
	records: readonly ProjectMemoryRecord[],
	options: ProjectMemoryRetrievalOptions = {},
): ProjectMemoryRetrievalResult {
	if (typeof workspaceId !== "string" || !workspaceId.trim()) {
		throw new Error("A valid workspaceId is required");
	}
	if (typeof query !== "string" || !query.trim()) {
		return { records: [], totalCharacters: 0 };
	}

	if (records.length > MAX_CANDIDATE_RECORDS) {
		throw new Error("records must contain no more than " + MAX_CANDIDATE_RECORDS + " candidates");
	}

	const maxRecords = options.maxRecords ?? DEFAULT_MAX_RECORDS;
	const maxCharacters = options.maxCharacters ?? DEFAULT_MAX_CHARACTERS;
	validateLimit(maxRecords, "maxRecords", HARD_MAX_RECORDS);
	validateLimit(maxCharacters, "maxCharacters", HARD_MAX_CHARACTERS);

	const queryTokens = tokenize(query);
	if (queryTokens.size === 0) {
		return { records: [], totalCharacters: 0 };
	}

	const ranked = records
		.filter((record) => record.workspaceId === workspaceId)
		.map((record) => {
			const titleTokens = tokenize(record.title);
			const contentTokens = tokenize(record.content);
			const categoryTokens = tokenize(record.category);
			const titleMatches = [...queryTokens].filter((token) => titleTokens.has(token));
			const contentMatches = [...queryTokens].filter((token) => contentTokens.has(token));
			const categoryMatches = [...queryTokens].filter((token) => categoryTokens.has(token));
			const score = titleMatches.length * 4 + contentMatches.length + categoryMatches.length * 2;
			return { record, score, matchedTerms: new Set([...titleMatches, ...contentMatches, ...categoryMatches]).size };
		})
		.filter((entry) => entry.score > 0 && entry.matchedTerms > 0)
		.sort((a, b) => b.score - a.score || b.record.updatedAt.localeCompare(a.record.updatedAt))
		.slice(0, maxRecords);

	const selected: ProjectMemoryRecord[] = [];
	let totalCharacters = 0;
	for (const { record } of ranked) {
		const remaining = maxCharacters - totalCharacters;
		const fixedCharacters = record.title.length;
		if (remaining <= fixedCharacters) continue;
		const content = record.content.slice(0, remaining - fixedCharacters);
		if (!content) break;
		const copy = { ...record, content };
		selected.push(copy);
		totalCharacters += copy.title.length + copy.content.length;
		if (totalCharacters >= maxCharacters) break;
	}

	return { records: selected, totalCharacters };
}
