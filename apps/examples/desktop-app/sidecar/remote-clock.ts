// Remote Hubs stamp sessions and messages with their own clock. Translate those
// stamps only for data shown in the UI: anything sent back to the remote Hub must
// keep its original values, or the shift would be persisted and applied again.

export type RemoteClockBinding = {
	kind: string;
	remote?: { clockOffsetMs?: number } | null;
};

function clockOffsetFor(binding: RemoteClockBinding): number {
	if (binding.kind !== "ssh") {
		return 0;
	}
	const offset = binding.remote?.clockOffsetMs;
	return typeof offset === "number" && Number.isFinite(offset) ? offset : 0;
}

export function toLocalTimestamp<T>(value: T, offsetMs: number): T {
	if (!Number.isFinite(offsetMs) || offsetMs === 0) {
		return value;
	}
	if (typeof value === "number") {
		return (Number.isFinite(value) ? value + offsetMs : value) as T;
	}
	if (typeof value !== "string" || value === "") {
		return value;
	}
	if (/^\d+$/.test(value.trim())) {
		return String(Number(value) + offsetMs) as T;
	}
	const parsed = Date.parse(value);
	if (Number.isFinite(parsed)) {
		return new Date(parsed + offsetMs).toISOString() as T;
	}
	return value;
}

const SESSION_TIME_KEYS = [
	"startedAt",
	"endedAt",
	"updatedAt",
	"createdAt",
	"lastActivityAt",
] as const;

export function toLocalSessionRecord<T extends object>(
	record: T,
	binding: RemoteClockBinding,
): T {
	const offsetMs = clockOffsetFor(binding);
	if (!offsetMs) {
		return record;
	}
	const source = record as Record<string, unknown>;
	const copy: Record<string, unknown> = { ...source };
	for (const key of SESSION_TIME_KEYS) {
		if (Object.hasOwn(source, key)) {
			copy[key] = toLocalTimestamp(source[key], offsetMs);
		}
	}
	return copy as T;
}

const MESSAGE_TIME_KEYS = ["ts", "createdAt"] as const;

export function toLocalMessages<T>(
	messages: T[],
	binding: RemoteClockBinding,
): T[] {
	const offsetMs = clockOffsetFor(binding);
	if (!offsetMs) {
		return messages;
	}
	return messages.map((entry) => {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
			return entry;
		}
		const source = entry as Record<string, unknown>;
		const copy: Record<string, unknown> = { ...source };
		for (const key of MESSAGE_TIME_KEYS) {
			if (Object.hasOwn(source, key)) {
				copy[key] = toLocalTimestamp(source[key], offsetMs);
			}
		}
		return copy as T;
	});
}
