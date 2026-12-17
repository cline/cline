"use client";

import {
	ANTHROPIC_DEFAULT_MODEL_ID,
	CLINE_DEFAULT_MODEL_ID,
	ONE_TIME_SCHEDULE_CRON_PATTERN,
	ONE_TIME_SCHEDULE_RUN_AT_METADATA_KEY,
} from "@cline/shared/browser";
import { Switch } from "@cline/ui";
import {
	CheckCircle2,
	ChevronDown,
	Circle,
	Clock3,
	ExternalLink,
	Pause,
	Pencil,
	Play,
	PlayIcon,
	Plus,
	RefreshCw,
	Trash2,
	XCircle,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
} from "@/components/ui/combobox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@/components/ui/tooltip";
import { useFeatureFlags } from "@/hooks/use-feature-flags";
import { toast } from "@/hooks/use-toast";
import { isClineManagedProvider } from "@/lib/cline-provider-stage";
import { desktopClient } from "@/lib/desktop-client";
import { readModelSelectionStorageFromWindow } from "@/lib/model-selection";
import { normalizeProviderId } from "@/lib/provider-id";
import {
	loadProviderModelCatalog,
	loadProviderModels,
} from "@/lib/provider-model-catalog";
import { preserveRoutineCron } from "@/lib/routine-schedule-cron";
import { routineScheduleTimezone } from "@/lib/routine-schedule-timezone";
import { cn } from "@/lib/utils";
import {
	CommandBadge,
	PageEmptyState,
	PageFrame,
	PageHeader,
} from "../page-layout";
import { ROUTINE_TEMPLATES, type RoutineTemplate } from "./routine-templates";

type DateTimeValue = number | string;

interface RoutineSchedule {
	scheduleId: string;
	name: string;
	cronPattern: string;
	timezone?: string;
	metadata?: Record<string, unknown>;
	prompt: string;
	provider?: string;
	model?: string;
	modelSelection?: {
		providerId?: string;
		modelId?: string;
	};
	mode: "act" | "plan" | "yolo";
	workspaceRoot?: string;
	cwd?: string;
	systemPrompt?: string;
	maxIterations?: number;
	timeoutSeconds?: number;
	maxParallel: number;
	enabled: boolean;
	createdAt: DateTimeValue;
	updatedAt: DateTimeValue;
	lastRunAt?: DateTimeValue;
	nextRunAt?: DateTimeValue;
	tags?: string[];
}

interface RoutineExecution {
	executionId: string;
	scheduleId: string;
	sessionId?: string;
	triggeredAt?: DateTimeValue;
	startedAt?: DateTimeValue;
	endedAt?: DateTimeValue;
	timeoutAt?: DateTimeValue;
	status?: string;
	errorMessage?: string;
}

interface RoutineUpcomingRun {
	scheduleId: string;
	name: string;
	nextRunAt: DateTimeValue;
}

interface RoutineOverviewResponse {
	schedules: RoutineSchedule[];
	activeExecutions: RoutineExecution[];
	upcomingRuns: RoutineUpcomingRun[];
	lastExecutions: RoutineExecution[];
}

const ROUTINE_OVERVIEW_POLL_INTERVAL_MS = 15_000;

// Preserve the last snapshot for navigation, but always revalidate on mount.
let routineOverviewCache: RoutineOverviewResponse | null = null;

async function fetchRoutineOverview(): Promise<RoutineOverviewResponse> {
	const response = await desktopClient.invoke<RoutineOverviewResponse>(
		"list_routine_schedules",
	);
	return {
		schedules: response.schedules ?? [],
		activeExecutions: response.activeExecutions ?? [],
		upcomingRuns: response.upcomingRuns ?? [],
		lastExecutions: response.lastExecutions ?? [],
	};
}

interface ProcessContext {
	workspaceRoot: string;
	cwd: string;
}

const FALLBACK_PROVIDER_MODELS: Record<string, string[]> = {
	cline: [CLINE_DEFAULT_MODEL_ID],
	// Anthropic's own API expects bare ids, so use the Anthropic-format
	// equivalent of CLINE_DEFAULT_MODEL_ID rather than the prefixed id.
	anthropic: [ANTHROPIC_DEFAULT_MODEL_ID],
	"openai-native": ["gpt-5.3-codex"],
	openrouter: [CLINE_DEFAULT_MODEL_ID],
	gemini: ["gemini-2.5-pro"],
};

const WEEKDAY_OPTIONS = [
	{ label: "Mon", value: "MON" },
	{ label: "Tue", value: "TUE" },
	{ label: "Wed", value: "WED" },
	{ label: "Thu", value: "THU" },
	{ label: "Fri", value: "FRI" },
	{ label: "Sat", value: "SAT" },
	{ label: "Sun", value: "SUN" },
] as const;

interface RoutineFormState {
	name: string;
	scheduleType: "daily" | "weekly" | "once";
	scheduleDate: string;
	scheduleHour: string;
	scheduleMinute: string;
	scheduleDays: string[];
	prompt: string;
	provider: string;
	model: string;
	workspaceRoot: string;
	systemPrompt: string;
	timeoutSeconds: string;
	tags: string;
	enabled: boolean;
}

function formatDateTime(value?: DateTimeValue | null): string {
	if (value === undefined || value === null) {
		return "-";
	}
	if (typeof value === "number") {
		if (!Number.isFinite(value)) {
			return "-";
		}
		const parsed = new Date(value);
		return Number.isNaN(parsed.getTime()) ? "-" : parsed.toLocaleString();
	}
	const trimmed = value.trim();
	if (trimmed.length === 0) {
		return "-";
	}
	const parsed = new Date(trimmed);
	if (Number.isNaN(parsed.getTime())) {
		return trimmed;
	}
	return parsed.toLocaleString();
}

function formatScheduleModel(schedule: RoutineSchedule): string {
	const provider =
		schedule.modelSelection?.providerId?.trim() || schedule.provider?.trim();
	const model =
		schedule.modelSelection?.modelId?.trim() || schedule.model?.trim();
	if (provider && model) {
		return `${provider}/${model}`;
	}
	return model || provider || "-";
}

function getScheduleProviderModel(schedule: RoutineSchedule): {
	provider: string;
	model: string;
} {
	return {
		provider:
			schedule.modelSelection?.providerId?.trim() ||
			schedule.provider?.trim() ||
			"cline",
		model:
			schedule.modelSelection?.modelId?.trim() ||
			schedule.model?.trim() ||
			CLINE_DEFAULT_MODEL_ID,
	};
}

function formatExecutionResult(execution?: RoutineExecution): string {
	if (!execution) {
		return "-";
	}
	const status = execution.status?.trim() || "unknown";
	const timestamp =
		execution.endedAt ?? execution.startedAt ?? execution.triggeredAt;
	const when = formatDateTime(timestamp);
	return when === "-" ? status : `${status} at ${when}`;
}

