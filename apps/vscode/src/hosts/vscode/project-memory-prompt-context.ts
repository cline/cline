import {
	SqliteProjectMemoryStore,
	retrieveRelevantProjectMemory,
	resolveTrustedWorkspaceMemoryIdentity,
} from "@cline/core"
import { formatUntrustedProjectMemoryContext } from "@cline/shared"

export interface AppendProjectMemoryPromptContextInput {
	prompt: string
	query: string
	workspaceRoot: string
	cloudTarget: "local" | "cloud"
}

/**
 * Append read-only, workspace-scoped memory to a user prompt only after
 * explicit retrieval consent and a fresh trusted-workspace check.
 * Cloud tasks are deliberately excluded to prevent local-note disclosure.
 */
export function appendProjectMemoryPromptContext(input: AppendProjectMemoryPromptContextInput): string {
	if (input.cloudTarget !== "local" || !input.workspaceRoot.trim()) return input.prompt

	const identity = resolveTrustedWorkspaceMemoryIdentity(input.workspaceRoot)
	const store = new SqliteProjectMemoryStore()
	try {
		if (!store.isRetrievalEnabled(identity.workspaceId)) return input.prompt
		const candidates = store.list(identity.workspaceId, 500)
		const selected = retrieveRelevantProjectMemory(identity.workspaceId, input.query, candidates)
		const context = formatUntrustedProjectMemoryContext(selected.records)
		return context ? input.prompt + "\n\n" + context : input.prompt
	} finally {
		store.close()
	}
}
