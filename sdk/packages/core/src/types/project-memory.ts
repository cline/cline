export type ProjectMemoryCategory =
	| "architecture"
	| "technical-decision"
	| "project-convention"
	| "completed-task"
	| "known-issue";

export type ProjectMemoryProvenance =
	| "user"
	| "agent-approved"
	| "tool-observed";

export interface ProjectMemoryRecord {
	id: string;
	workspaceId: string;
	category: ProjectMemoryCategory;
	title: string;
	content: string;
	provenance: ProjectMemoryProvenance;
	createdAt: string;
	updatedAt: string;
}

export interface ProjectMemoryCreateInput {
	category: ProjectMemoryCategory;
	title: string;
	content: string;
	provenance: ProjectMemoryProvenance;
}

export type ProjectMemoryUpdateInput = Partial<ProjectMemoryCreateInput>;

export interface ProjectMemoryExport {
	schemaVersion: 1;
	workspaceId: string;
	exportedAt: string;
	records: ProjectMemoryRecord[];
}

export interface ProjectMemoryStore {
	init(): void;
	close(): void;
	create(workspaceId: string, input: ProjectMemoryCreateInput): ProjectMemoryRecord;
	get(workspaceId: string, recordId: string): ProjectMemoryRecord | undefined;
	list(workspaceId: string, limit?: number): ProjectMemoryRecord[];
	update(workspaceId: string, recordId: string, input: ProjectMemoryUpdateInput): ProjectMemoryRecord | undefined;
	delete(workspaceId: string, recordId: string): boolean;
	export(workspaceId: string): ProjectMemoryExport;
	clearWorkspace(workspaceId: string): number;
}