function asTrimmedFormString(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

function parseOptionalPositiveInt(value: unknown): number | undefined {
	const trimmed = asTrimmedFormString(value);
	if (!trimmed) {
		return undefined;
	}
	const parsedValue = Number.parseInt(trimmed, 10);
	if (!Number.isFinite(parsedValue) || parsedValue <= 0) {
		return undefined;
	}
	return parsedValue;
}

function parseTags(value: unknown): string[] | undefined {
	if (typeof value !== "string") {
		return undefined;
	}
	const tags = value
		.split(",")
		.map((value) => value.trim())
		.filter((value) => value.length > 0);
	return tags.length > 0 ? tags : undefined;
}

function normalizeScheduleDays(days: string[]): string[] {
	const selected = new Set(days);
	return WEEKDAY_OPTIONS.map((option) => option.value).filter((value) =>
		selected.has(value),
	);
}

function formatScheduleDays(days: string[]): string {
	const normalized = normalizeScheduleDays(days);
	if (normalized.length === WEEKDAY_OPTIONS.length) {
		return "Every day";
	}
	if (normalized.join(",") === ["MON", "TUE", "WED", "THU", "FRI"].join(",")) {
		return "Weekdays";
	}
	return normalized
		.map(
			(value) =>
				WEEKDAY_OPTIONS.find((option) => option.value === value)?.label ??
				value,
		)
		.join(", ");
}

function formatScheduleTime(hour: string, minute: string): string {
	const date = new Date();
	date.setHours(
		Number.parseInt(hour, 10) || 0,
		Number.parseInt(minute, 10) || 0,
		0,
		0,
	);
	return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function formatLocalDateInput(date: Date): string {
	const year = date.getFullYear();
	const month = String(date.getMonth() + 1).padStart(2, "0");
	const day = String(date.getDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

function formatLocalTimeInput(date: Date): string {
	const hour = String(date.getHours()).padStart(2, "0");
	const minute = String(date.getMinutes()).padStart(2, "0");
	return `${hour}:${minute}`;
}

function minimumOneTimeDateTime(now = new Date()): {
	date: string;
	time: string;
} {
	const minimum = new Date(now.getTime() + 60_000);
	minimum.setSeconds(0, 0);
	return {
		date: formatLocalDateInput(minimum),
		time: formatLocalTimeInput(minimum),
	};
}

function defaultScheduleDate(): string {
	const tomorrow = new Date();
	tomorrow.setDate(tomorrow.getDate() + 1);
	return formatLocalDateInput(tomorrow);
}

function buildRunAt(form: RoutineFormState): number | undefined {
	if (!form.scheduleDate) {
		return undefined;
	}
	const runAt = new Date(
		`${form.scheduleDate}T${form.scheduleHour.padStart(2, "0")}:${form.scheduleMinute.padStart(2, "0")}:00`,
	).getTime();
	return Number.isFinite(runAt) ? runAt : undefined;
}

function formatExecutionTimestamp(execution: RoutineExecution): string {
	return formatDateTime(
		execution.endedAt ?? execution.startedAt ?? execution.triggeredAt,
	);
}

function formatScheduleTrigger(schedule: RoutineSchedule): string {
	if (schedule.cronPattern === ONE_TIME_SCHEDULE_CRON_PATTERN) {
		return `Once · ${formatDateTime(getOneTimeScheduleRunAt(schedule))}`;
	}
	const parsed = parseCronPattern(schedule.cronPattern);
	const label =
		parsed.scheduleType === "daily"
			? `Daily · ${formatScheduleTime(parsed.scheduleHour, parsed.scheduleMinute)}`
			: `${formatScheduleDays(parsed.scheduleDays)} · ${formatScheduleTime(parsed.scheduleHour, parsed.scheduleMinute)}`;
	return schedule.timezone ? `${label} · ${schedule.timezone}` : label;
}

function getOneTimeScheduleRunAt(
	schedule: RoutineSchedule,
): number | undefined {
	const runAt = schedule.metadata?.[ONE_TIME_SCHEDULE_RUN_AT_METADATA_KEY];
	return typeof runAt === "number" && Number.isFinite(runAt)
		? runAt
		: undefined;
}

function buildCronPattern(
	days: string[],
	hour: string,
	minute: string,
): string {
	const normalizedDays = normalizeScheduleDays(days);
	if (normalizedDays.length === 0) {
		return "";
	}
	const normalizedHour = Number.parseInt(hour, 10);
	const normalizedMinute = Number.parseInt(minute, 10);
	const cronHour = Number.isFinite(normalizedHour)
		? Math.min(Math.max(normalizedHour, 0), 23)
		: 9;
	const cronMinute = Number.isFinite(normalizedMinute)
		? Math.min(Math.max(normalizedMinute, 0), 59)
		: 0;
	if (normalizedDays.length === WEEKDAY_OPTIONS.length) {
		return `${cronMinute} ${cronHour} * * *`;
	}
	return `${cronMinute} ${cronHour} * * ${normalizedDays.join(",")}`;
}

function expandCronDays(dayExpression: string | undefined): string[] {
	const raw = dayExpression?.trim().toUpperCase();
	if (!raw || raw === "*") {
		return WEEKDAY_OPTIONS.map((option) => option.value);
	}
	const values = new Set<string>();
	for (const part of raw.split(",")) {
		const trimmed = part.trim();
		if (!trimmed) continue;
		const rangeMatch = /^([A-Z]{3})-([A-Z]{3})$/.exec(trimmed);
		if (rangeMatch) {
			const start = WEEKDAY_OPTIONS.findIndex(
				(option) => option.value === rangeMatch[1],
			);
			const end = WEEKDAY_OPTIONS.findIndex(
				(option) => option.value === rangeMatch[2],
			);
			if (start >= 0 && end >= start) {
				for (let index = start; index <= end; index += 1) {
					values.add(WEEKDAY_OPTIONS[index].value);
				}
			}
			continue;
		}
		if (WEEKDAY_OPTIONS.some((option) => option.value === trimmed)) {
			values.add(trimmed);
		}
	}
	return normalizeScheduleDays([...values]);
}

function parseCronPattern(
	cronPattern: string,
): Pick<
	RoutineFormState,
	"scheduleType" | "scheduleHour" | "scheduleMinute" | "scheduleDays"
> {
	const parts = cronPattern.trim().split(/\s+/);
	const minute = Number.parseInt(parts[0] ?? "", 10);
	const hour = Number.parseInt(parts[1] ?? "", 10);
	const days = expandCronDays(parts[4]);
	return {
		scheduleType: parts[4] === "*" ? "daily" : "weekly",
		scheduleHour:
			Number.isInteger(hour) && hour >= 0 && hour <= 23 ? String(hour) : "9",
		scheduleMinute:
			Number.isInteger(minute) && minute >= 0 && minute <= 59
				? String(minute)
				: "0",
		scheduleDays: days.length > 0 ? days : ["MON", "TUE", "WED", "THU", "FRI"],
	};
}

function parseScheduleTrigger(
	schedule: RoutineSchedule,
): Pick<
	RoutineFormState,
	| "scheduleType"
	| "scheduleDate"
	| "scheduleHour"
	| "scheduleMinute"
	| "scheduleDays"
> {
	if (schedule.cronPattern === ONE_TIME_SCHEDULE_CRON_PATTERN) {
		const date = new Date(
			getOneTimeScheduleRunAt(schedule) ?? schedule.nextRunAt ?? Date.now(),
		);
		return {
			scheduleType: "once",
			scheduleDate: formatLocalDateInput(date),
			scheduleHour: String(date.getHours()),
			scheduleMinute: String(date.getMinutes()),
			scheduleDays: ["MON", "TUE", "WED", "THU", "FRI"],
		};
	}
	return {
		...parseCronPattern(schedule.cronPattern),
		scheduleDate: defaultScheduleDate(),
	};
}

export function RoutineSchedulesContent({
	onOpenSession,
}: {
	onOpenSession?: (sessionId: string) => void | Promise<void>;
}) {
	const [schedules, setSchedules] = useState<RoutineSchedule[]>(
		() => routineOverviewCache?.schedules ?? [],
	);
	const [activeExecutions, setActiveExecutions] = useState<RoutineExecution[]>(
		() => routineOverviewCache?.activeExecutions ?? [],
	);
	const [upcomingRuns, setUpcomingRuns] = useState<RoutineUpcomingRun[]>(
		() => routineOverviewCache?.upcomingRuns ?? [],
	);
	const [lastExecutions, setLastExecutions] = useState<RoutineExecution[]>(
		() => routineOverviewCache?.lastExecutions ?? [],
	);
	const [isLoading, setIsLoading] = useState(() => !routineOverviewCache);
	const [errorMessage, setErrorMessage] = useState<string | null>(null);
	const overviewRequestSequence = useRef(0);
	const overviewRefreshPending = useRef(false);
	// Sets rather than single ids: several rows can have in-flight actions at
	// once, and one action finishing must not clear another row's busy state.
	const [busyScheduleIds, setBusyScheduleIds] = useState<ReadonlySet<string>>(
		new Set(),
	);
	const [triggeringScheduleIds, setTriggeringScheduleIds] = useState<
		ReadonlySet<string>
	>(new Set());
	// Ref mirrors busyScheduleIds so a second click on the same row is
	// rejected synchronously — two rapid clicks can both fire before React
	// re-renders the disabled state, and state alone can't distinguish them.
	const busyScheduleIdsRef = useRef<Set<string>>(new Set());
	// Guards the run-now follow-up: an auto-navigation into the started
	// session should not fire from a page the user already left.
	const mountedRef = useRef(true);
	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);
	const beginScheduleAction = (scheduleId: string): boolean => {
		if (busyScheduleIdsRef.current.has(scheduleId)) {
			return false;
		}
		busyScheduleIdsRef.current.add(scheduleId);
		setBusyScheduleIds(new Set(busyScheduleIdsRef.current));
		return true;
	};
	const endScheduleAction = (scheduleId: string) => {
		busyScheduleIdsRef.current.delete(scheduleId);
		setBusyScheduleIds(new Set(busyScheduleIdsRef.current));
	};
	const setScheduleTriggering = (scheduleId: string, triggering: boolean) => {
		setTriggeringScheduleIds((previous) => {
			const next = new Set(previous);
			if (triggering) {
				next.add(scheduleId);
			} else {
				next.delete(scheduleId);
			}
			return next;
		});
	};
	const [showAllViewingRuns, setShowAllViewingRuns] = useState(false);
	const [viewingSchedule, setViewingSchedule] =
		useState<RoutineSchedule | null>(null);
	const [schedulePendingDelete, setSchedulePendingDelete] =
		useState<RoutineSchedule | null>(null);
	const [isCreateOpen, setIsCreateOpen] = useState(false);
	const [editingSchedule, setEditingSchedule] =
		useState<RoutineSchedule | null>(null);
	const [isCreating, setIsCreating] = useState(false);
	const [createFormError, setCreateFormError] = useState<string | null>(null);
	const [providerModels, setProviderModels] = useState<
		Record<string, string[]>
	>(FALLBACK_PROVIDER_MODELS);
	const [providerNames, setProviderNames] = useState<Record<string, string>>(
		{},
	);
	// The pickers portal into the dialog: Radix's dialog scroll lock blocks
	// wheel scrolling in a list portaled outside its content.
	const createDialogContentRef = useRef<HTMLDivElement>(null);
	const [enabledProviderIds, setEnabledProviderIds] = useState<string[]>(() =>
		Object.keys(FALLBACK_PROVIDER_MODELS),
	);
	const [lastModelSelection] = useState(() =>
		readModelSelectionStorageFromWindow(),
	);
	const rememberedProvider = normalizeProviderId(
		lastModelSelection.lastProvider,
	);
	const [createForm, setCreateForm] = useState<RoutineFormState>({
		name: "",
		scheduleType: "once",
		scheduleDate: defaultScheduleDate(),
		scheduleHour: "9",
		scheduleMinute: "0",
		scheduleDays: ["MON", "TUE", "WED", "THU", "FRI"],
		prompt: "Review PRs opened yesterday and summarize issues.",
		provider: "cline",
		model: CLINE_DEFAULT_MODEL_ID,
		workspaceRoot: "",
		systemPrompt: "",
		timeoutSeconds: "",
		tags: "",
		enabled: true,
	});
	const minimumOnce = minimumOneTimeDateTime();

	const clineRemoved = !useFeatureFlags().capabilities.canUseClineProvider;
	// An edited schedule keeps its saved Cline provider so it is never switched silently.
	const keptProvider = editingSchedule
		? normalizeProviderId(createForm.provider)
		: undefined;
	const visibleProviderModels = useMemo(() => {
		const next: Record<string, string[]> = {};
		for (const providerId of enabledProviderIds.length === 0
			? Object.keys(providerModels)
			: enabledProviderIds) {
			if (
				clineRemoved &&
				isClineManagedProvider(providerId) &&
				providerId !== keptProvider
			) {
				continue;
			}
			next[providerId] = providerModels[providerId] ?? [];
		}
		return next;
	}, [clineRemoved, enabledProviderIds, keptProvider, providerModels]);

	const availableProviders = useMemo(
		() => Object.keys(visibleProviderModels),
		[visibleProviderModels],
	);

	const availableModelsForProvider = useMemo(
		() => visibleProviderModels[createForm.provider] ?? [],
		[createForm.provider, visibleProviderModels],
	);

	useEffect(() => {
		let cancelled = false;
		const normalizedProvider = normalizeProviderId(createForm.provider);

		async function loadCatalog() {
			try {
				const payload = await loadProviderModelCatalog();
				if (cancelled) {
					return;
				}
				setProviderModels(payload.providerModels);
				setProviderNames(payload.providerNames);
				setEnabledProviderIds((current) => {
					const nextProviderIds = new Set(payload.enabledProviderIds);
					if (normalizedProvider) {
						nextProviderIds.add(normalizedProvider);
					}
					for (const providerId of current) {
						if (providerId in payload.providerModels) {
							nextProviderIds.add(providerId);
						}
					}
					return Array.from(nextProviderIds);
				});
			} catch {
				// Keep fallback values if provider catalog is unavailable.
			}

			// The catalog is the app's bundled snapshot; replace the selected
			// provider's list with its live one so retired models drop out.
			if (!normalizedProvider || cancelled) {
				return;
			}
			try {
				const models = await loadProviderModels(normalizedProvider);
				if (cancelled || models.length === 0) {
					return;
				}
				setProviderModels((current) => ({
					...current,
					[normalizedProvider]: models.map((entry) => entry.id),
				}));
				setEnabledProviderIds((current) =>
					current.includes(normalizedProvider)
						? current
						: [...current, normalizedProvider],
				);
			} catch {
				// Keep the catalog values when provider-specific loading fails.
			}
		}

		void loadCatalog();
		return () => {
			cancelled = true;
		};
	}, [createForm.provider]);

	useEffect(() => {
		if (availableProviders.length === 0) {
			return;
		}
		let nextSelection: { provider: string; model: string } | null = null;
		const normalizedFormProvider = normalizeProviderId(createForm.provider);
		if (!availableProviders.includes(normalizedFormProvider)) {
			const nextProvider =
				rememberedProvider && availableProviders.includes(rememberedProvider)
					? rememberedProvider
					: availableProviders[0];
			const models = visibleProviderModels[nextProvider] ?? [];
			const rememberedModel =
				lastModelSelection.lastModelByProvider[nextProvider] ??
				lastModelSelection.lastModelByProvider[lastModelSelection.lastProvider];
			const nextModel =
				rememberedModel && models.includes(rememberedModel)
					? rememberedModel
					: (models[0] ?? "");
			nextSelection = { provider: nextProvider, model: nextModel };
		} else {
			const models = visibleProviderModels[normalizedFormProvider] ?? [];
			if (models.length === 0 || models.includes(createForm.model)) {
				return;
			}
			const rememberedModel =
				lastModelSelection.lastModelByProvider[normalizedFormProvider] ??
				lastModelSelection.lastModelByProvider[lastModelSelection.lastProvider];
			const nextModel =
				rememberedModel && models.includes(rememberedModel)
					? rememberedModel
					: models[0];
			nextSelection = { provider: normalizedFormProvider, model: nextModel };
		}

		const timeoutId = window.setTimeout(() => {
			setCreateForm((prev) => ({
				...prev,
				...nextSelection,
			}));
		}, 0);
		return () => window.clearTimeout(timeoutId);
	}, [
		availableProviders,
		createForm.model,
		createForm.provider,
		lastModelSelection.lastModelByProvider,
		lastModelSelection.lastProvider,
		rememberedProvider,
		visibleProviderModels,
	]);

	const refreshSchedules = useCallback(
		async (options?: { showLoading?: boolean }) => {
			if (options?.showLoading !== false) {
				setIsLoading(true);
			}
			const requestId = ++overviewRequestSequence.current;
			overviewRefreshPending.current = true;
			setErrorMessage(null);
			try {
				const response = await fetchRoutineOverview();
				if (
					!mountedRef.current ||
					requestId !== overviewRequestSequence.current
				)
					return response;
				const schedules = response.schedules;
				const activeExecutions = response.activeExecutions;
				const upcomingRuns = response.upcomingRuns;
				const lastExecutions = response.lastExecutions;
				setSchedules(schedules);
				setActiveExecutions(activeExecutions);
				setUpcomingRuns(upcomingRuns);
				setLastExecutions(lastExecutions);
				routineOverviewCache = {
					schedules,
					activeExecutions,
					upcomingRuns,
					lastExecutions,
				};
				return response;
			} catch (error) {
				if (
					!mountedRef.current ||
					requestId !== overviewRequestSequence.current
				)
					return;
				const message = error instanceof Error ? error.message : String(error);
				setErrorMessage(message);
			} finally {
				if (
					mountedRef.current &&
					requestId === overviewRequestSequence.current
				) {
					overviewRefreshPending.current = false;
					setIsLoading(false);
				}
			}
		},
		[],
	);

	useEffect(() => {
		const refresh = () => {
			void refreshSchedules({ showLoading: false });
		};
		const refreshVisible = () => {
			// Background refreshes must not supersede a slow request on every
			// poll, otherwise neither its response nor its error can be shown.
			if (
				document.visibilityState === "visible" &&
				!overviewRefreshPending.current
			) {
				refresh();
			}
		};
		const timeoutId = window.setTimeout(() => {
			refresh();
		}, 0);
		// Completion events deliver errors promptly, including failures before
		// session creation. Polling also picks up queued/running transitions
		// and changes missed during a transport disconnect.
		const unsubscribers = [
			"schedule.execution_completed",
			"schedule.execution_failed",
		].map((event) => desktopClient.subscribe(event, refresh));
		const intervalId = window.setInterval(
			refreshVisible,
			ROUTINE_OVERVIEW_POLL_INTERVAL_MS,
		);
		window.addEventListener("focus", refreshVisible);
		document.addEventListener("visibilitychange", refreshVisible);
		return () => {
			overviewRequestSequence.current += 1;
			window.clearTimeout(timeoutId);
			window.clearInterval(intervalId);
			for (const unsubscribe of unsubscribers) unsubscribe();
			window.removeEventListener("focus", refreshVisible);
			document.removeEventListener("visibilitychange", refreshVisible);
		};
	}, [refreshSchedules]);

	const upsertScheduleEnabled = async (
		schedule: RoutineSchedule,
		enabled: boolean,
	) => {
		if (!beginScheduleAction(schedule.scheduleId)) {
			return;
		}
		setErrorMessage(null);
		try {
			if (enabled) {
				await desktopClient.invoke("resume_routine_schedule", {
					schedule_id: schedule.scheduleId,
				});
			} else {
				await desktopClient.invoke("pause_routine_schedule", {
					schedule_id: schedule.scheduleId,
				});
			}
			await refreshSchedules({ showLoading: false });
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			setErrorMessage(message);
		} finally {
			endScheduleAction(schedule.scheduleId);
		}
	};

	const triggerSchedule = async (schedule: RoutineSchedule) => {
		if (!beginScheduleAction(schedule.scheduleId)) {
			return;
		}
		setScheduleTriggering(schedule.scheduleId, true);
		setErrorMessage(null);
		try {
			const reply = await desktopClient.invoke<{
				execution?: RoutineExecution | null;
			}>("trigger_routine_schedule", {
				schedule_id: schedule.scheduleId,
			});
			// A reply without an execution means no run was enqueued (the
			// schedule may have been disabled or deleted since the page
			// loaded) — say so instead of confirming a start.
			if (!reply?.execution) {
				toast({
					title: "Run not started",
					description: `"${schedule.name}" did not queue a run — the schedule may be disabled or deleted.`,
					variant: "destructive",
				});
				await refreshSchedules({ showLoading: false });
				return;
			}
			toast({
				title: "Run started",
				description: `"${schedule.name}" was queued to run now.`,
			});
			// The trigger queues the run and returns before the runner starts
			// the agent session, so the session id usually is not attached
			// yet. Poll the overview (which also keeps the page's run status
			// fresh) until it appears, then jump into the session.
			// Only ever follow the execution the trigger itself named; matching
			// "the schedule's newest execution" could open a previous run's
			// session when the trigger failed to enqueue one.
			const executionId = reply.execution.executionId ?? null;
			let sessionId = reply.execution.sessionId?.trim() || null;
			const deadline = Date.now() + 15_000;
			while (
				!sessionId &&
				executionId &&
				mountedRef.current &&
				Date.now() < deadline
			) {
				const overview = await refreshSchedules({
					showLoading: false,
				});
				const executions = [
					...(overview?.activeExecutions ?? []),
					...(overview?.lastExecutions ?? []),
				];
				const match = executions.find(
					(execution) => execution.executionId === executionId,
				);
				sessionId = match?.sessionId?.trim() || null;
				if (!sessionId) {
					await new Promise((resolve) => window.setTimeout(resolve, 1_000));
				}
			}
			if (sessionId && mountedRef.current) {
				await onOpenSession?.(sessionId);
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			setErrorMessage(message);
			toast({
				title: "Failed to start run",
				description: message,
				variant: "destructive",
			});
		} finally {
			endScheduleAction(schedule.scheduleId);
			setScheduleTriggering(schedule.scheduleId, false);
		}
	};

	const deleteSchedule = async (scheduleId: string) => {
		if (!beginScheduleAction(scheduleId)) {
			return;
		}
		setErrorMessage(null);
		try {
			await desktopClient.invoke("delete_routine_schedule", {
				schedule_id: scheduleId,
			});
			setSchedulePendingDelete(null);
			await refreshSchedules({ showLoading: false });
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			setErrorMessage(message);
		} finally {
			endScheduleAction(scheduleId);
		}
	};

	const openCreateDialog = async (template?: RoutineTemplate) => {
		setEditingSchedule(null);
		setErrorMessage(null);
		setCreateFormError(null);
		let context: ProcessContext = { workspaceRoot: "", cwd: "" };
		try {
			context = await desktopClient.invoke<ProcessContext>(
				"get_process_context",
			);
		} catch {
			// Use empty defaults when context lookup fails.
		}
		const preferredProvider =
			rememberedProvider && availableProviders.includes(rememberedProvider)
				? rememberedProvider
				: // Removed stage with no other provider: the user must pick one.
					(availableProviders[0] ?? (clineRemoved ? "" : "cline"));
		const modelsForProvider = visibleProviderModels[preferredProvider] ?? [];
		const rememberedModel =
			lastModelSelection.lastModelByProvider[preferredProvider] ??
			lastModelSelection.lastModelByProvider[lastModelSelection.lastProvider];
		const preferredModel =
			rememberedModel && modelsForProvider.includes(rememberedModel)
				? rememberedModel
				: (modelsForProvider[0] ?? (preferredProvider ? createForm.model : ""));
		setCreateForm({
			name: template?.name ?? "",
			scheduleType: template?.scheduleType ?? "once",
			scheduleDate: defaultScheduleDate(),
			scheduleHour: template?.scheduleHour ?? "9",
			scheduleMinute: template?.scheduleMinute ?? "0",
			scheduleDays: template?.scheduleDays ?? [
				"MON",
				"TUE",
				"WED",
				"THU",
				"FRI",
			],
			prompt:
				template?.prompt ?? "Review PRs opened yesterday and summarize issues.",
			provider: preferredProvider,
			model: preferredModel,
			workspaceRoot: context.workspaceRoot || context.cwd,
			systemPrompt: "",
			timeoutSeconds: "",
			tags: "",
			enabled: true,
		});
		setIsCreateOpen(true);
	};

	const openEditDialog = (schedule: RoutineSchedule) => {
		const { provider, model } = getScheduleProviderModel(schedule);
		const parsedTrigger = parseScheduleTrigger(schedule);
		setEditingSchedule(schedule);
		setErrorMessage(null);
		setCreateFormError(null);
		setEnabledProviderIds((current) =>
			current.includes(provider) ? current : [...current, provider],
		);
		setProviderModels((current) =>
			current[provider]?.includes(model)
				? current
				: {
						...current,
						[provider]: [...(current[provider] ?? []), model],
					},
		);
		setCreateForm({
			name: schedule.name,
			...parsedTrigger,
			prompt: schedule.prompt,
			provider,
			model,
			workspaceRoot: schedule.workspaceRoot ?? "",
			systemPrompt: schedule.systemPrompt ?? "",
			timeoutSeconds:
				typeof schedule.timeoutSeconds === "number"
					? String(schedule.timeoutSeconds)
					: "",
			tags: schedule.tags?.join(",") ?? "",
			enabled: schedule.enabled,
		});
		setIsCreateOpen(true);
	};

	const submitCreateForm = async () => {
		const name = asTrimmedFormString(createForm.name);
		if (!name) {
			setCreateFormError("Routine name is required.");
			return;
		}
		const runAt =
			createForm.scheduleType === "once" ? buildRunAt(createForm) : undefined;
		if (createForm.scheduleType === "once" && (!runAt || runAt <= Date.now())) {
			setCreateFormError("Choose a one-time date and time in the future.");
			return;
		}
		const editedCronPattern =
			createForm.scheduleType === "daily"
				? buildCronPattern(
						WEEKDAY_OPTIONS.map((option) => option.value),
						createForm.scheduleHour,
						createForm.scheduleMinute,
					)
				: createForm.scheduleType === "weekly"
					? buildCronPattern(
							createForm.scheduleDays,
							createForm.scheduleHour,
							createForm.scheduleMinute,
						)
					: undefined;
		const cronPattern =
			editingSchedule &&
			editingSchedule.cronPattern !== ONE_TIME_SCHEDULE_CRON_PATTERN
				? preserveRoutineCron(
						editingSchedule.cronPattern,
						parseCronPattern(editingSchedule.cronPattern),
						createForm,
						editedCronPattern,
					)
				: editedCronPattern;
		if (createForm.scheduleType === "weekly" && !cronPattern) {
			setCreateFormError("Select at least one weekday.");
			return;
		}
		const prompt = asTrimmedFormString(createForm.prompt);
		if (!prompt) {
			setCreateFormError("Prompt is required.");
			return;
		}
		const workspaceRoot = asTrimmedFormString(createForm.workspaceRoot);
		if (!workspaceRoot) {
			setCreateFormError("Workspace is required.");
			return;
		}
		const provider =
			normalizeProviderId(asTrimmedFormString(createForm.provider)) ||
			availableProviders[0] ||
			(clineRemoved ? "" : "cline");
		if (!provider) {
			setCreateFormError("Choose a provider.");
			return;
		}
		setCreateFormError(null);
		setIsCreating(true);
		try {
			const model =
				asTrimmedFormString(createForm.model) ||
				(visibleProviderModels[provider] ?? [])[0] ||
				CLINE_DEFAULT_MODEL_ID;
			const systemPrompt = asTrimmedFormString(createForm.systemPrompt);
			const timeoutSeconds = parseOptionalPositiveInt(
				createForm.timeoutSeconds,
			);
			const tags = parseTags(createForm.tags);
			const command = editingSchedule
				? "update_routine_schedule"
				: "create_routine_schedule";
			await desktopClient.invoke(command, {
				...(editingSchedule
					? { schedule_id: editingSchedule.scheduleId }
					: undefined),
				name,
				schedule_type:
					createForm.scheduleType === "once" ? "once" : "recurring",
				run_at: runAt,
				cron_pattern: cronPattern,
				timezone: routineScheduleTimezone(
					createForm.scheduleType,
					editingSchedule,
				),
				prompt,
				provider,
				model,
				mode: editingSchedule?.mode ?? "yolo",
				workspace_root: workspaceRoot,
				cwd: editingSchedule ? (editingSchedule.cwd ?? null) : workspaceRoot,
				system_prompt: editingSchedule
					? systemPrompt || null
					: systemPrompt || undefined,
				timeout_seconds: editingSchedule
					? (timeoutSeconds ?? null)
					: timeoutSeconds,
				max_parallel: 1,
				enabled: createForm.enabled,
				tags: tags ?? [],
			});
			await refreshSchedules({ showLoading: false });
			setIsCreateOpen(false);
			setEditingSchedule(null);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			setCreateFormError(message);
		} finally {
			setIsCreating(false);
		}
	};

	const executionBySchedule = useMemo(() => {
		const map = new Map<string, RoutineExecution>();
		for (const execution of activeExecutions) {
			if (!execution.scheduleId) {
				continue;
			}
			if (!map.has(execution.scheduleId)) {
				map.set(execution.scheduleId, execution);
			}
		}
		return map;
	}, [activeExecutions]);

	const lastExecutionBySchedule = useMemo(() => {
		const map = new Map<string, RoutineExecution>();
		for (const execution of lastExecutions) {
			if (!execution.scheduleId) {
				continue;
			}
			if (!map.has(execution.scheduleId)) {
				map.set(execution.scheduleId, execution);
			}
		}
		return map;
	}, [lastExecutions]);

	const sortedSchedules = useMemo(
		() =>
			[...schedules].sort((a, b) =>
				a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
			),
		[schedules],
	);

	// Hide suggestions the user has already created (matched by schedule name).
	const visibleTemplates = useMemo(() => {
		const existingNames = new Set(
			schedules.map((schedule) => schedule.name.trim().toLowerCase()),
		);
		return ROUTINE_TEMPLATES.filter(
			(template) => !existingNames.has(template.name.trim().toLowerCase()),
		);
	}, [schedules]);

	// Collapse the runs list back to the recent-three preview whenever a
	// different schedule's details are opened.
	const viewingScheduleId = viewingSchedule?.scheduleId ?? null;
	// biome-ignore lint/correctness/useExhaustiveDependencies: viewingScheduleId is the reset trigger, not a value the effect reads
	useEffect(() => {
		setShowAllViewingRuns(false);
	}, [viewingScheduleId]);
	const viewingExecutions = useMemo(() => {
		if (!viewingSchedule) {
			return [];
		}
		return [...lastExecutions]
			.filter(
				(execution) => execution.scheduleId === viewingSchedule.scheduleId,
			)
			.sort((left, right) => {
				const leftTime = new Date(
					left.endedAt ?? left.startedAt ?? left.triggeredAt ?? 0,
				).getTime();
				const rightTime = new Date(
					right.endedAt ?? right.startedAt ?? right.triggeredAt ?? 0,
				).getTime();
				return rightTime - leftTime;
			});
	}, [lastExecutions, viewingSchedule]);

	return (
		<PageFrame>
			<PageHeader
				description="Run agents on cron schedules for recurring automations like daily summaries and code reviews."
				title="Schedule"
				meta={<CommandBadge>cline schedule</CommandBadge>}
				actions={
					<>
						<Button
							variant="outline"
							size="sm"
							aria-label="Refresh schedules"
							onClick={() => void refreshSchedules()}
							disabled={isLoading}
						>
							<RefreshCw
								className={cn("h-4 w-4", isLoading && "animate-spin")}
							/>
						</Button>
						<Button size="sm" onClick={() => void openCreateDialog()}>
							<Plus className="h-4 w-4" />
							New Schedule
						</Button>
					</>
				}
			/>

			{errorMessage && (
				<div className="mb-4 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
					{errorMessage}
				</div>
			)}

			{isLoading ? (
				<PageEmptyState>Loading schedules...</PageEmptyState>
			) : sortedSchedules.length === 0 ? (
				<PageEmptyState>
					No schedules yet. Start from a suggestion below, or create your own
					with New Schedule.
				</PageEmptyState>
			) : (
				<div className="flex flex-col gap-3">
					{sortedSchedules.map((schedule) => {
						const isBusy = busyScheduleIds.has(schedule.scheduleId);
						const activeExecution = executionBySchedule.get(
							schedule.scheduleId,
						);
						const lastExecution = lastExecutionBySchedule.get(
							schedule.scheduleId,
						);
						const upcoming = upcomingRuns.find(
							(item) => item.scheduleId === schedule.scheduleId,
						);
						// The whole card opens the details dialog; clicks on the row's
						// own controls (all button elements, including the Radix
						// switch) are excluded via closest().
						return (
							// biome-ignore lint/a11y/useSemanticElements: The card contains nested action buttons and a switch, so the wrapper cannot be a native button.
							<div
								key={schedule.scheduleId}
								className="cursor-pointer rounded-lg border border-border px-5 py-4 transition-colors hover:bg-surface-hover-lighter"
								onClick={(event) => {
									if (
										(event.target as HTMLElement).closest(
											"button,a,input,textarea,[role='menuitem']",
										)
									) {
										return;
									}
									setViewingSchedule(schedule);
								}}
								onKeyDown={(event) => {
									if (event.target !== event.currentTarget) {
										return;
									}
									if (event.key === "Enter" || event.key === " ") {
										event.preventDefault();
										setViewingSchedule(schedule);
									}
								}}
								role="button"
								tabIndex={0}
							>
								<div className="flex items-center gap-3">
									<Circle
										className={cn(
											"h-2.5 w-2.5 shrink-0",
											schedule.enabled
												? "fill-primary text-primary"
												: "fill-muted-foreground/40 text-muted-foreground/40",
										)}
									/>
									<h3 className="text-sm font-semibold text-foreground">
										{schedule.name}
									</h3>
									<span className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground">
										{schedule.mode}
									</span>
									<span className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground">
										{formatScheduleTrigger(schedule)}
									</span>
									<div className="flex-1" />
									<div className="flex items-center gap-1">
										<Tooltip>
											<TooltipTrigger asChild>
												<Button
													variant="ghost"
													size="icon"
													className="size-7"
													aria-label={`Edit ${schedule.name}`}
													onClick={() => openEditDialog(schedule)}
													disabled={isBusy}
												>
													<Pencil className="size-4" />
												</Button>
											</TooltipTrigger>
											<TooltipContent>Edit schedule</TooltipContent>
										</Tooltip>
										<Tooltip>
											<TooltipTrigger asChild>
												<Button
													variant="ghost"
													size="icon"
													className="size-7"
													aria-label={`Run ${schedule.name} now`}
													onClick={() => void triggerSchedule(schedule)}
													disabled={isBusy}
												>
													{triggeringScheduleIds.has(schedule.scheduleId) ? (
														<RefreshCw className="size-4 animate-spin" />
													) : (
														<PlayIcon className="size-4" />
													)}
												</Button>
											</TooltipTrigger>
											<TooltipContent>Run now</TooltipContent>
										</Tooltip>
										<Tooltip>
											<TooltipTrigger asChild>
												<Button
													variant="ghost"
													size="icon"
													className="size-7"
													aria-label={
														schedule.enabled
															? `Pause ${schedule.name}`
															: `Resume ${schedule.name}`
													}
													onClick={() =>
														void upsertScheduleEnabled(
															schedule,
															!schedule.enabled,
														)
													}
													disabled={isBusy}
												>
													{schedule.enabled ? (
														<Pause className="size-4" />
													) : (
														<Play className="size-4" />
													)}
												</Button>
											</TooltipTrigger>
											<TooltipContent>
												{schedule.enabled
													? "Pause schedule"
													: "Resume schedule"}
											</TooltipContent>
										</Tooltip>
										<Tooltip>
											<TooltipTrigger asChild>
												<Button
													variant="ghost"
													size="icon"
													className="size-7"
													aria-label={`Delete ${schedule.name}`}
													onClick={() => setSchedulePendingDelete(schedule)}
													disabled={isBusy}
												>
													<Trash2 className="size-4" />
												</Button>
											</TooltipTrigger>
											<TooltipContent>Delete schedule</TooltipContent>
										</Tooltip>
										<Tooltip>
											<TooltipTrigger asChild>
												<Switch
													checked={schedule.enabled}
													onCheckedChange={(checked) =>
														void upsertScheduleEnabled(schedule, checked)
													}
													disabled={isBusy}
													aria-label={`Enable ${schedule.name}`}
												/>
											</TooltipTrigger>
											<TooltipContent>
												{schedule.enabled
													? "Enabled — click to disable"
													: "Disabled — click to enable"}
											</TooltipContent>
										</Tooltip>
									</div>
								</div>

								<div className="mt-2.5 ml-5.5 flex flex-col gap-1 text-xs text-muted-foreground">
									<p>
										<span className="text-muted-foreground/70">ID:</span>{" "}
										{schedule.scheduleId}
									</p>
									<p>
										<span className="text-muted-foreground/70">Prompt:</span>{" "}
										{schedule.prompt}
									</p>
									<p>
										<span className="text-muted-foreground/70">Model:</span>{" "}
										{formatScheduleModel(schedule)}
									</p>
									<p>
										<span className="text-muted-foreground/70">Last run:</span>{" "}
										{formatDateTime(schedule.lastRunAt)}
									</p>
									<p>
										<span className="text-muted-foreground/70">
											Last result:
										</span>{" "}
										{formatExecutionResult(lastExecution)}
									</p>
									{lastExecution?.sessionId && (
										<p>
											<span className="text-muted-foreground/70">
												Last session:
											</span>{" "}
											{lastExecution.sessionId}
										</p>
									)}
									{lastExecution?.errorMessage && (
										<p className="whitespace-pre-wrap break-words text-destructive">
											<span className="text-muted-foreground/70">
												Last error:
											</span>{" "}
											{lastExecution.errorMessage}
										</p>
									)}
									<p>
										<span className="text-muted-foreground/70">Next run:</span>{" "}
										{formatDateTime(schedule.nextRunAt || upcoming?.nextRunAt)}
									</p>
									{activeExecution && (
										<p>
											<span className="text-muted-foreground/70">Active:</span>{" "}
											{activeExecution.executionId} since{" "}
											{formatDateTime(activeExecution.startedAt)}
										</p>
									)}
									{schedule.tags && schedule.tags.length > 0 && (
										<p>
											<span className="text-muted-foreground/70">Tags:</span>{" "}
											{schedule.tags.join(", ")}
										</p>
									)}
								</div>
							</div>
						);
					})}
				</div>
			)}

			{!isLoading && visibleTemplates.length > 0 && (
				<section className="mt-10">
					<h2 className="text-xs font-medium tracking-wider text-muted-foreground uppercase">
						Suggested
					</h2>
					<div className="mt-3 grid gap-3 sm:grid-cols-2">
						{visibleTemplates.map((template) => {
							const Icon = template.icon;
							return (
								<button
									className="group flex items-start gap-3 rounded-lg border border-border bg-card p-4 text-left transition-colors hover:bg-surface-hover-lighter"
									key={template.id}
									onClick={() => void openCreateDialog(template)}
									type="button"
								>
									<div className="flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-background text-muted-foreground transition-colors group-hover:text-primary">
										<Icon className="size-4.5" />
									</div>
									<div className="min-w-0 flex-1">
										<div className="flex items-center gap-2">
											<h3 className="truncate text-sm font-semibold text-foreground">
												{template.title}
											</h3>
											<span className="shrink-0 rounded-md border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
												{template.scheduleType === "daily" ? "Daily" : "Weekly"}
											</span>
										</div>
										<p className="mt-1 text-xs leading-5 text-muted-foreground">
											{template.description}
										</p>
									</div>
									<Plus className="mt-0.5 size-4 shrink-0 text-muted-foreground/60 opacity-0 transition-opacity group-hover:opacity-100" />
								</button>
							);
						})}
					</div>
				</section>
			)}
			<Dialog
				open={Boolean(viewingSchedule)}
				onOpenChange={(open) => {
					if (!open) {
						setViewingSchedule(null);
					}
				}}
			>
				<DialogContent
					aria-describedby={undefined}
					className="flex max-h-[85vh] flex-col sm:max-w-2xl"
				>
					<DialogHeader>
						<DialogTitle>{viewingSchedule?.name ?? "Schedule"}</DialogTitle>
					</DialogHeader>
					{viewingSchedule && (
						<div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
							<div className="grid grid-cols-1 gap-1.5 text-xs sm:grid-cols-2">
								<p>
									<span className="text-muted-foreground/70">Schedule:</span>{" "}
									{formatScheduleTrigger(viewingSchedule)}
								</p>
								<p>
									<span className="text-muted-foreground/70">Mode:</span>{" "}
									{viewingSchedule.mode}
								</p>
								<p>
									<span className="text-muted-foreground/70">Model:</span>{" "}
									{formatScheduleModel(viewingSchedule)}
								</p>
								<p>
									<span className="text-muted-foreground/70">Enabled:</span>{" "}
									{viewingSchedule.enabled ? "yes" : "no"}
								</p>
								<p>
									<span className="text-muted-foreground/70">Last run:</span>{" "}
									{formatDateTime(viewingSchedule.lastRunAt)}
								</p>
								<p>
									<span className="text-muted-foreground/70">Next run:</span>{" "}
									{formatDateTime(viewingSchedule.nextRunAt)}
								</p>
							</div>
							{/* The JSON block scrolls internally past its cap so it
								    cannot push the runs below it out of easy reach. */}
							<pre className="max-h-64 shrink-0 overflow-auto rounded-md border border-border bg-muted/30 p-3 text-xs">
								{JSON.stringify(viewingSchedule, null, 2)}
							</pre>
							<div className="mt-1 flex items-center justify-between">
								<h3 className="text-sm font-semibold">Runs</h3>
								<span className="text-xs text-muted-foreground">
									{viewingExecutions.length} result
									{viewingExecutions.length === 1 ? "" : "s"}
								</span>
							</div>
							{viewingExecutions.length === 0 ? (
								<div className="rounded-lg border border-border px-3 py-6 text-center text-sm text-muted-foreground">
									No runs yet.
								</div>
							) : (
								<div className="overflow-hidden rounded-lg border border-border">
									{(showAllViewingRuns
										? viewingExecutions
										: viewingExecutions.slice(0, 3)
									).map((execution) => {
										const status = execution.status?.toLowerCase() ?? "";
										const succeeded = ["success", "completed"].includes(status);
										const failed = ["failed", "timeout", "aborted"].includes(
											status,
										);
										return (
											<button
												className="group flex w-full items-center gap-3 border-b border-border px-3 py-3 text-left text-sm transition-colors last:border-b-0 hover:bg-surface-hover disabled:cursor-default disabled:hover:bg-transparent"
												disabled={!execution.sessionId || !onOpenSession}
												key={execution.executionId}
												onClick={() => {
													if (execution.sessionId) {
														void onOpenSession?.(execution.sessionId);
													}
												}}
												type="button"
											>
												{succeeded ? (
													<CheckCircle2 className="size-4 shrink-0 text-emerald-500" />
												) : failed ? (
													<XCircle className="size-4 shrink-0 text-destructive" />
												) : (
													<Clock3 className="size-4 shrink-0 text-muted-foreground" />
												)}
												<span className="min-w-0 flex-1">
													<span className="block truncate font-medium capitalize">
														{execution.status || "Unknown result"}
													</span>
													{execution.errorMessage && (
														<span className="block whitespace-pre-wrap break-words text-xs text-destructive">
															{execution.errorMessage}
														</span>
													)}
												</span>
												<span className="shrink-0 text-xs text-muted-foreground">
													{formatExecutionTimestamp(execution)}
												</span>
												{execution.sessionId && onOpenSession && (
													<ExternalLink className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
												)}
											</button>
										);
									})}
								</div>
							)}
							{!showAllViewingRuns && viewingExecutions.length > 3 ? (
								<Button
									className="self-start text-muted-foreground"
									onClick={() => setShowAllViewingRuns(true)}
									size="sm"
									type="button"
									variant="ghost"
								>
									Show all {viewingExecutions.length} runs
									<ChevronDown className="size-3.5" />
								</Button>
							) : null}
						</div>
					)}
				</DialogContent>
			</Dialog>
			<AlertDialog
				open={Boolean(schedulePendingDelete)}
				onOpenChange={(open) => {
					if (!open) {
						setSchedulePendingDelete(null);
					}
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Delete Routine</AlertDialogTitle>
						<AlertDialogDescription>
							This will delete "{schedulePendingDelete?.name ?? "this routine"}"
							and remove future scheduled runs.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel
							disabled={
								schedulePendingDelete
									? busyScheduleIds.has(schedulePendingDelete.scheduleId)
									: false
							}
						>
							Cancel
						</AlertDialogCancel>
						<AlertDialogAction
							disabled={
								!schedulePendingDelete ||
								busyScheduleIds.has(schedulePendingDelete.scheduleId)
							}
							onClick={() => {
								if (schedulePendingDelete) {
									void deleteSchedule(schedulePendingDelete.scheduleId);
								}
							}}
							className={buttonVariants({ variant: "destructive" })}
						>
							Delete
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
			<Dialog
				open={isCreateOpen}
				onOpenChange={(open) => {
					setIsCreateOpen(open);
					if (!open) {
						setCreateFormError(null);
						setEditingSchedule(null);
					}
				}}
			>
				<DialogContent
					className="max-h-[90vh] overflow-y-auto sm:max-w-2xl"
					ref={createDialogContentRef}
				>
					<DialogHeader>
						<DialogTitle>Schedule</DialogTitle>
						<DialogDescription>
							{editingSchedule
								? "Update this scheduler routine."
								: "Create a scheduler routine."}
						</DialogDescription>
					</DialogHeader>

					<div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
						<div className="sm:col-span-2 space-y-2">
							<Label htmlFor="routine-name">Name</Label>
							<Input
								id="routine-name"
								value={createForm.name}
								onChange={(event) =>
									setCreateForm((prev) => ({
										...prev,
										name: event.target.value,
									}))
								}
								placeholder="Daily code review"
							/>
						</div>

						<div className="sm:col-span-2 space-y-3">
							<Label>Schedule</Label>
							{editingSchedule &&
								editingSchedule.cronPattern !==
									ONE_TIME_SCHEDULE_CRON_PATTERN && (
									<p className="text-xs text-muted-foreground">
										Current cron expression:{" "}
										<code>{editingSchedule.cronPattern}</code>. Changing the
										timing controls replaces this expression.
									</p>
								)}
							<div className="flex flex-wrap items-end gap-3 rounded-xl border border-border p-3">
								<div className="min-w-32 flex-1 space-y-2">
									<Label htmlFor="routine-schedule-type">Frequency</Label>
									<Select
										onValueChange={(value) =>
											setCreateForm((prev) => ({
												...prev,
												scheduleType:
													value === "once" || value === "daily"
														? value
														: "weekly",
											}))
										}
										value={createForm.scheduleType}
									>
										<SelectTrigger
											className="w-full"
											id="routine-schedule-type"
										>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											<SelectItem value="daily">Daily</SelectItem>
											<SelectItem value="weekly">Weekly</SelectItem>
											<SelectItem value="once">Once</SelectItem>
										</SelectContent>
									</Select>
								</div>
								{createForm.scheduleType === "once" && (
									<div className="min-w-40 flex-1 space-y-2">
										<Label htmlFor="routine-date">Date</Label>
										<Input
											id="routine-date"
											min={minimumOnce.date}
											onChange={(event) => {
												const selectedDate = event.target.value;
												setCreateForm((prev) => {
													const scheduleDate =
														selectedDate < minimumOnce.date
															? minimumOnce.date
															: selectedDate;
													const currentTime = `${prev.scheduleHour.padStart(2, "0")}:${prev.scheduleMinute.padStart(2, "0")}`;
													const useMinimumTime =
														scheduleDate === minimumOnce.date &&
														currentTime < minimumOnce.time;
													const [minimumHour, minimumMinute] =
														minimumOnce.time.split(":");
													return {
														...prev,
														scheduleDate,
														scheduleHour: useMinimumTime
															? String(Number.parseInt(minimumHour, 10))
															: prev.scheduleHour,
														scheduleMinute: useMinimumTime
															? String(Number.parseInt(minimumMinute, 10))
															: prev.scheduleMinute,
													};
												});
											}}
											type="date"
											value={createForm.scheduleDate}
										/>
									</div>
								)}
								{createForm.scheduleType === "weekly" && (
									<div className="min-w-44 flex-[1.4] space-y-2">
										<Label>Days</Label>
										<DropdownMenu>
											<DropdownMenuTrigger asChild>
												<Button
													className="w-full justify-between font-normal"
													variant="outline"
												>
													<span className="truncate">
														{formatScheduleDays(createForm.scheduleDays) ||
															"Choose days"}
													</span>
												</Button>
											</DropdownMenuTrigger>
											<DropdownMenuContent align="start" className="w-48">
												{WEEKDAY_OPTIONS.map((day) => (
													<DropdownMenuCheckboxItem
														checked={createForm.scheduleDays.includes(
															day.value,
														)}
														key={day.value}
														onCheckedChange={(checked) =>
															setCreateForm((prev) => {
																const days = new Set(prev.scheduleDays);
																if (checked) days.add(day.value);
																else days.delete(day.value);
																return {
																	...prev,
																	scheduleDays: normalizeScheduleDays([
																		...days,
																	]),
																};
															})
														}
														onSelect={(event) => event.preventDefault()}
													>
														{day.label}
													</DropdownMenuCheckboxItem>
												))}
											</DropdownMenuContent>
										</DropdownMenu>
									</div>
								)}
								<div className="min-w-32 flex-1 space-y-2">
									<Label htmlFor="routine-time">Time</Label>
									<Input
										id="routine-time"
										min={
											createForm.scheduleType === "once" &&
											createForm.scheduleDate === minimumOnce.date
												? minimumOnce.time
												: undefined
										}
										onChange={(event) => {
											const selectedTime =
												createForm.scheduleType === "once" &&
												createForm.scheduleDate === minimumOnce.date &&
												event.target.value < minimumOnce.time
													? minimumOnce.time
													: event.target.value;
											const [hour, minute] = selectedTime.split(":");
											if (hour !== undefined && minute !== undefined) {
												setCreateForm((prev) => ({
													...prev,
													scheduleHour: String(Number.parseInt(hour, 10)),
													scheduleMinute: String(Number.parseInt(minute, 10)),
												}));
											}
										}}
										type="time"
										value={`${createForm.scheduleHour.padStart(2, "0")}:${createForm.scheduleMinute.padStart(2, "0")}`}
									/>
								</div>
							</div>
						</div>

						<div className="sm:col-span-2 space-y-2">
							<Label htmlFor="routine-prompt">Prompt</Label>
							<Textarea
								id="routine-prompt"
								value={createForm.prompt}
								onChange={(event) =>
									setCreateForm((prev) => ({
										...prev,
										prompt: event.target.value,
									}))
								}
								rows={4}
							/>
						</div>

						<div className="space-y-2">
							<Label>Provider</Label>
							<Combobox
								items={availableProviders}
								onValueChange={(value) => {
									if (!value) {
										return;
									}
									const providerModelsForNext =
										visibleProviderModels[value] ?? [];
									const rememberedModel =
										lastModelSelection.lastModelByProvider[value];
									const nextModel =
										rememberedModel &&
										providerModelsForNext.includes(rememberedModel)
											? rememberedModel
											: (providerModelsForNext[0] ?? "");
									setCreateForm((prev) => ({
										...prev,
										provider: value,
										model: nextModel,
									}));
								}}
								value={createForm.provider}
								itemToStringLabel={(item) => providerNames[item] ?? item}
							>
								<ComboboxInput
									className="h-9 w-full"
									readOnly
									showClear={false}
									showTrigger
								/>
								<ComboboxContent container={createDialogContentRef}>
									<ComboboxEmpty>No providers found.</ComboboxEmpty>
									<ComboboxList>
										{(item) => (
											<ComboboxItem key={item} value={item}>
												{providerNames[item] ?? item}
											</ComboboxItem>
										)}
									</ComboboxList>
								</ComboboxContent>
							</Combobox>
						</div>

						<div className="space-y-2">
							<Label>Model</Label>
							<Combobox
								items={availableModelsForProvider}
								onValueChange={(value) => {
									if (!value) {
										return;
									}
									setCreateForm((prev) => ({ ...prev, model: value }));
								}}
								value={createForm.model}
							>
								<ComboboxInput
									className="h-9 w-full"
									readOnly
									showClear={false}
									showTrigger
								/>
								<ComboboxContent container={createDialogContentRef}>
									<ComboboxEmpty>No models found.</ComboboxEmpty>
									<ComboboxList>
										{(item) => (
											<ComboboxItem key={item} value={item}>
												{item}
											</ComboboxItem>
										)}
									</ComboboxList>
								</ComboboxContent>
							</Combobox>
						</div>

						<div className="sm:col-span-2 space-y-2">
							<Label htmlFor="routine-workspace">Workspace</Label>
							<Input
								id="routine-workspace"
								value={createForm.workspaceRoot}
								onChange={(event) =>
									setCreateForm((prev) => ({
										...prev,
										workspaceRoot: event.target.value,
									}))
								}
							/>
						</div>

						<div className="sm:col-span-2 space-y-2">
							<Label htmlFor="routine-system-prompt">
								System prompt (optional)
							</Label>
							<Textarea
								id="routine-system-prompt"
								value={createForm.systemPrompt}
								onChange={(event) =>
									setCreateForm((prev) => ({
										...prev,
										systemPrompt: event.target.value,
									}))
								}
								rows={3}
							/>
						</div>

						<div className="space-y-2">
							<Label htmlFor="routine-timeout">
								Timeout seconds (optional)
							</Label>
							<Input
								id="routine-timeout"
								value={createForm.timeoutSeconds}
								onChange={(event) =>
									setCreateForm((prev) => ({
										...prev,
										timeoutSeconds: event.target.value,
									}))
								}
								placeholder="3600"
							/>
						</div>

						<div className="space-y-2">
							<Label htmlFor="routine-tags">
								Tags (comma-separated, optional)
							</Label>
							<Input
								id="routine-tags"
								value={createForm.tags}
								onChange={(event) =>
									setCreateForm((prev) => ({
										...prev,
										tags: event.target.value,
									}))
								}
								placeholder="automation,review"
							/>
						</div>
					</div>

					{createFormError && (
						<div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
							{createFormError}
						</div>
					)}

					<DialogFooter>
						<Button
							variant="outline"
							onClick={() => setIsCreateOpen(false)}
							disabled={isCreating}
						>
							Cancel
						</Button>
						<Button
							onClick={() => void submitCreateForm()}
							disabled={isCreating}
						>
							{isCreating
								? editingSchedule
									? "Saving..."
									: "Creating..."
								: editingSchedule
									? "Save Changes"
									: "Create Schedule"}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</PageFrame>
	);
}
