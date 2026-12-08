import { dirname } from "node:path";

export function formatSkillRoot(filePath: string): string {
	const root = dirname(filePath)
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");
	return `<skill-root>${root}</skill-root>`;
}
