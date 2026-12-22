import { createHash } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The sidecar reaches Composio only through the Cline API connectors proxy
 * (`./cline-connectors-api`). Tests mock that module and drive its behavior
 * per test, so no network — and no Composio key — is involved. `ConnectorsApiError`
 * is kept real so status-code handling (401/403/404) is exercised faithfully.
 */
const identity = vi.hoisted(() => ({
	accountId: "account-a" as string | undefined,
}));
vi.mock("./cline-auth", async () => ({
	...(await vi.importActual<typeof import("./cline-auth")>("./cline-auth")),
	getClineAccountId: () => identity.accountId,
}));

const beta = vi.hoisted(() => ({
	enabled: true,
	removed: false,
	unavailable: false,
}));
vi.mock("@cline/core", async () => ({
	...(await vi.importActual<typeof import("@cline/core")>("@cline/core")),
	isClineAccountFeatureEnabled: async () => beta.enabled,
	isClineConnectorsEnabled: async () =>
		!beta.unavailable && beta.enabled && !beta.removed,
	isClineConnectorsRemoved: async () => !beta.unavailable && beta.removed,
}));

const proxy = vi.hoisted(() => ({
	fetchConnectableToolkits: vi.fn(),
	initiateConnection: vi.fn(),
	listConnections: vi.fn(),
	deleteConnection: vi.fn(),
	waitForConnectionActive: vi.fn(),
}));

vi.mock("./cline-connectors-api", async () => {
	const actual = await vi.importActual<typeof import("./cline-connectors-api")>(
		"./cline-connectors-api",
	);
	return {
		ConnectorsApiError: actual.ConnectorsApiError,
		fetchConnectableToolkits: proxy.fetchConnectableToolkits,
		initiateConnection: proxy.initiateConnection,
		listConnections: proxy.listConnections,
		deleteConnection: proxy.deleteConnection,
		waitForConnectionActive: proxy.waitForConnectionActive,
	};
});

import { ConnectorsApiError } from "./cline-connectors-api";
import {
	__resetComposioCachesForTesting,
	cancelComposioConnect,
	connectComposioToolkit,
	disconnectComposioToolkit,
	getComposioStatus,
	listComposioToolkits,
	parseComposioToolkitSlug,
} from "./composio";

const originalDataDir = process.env.CLINE_DATA_DIR;
const originalClineDir = process.env.CLINE_DIR;
const cleanupPaths: string[] = [];

function useTempDataDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "composio-proxy-test-"));
	cleanupPaths.push(dir);
	process.env.CLINE_DATA_DIR = dir;
	process.env.CLINE_DIR = dir;
	return dir;
}

function statePath(
	dataDir: string,
	accountId = identity.accountId ?? "account-a",
): string {
	return join(
		dataDir,
		"settings",
		"composio",
		`${createHash("sha256").update(accountId).digest("hex")}.json`,
	);
}

function writeState(dataDir: string, state: unknown): void {
	const settingsDir = join(dataDir, "settings", "composio");
	mkdirSync(settingsDir, { recursive: true });
	writeFileSync(statePath(dataDir), JSON.stringify(state, null, "\t"));
}

function readStateFile(dataDir: string): {
	toolkits?: Record<
		string,
		{ connectedAccountId?: string; tools?: unknown[] } | undefined
	>;
	cancelledAccountIds?: string[];
} {
	return JSON.parse(readFileSync(statePath(dataDir), "utf8"));
}

/** Signed-in and entitled: the availability probe (listConnections) succeeds. */
function makeAvailable(connections: unknown[] = []): void {
	proxy.listConnections.mockResolvedValue(connections);
}

beforeEach(() => {
	identity.accountId = "account-a";
	beta.enabled = true;
	beta.removed = false;
	beta.unavailable = false;
	vi.clearAllMocks();
	__resetComposioCachesForTesting();
	// Sensible defaults; individual tests override.
	proxy.listConnections.mockResolvedValue([]);
	proxy.deleteConnection.mockResolvedValue(undefined);
	proxy.fetchConnectableToolkits.mockResolvedValue([]);
	// waitForConnectionActive resolves immediately by default (connection active).
	proxy.waitForConnectionActive.mockResolvedValue(undefined);
});

afterEach(() => {
	if (originalDataDir === undefined) delete process.env.CLINE_DATA_DIR;
	else process.env.CLINE_DATA_DIR = originalDataDir;
	if (originalClineDir === undefined) delete process.env.CLINE_DIR;
	else process.env.CLINE_DIR = originalClineDir;
	for (const path of cleanupPaths.splice(0)) {
		rmSync(path, { recursive: true, force: true });
	}
});

describe("parseComposioToolkitSlug", () => {
	it("accepts well-formed slugs case-insensitively and rejects malformed ones", () => {
		expect(parseComposioToolkitSlug("Gmail ")).toBe("gmail");
		expect(parseComposioToolkitSlug("googlecalendar")).toBe("googlecalendar");
		expect(() => parseComposioToolkitSlug("bad slug!")).toThrow(
			/Invalid Composio toolkit slug/,
		);
	});
});

describe("account isolation", () => {
	it("does not reuse another account's state, availability, or catalog", async () => {
		const dir = useTempDataDir();
		writeState(dir, {
			toolkits: {
				github: {
					connectedAccountId: "a-github",
					tools: [{ slug: "GITHUB_LIST_ISSUES" }],
				},
			},
		});
		proxy.fetchConnectableToolkits.mockResolvedValue([
			{ slug: "github", name: "A catalog" },
		]);
		expect(
			(await getComposioStatus()).integrations.find(
				(x) => x.toolkit === "github",
			)?.status,
		).toBe("connected");
		expect((await listComposioToolkits()).toolkits[0].name).toBe("A catalog");
		proxy.listConnections.mockClear();
		identity.accountId = "account-b";
		proxy.fetchConnectableToolkits.mockResolvedValue([
			{ slug: "gmail", name: "B catalog" },
		]);
		expect(
			(await getComposioStatus()).integrations.every(
				(x) => x.status === "not_connected",
			),
		).toBe(true);
		expect(proxy.listConnections).toHaveBeenCalled();
		expect((await listComposioToolkits()).toolkits.map((x) => x.name)).toEqual([
			"B catalog",
		]);
		identity.accountId = "account-a";
		expect(readStateFile(dir).toolkits?.github?.connectedAccountId).toBe(
			"a-github",
		);
	});

	it("discards metadata from a catalog request completed after switching accounts", async () => {
		useTempDataDir();
		let complete!: (items: unknown[]) => void;
		proxy.fetchConnectableToolkits.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					complete = resolve;
				}),
		);
		const request = listComposioToolkits();
		await vi.waitFor(() => expect(complete).toBeTypeOf("function"));
		identity.accountId = "account-b";
		complete([{ slug: "github", name: "Private A catalog" }]);
		expect((await request).toolkits).toEqual([]);
	});

	it("keeps an abandoned connection's tombstone under its original account", async () => {
		const dir = useTempDataDir();
		let complete!: (result: { connectedAccountId: string }) => void;
		proxy.initiateConnection.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					complete = resolve;
				}),
		);
		const request = connectComposioToolkit("github");
		await vi.waitFor(() => expect(complete).toBeTypeOf("function"));
		identity.accountId = "account-b";
		writeState(dir, {
			toolkits: {
				github: {
					connectedAccountId: "b-github",
					tools: [{ slug: "GITHUB_LIST_ISSUES" }],
				},
			},
		});
		proxy.deleteConnection.mockRejectedValue(
			new ConnectorsApiError("account changed", 401),
		);
		complete({ connectedAccountId: "a-pending" });
		expect((await request).alreadyConnected).toBeUndefined();
		expect(readStateFile(dir).toolkits?.github?.connectedAccountId).toBe(
			"b-github",
		);
		expect(readStateFile(dir).cancelledAccountIds).toBeUndefined();
		expect(proxy.deleteConnection).toHaveBeenCalledWith(
			"a-pending",
			expect.objectContaining({ accountId: "account-a" }),
		);
		identity.accountId = "account-a";
		expect(readStateFile(dir).cancelledAccountIds).toContain("a-pending");
	});
});

describe("availability gating (proxy entitlement)", () => {
	it("reports unconfigured and hides connectors when the proxy denies access", async () => {
		useTempDataDir();
		proxy.listConnections.mockRejectedValue(
			new ConnectorsApiError("not entitled", 403),
		);
		const status = await getComposioStatus();
		expect(status.configured).toBe(false);
		const catalog = await listComposioToolkits();
		expect(catalog).toEqual({ configured: false, toolkits: [] });
	});

	it("refuses to start a connection when the proxy denies access", async () => {
		useTempDataDir();
		proxy.listConnections.mockRejectedValue(
			new ConnectorsApiError("sign in", 401),
		);
		await expect(connectComposioToolkit("gmail")).rejects.toThrow(
			/Sign in to your Cline account/,
		);
		expect(proxy.initiateConnection).not.toHaveBeenCalled();
	});

	it("drops materialized connectors from state when access is lost", async () => {
		const dir = useTempDataDir();
		writeState(dir, {
			toolkits: {
				github: {
					connectedAccountId: "ca_1",
					connectedAt: "2026-08-28T00:00:00.000Z",
					tools: [{ slug: "GITHUB_CREATE_AN_ISSUE" }],
				},
			},
		});
		proxy.listConnections.mockRejectedValue(
			new ConnectorsApiError("signed out", 401),
		);
		const status = await getComposioStatus();
		expect(status.configured).toBe(false);
		expect(readStateFile(dir).toolkits).toEqual({});
	});

	it("a transient (5xx/offline) probe failure does not flip the feature off", async () => {
		useTempDataDir();
		proxy.listConnections.mockRejectedValue(
			new ConnectorsApiError("upstream 502", 502),
		);
		const status = await getComposioStatus();
		// Assume still-available; the real operation would surface the error.
		expect(status.configured).toBe(true);
	});
});

describe("getComposioStatus", () => {
	it("does not import disabled ACTIVE accounts", async () => {
		useTempDataDir();
		makeAvailable([
			{
				id: "ca_disabled",
				toolkit: { slug: "gmail" },
				status: "ACTIVE",
				is_disabled: true,
			},
		]);
		const status = await getComposioStatus({ refresh: true });
		expect(
			status.integrations.find((entry) => entry.toolkit === "gmail")?.status,
		).toBe("not_connected");
	});

	it("preserves stored connectors when the complete remote list cannot be fetched", async () => {
		const dir = useTempDataDir();
		const stored = {
			toolkits: {
				github: {
					connectedAccountId: "ca_1",
					tools: [{ slug: "GITHUB_LIST_ISSUES" }],
				},
			},
		};
		writeState(dir, stored);
		proxy.listConnections.mockRejectedValue(
			new ConnectorsApiError("later page failed", 502),
		);
		await getComposioStatus({ refresh: true });
		expect(readStateFile(dir).toolkits).toEqual(stored.toolkits);
	});
	it("reports the recommended set as disconnected when signed in with nothing connected", async () => {
		useTempDataDir();
		makeAvailable();
		const status = await getComposioStatus();
		expect(status.configured).toBe(true);
		expect(status.integrations.map((entry) => entry.toolkit)).toEqual([
			"gmail",
			"googlecalendar",
			"github",
		]);
		expect(
			status.integrations.every((entry) => entry.status === "not_connected"),
		).toBe(true);
	});

	it("reports connected toolkits from persisted state", async () => {
		const dir = useTempDataDir();
		makeAvailable();
		writeState(dir, {
			toolkits: {
				github: {
					connectedAccountId: "ca_123",
					connectedAt: "2026-08-28T00:00:00.000Z",
					tools: [{ slug: "GITHUB_CREATE_AN_ISSUE", name: "Create issue" }],
				},
			},
		});
		const status = await getComposioStatus();
		const github = status.integrations.find((e) => e.toolkit === "github");
		expect(github?.status).toBe("connected");
		expect(github).not.toHaveProperty("toolNames");
	});

	it("refreshes connection metadata without persisting app schemas", async () => {
		const dir = useTempDataDir();
		makeAvailable([
			{
				id: "ca_calendar",
				status: "ACTIVE",
				toolkit: { slug: "googlecalendar" },
			},
		]);
		const connection = {
			connectedAccountId: "ca_calendar",
			connectedAt: "2026-08-28T00:00:00.000Z",
			name: "Google Calendar",
		};
		writeState(dir, { toolkits: { googlecalendar: connection } });
		const status = await getComposioStatus({ refresh: true });
		const summary = status.integrations.find(
			(e) => e.toolkit === "googlecalendar",
		);
		expect(summary?.status).toBe("connected");
		expect(summary?.error).toBeUndefined();
		expect(readStateFile(dir).toolkits?.googlecalendar).toEqual(connection);
		expect(summary).not.toHaveProperty("toolNames");
	});

	it("does not restore a connector disconnected while remote connections are refreshing", async () => {
		const dir = useTempDataDir();
		const tools = [{ slug: "GOOGLECALENDAR_LIST_EVENTS" }];
		writeState(dir, {
			toolkits: {
				googlecalendar: { connectedAccountId: "ca_calendar", tools },
			},
		});
		makeAvailable([
			{
				id: "ca_calendar",
				status: "ACTIVE",
				toolkit: { slug: "googlecalendar" },
			},
		]);
		await getComposioStatus(); // Cache the availability probe before delaying refresh.
		let complete!: (tools: unknown[]) => void;
		proxy.listConnections.mockResolvedValueOnce([]).mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					complete = resolve;
				}),
		);
		const refresh = getComposioStatus({ refresh: true });
		await vi.waitFor(() => expect(complete).toBeTypeOf("function"));
		await disconnectComposioToolkit("googlecalendar");
		complete([
			{
				id: "ca_calendar",
				status: "ACTIVE",
				toolkit: { slug: "googlecalendar" },
			},
		]);
		const status = await refresh;
		expect(readStateFile(dir).toolkits?.googlecalendar).toBeUndefined();
		expect(
			status.integrations.find((e) => e.toolkit === "googlecalendar")?.status,
		).toBe("not_connected");
	});

	it("uninstalls every connector in the removed Cline provider stage", async () => {
		const dir = useTempDataDir();
		writeState(dir, {
			toolkits: {
				gmail: { connectedAccountId: "ca_gmail" },
				github: { connectedAccountId: "ca_github" },
			},
		});
		beta.removed = true;
		const status = await getComposioStatus({ refresh: true });

		expect(status).toEqual({ configured: false, integrations: [] });
		expect(proxy.deleteConnection).toHaveBeenCalledWith(
			"ca_gmail",
			expect.objectContaining({ accountId: "account-a" }),
		);
		expect(proxy.deleteConnection).toHaveBeenCalledWith(
			"ca_github",
			expect.objectContaining({ accountId: "account-a" }),
		);
		expect(readStateFile(dir).toolkits).toEqual({});
		await expect(connectComposioToolkit("gmail")).rejects.toThrow();
		expect(proxy.initiateConnection).not.toHaveBeenCalled();
	});

	it("does not uninstall connectors when the stage flags are unavailable", async () => {
		const dir = useTempDataDir();
		writeState(dir, {
			toolkits: { gmail: { connectedAccountId: "ca_gmail" } },
		});
		beta.unavailable = true;
		const status = await getComposioStatus({ refresh: true });

		expect(status).toEqual({ configured: false, integrations: [] });
		expect(proxy.deleteConnection).not.toHaveBeenCalled();
		expect(readStateFile(dir).toolkits?.gmail?.connectedAccountId).toBe(
			"ca_gmail",
		);
	});

	it("stops uninstalling when the account changes mid-way", async () => {
		const dir = useTempDataDir();
		writeState(dir, {
			toolkits: {
				gmail: { connectedAccountId: "ca_gmail" },
				github: { connectedAccountId: "ca_github" },
			},
		});
		beta.removed = true;
		proxy.deleteConnection.mockImplementationOnce(async () => {
			identity.accountId = "account-b";
		});
		await getComposioStatus({ refresh: true });

		expect(proxy.deleteConnection).toHaveBeenCalledTimes(1);
	});

	it("keeps a connector whose revocation failed in the removed stage and retries it", async () => {
		const dir = useTempDataDir();
		writeState(dir, {
			toolkits: { gmail: { connectedAccountId: "ca_gmail" } },
		});
		beta.removed = true;
		proxy.deleteConnection.mockRejectedValueOnce(new Error("offline"));
		await getComposioStatus();
		expect(readStateFile(dir).toolkits?.gmail?.connectedAccountId).toBe(
			"ca_gmail",
		);

		await getComposioStatus();
		expect(proxy.deleteConnection).toHaveBeenCalledTimes(2);
		expect(readStateFile(dir).toolkits).toEqual({});
	});

	it("removes a locally-stored toolkit the proxy no longer lists (revoked remotely)", async () => {
		const dir = useTempDataDir();
		makeAvailable([]); // proxy list is authoritative → absent means revoked
		writeState(dir, {
			toolkits: {
				github: {
					connectedAccountId: "ca_gone",
					connectedAt: "2026-08-28T00:00:00.000Z",
					tools: [{ slug: "GITHUB_CREATE_AN_ISSUE" }],
				},
			},
		});
		const status = await getComposioStatus({ refresh: true });
		expect(
			status.integrations.find((e) => e.toolkit === "github")?.status,
		).toBe("not_connected");
		expect(readStateFile(dir).toolkits).toEqual({});
	});
});

describe("listComposioToolkits", () => {
	it("maps the proxy catalog into browsable entries", async () => {
		useTempDataDir();
		makeAvailable();
		proxy.fetchConnectableToolkits.mockResolvedValue([
			{
				slug: "gmail",
				name: "Gmail",
				description: "Email",
				logo: "https://logos/gmail.png",
				categories: ["Email"],
				toolsCount: 20,
			},
			{ slug: "bad slug!", name: "Broken" }, // dropped: invalid slug
		]);
		const catalog = await listComposioToolkits();
		expect(catalog.configured).toBe(true);
		expect(catalog.toolkits.map((t) => t.slug)).toEqual(["gmail"]);
		expect(catalog.toolkits[0].recommended).toBe(true);
		expect(catalog.toolkits[0].toolsCount).toBe(20);
	});
});

describe("connectComposioToolkit", () => {
	it("initiates through the proxy, waits, and finalizes connection metadata", async () => {
		const dir = useTempDataDir();
		makeAvailable();
		proxy.initiateConnection.mockResolvedValue({
			connectedAccountId: "ca_new",
			redirectUrl: "https://connect.example/ca_new",
		});
		const result = await connectComposioToolkit("gmail");
		expect(result.redirectUrl).toContain("ca_new");
		expect(proxy.initiateConnection).toHaveBeenCalledWith(
			"gmail",
			expect.anything(),
		);
		// The background waiter resolved immediately; the finalize wrote connection metadata.
		await vi.waitFor(() => {
			expect(readStateFile(dir).toolkits?.gmail?.connectedAccountId).toBe(
				"ca_new",
			);
		});
		expect(readStateFile(dir).toolkits?.gmail).not.toHaveProperty("tools");
	});

	it("finalizes a redirect-less connection inline and reports alreadyConnected", async () => {
		const dir = useTempDataDir();
		makeAvailable();
		proxy.initiateConnection.mockResolvedValue({
			connectedAccountId: "ca_direct",
			// no redirectUrl → already authorized
		});
		const result = await connectComposioToolkit("github");
		expect(result.alreadyConnected).toBe(true);
		expect(readStateFile(dir).toolkits?.github?.connectedAccountId).toBe(
			"ca_direct",
		);
		expect(readStateFile(dir).toolkits?.github).not.toHaveProperty("tools");
	});

	it("overlapping connects are single-flight: only one initiate call is made", async () => {
		useTempDataDir();
		makeAvailable();
		let releaseInitiate: (() => void) | undefined;
		proxy.initiateConnection.mockImplementation(
			() =>
				new Promise((resolve) => {
					releaseInitiate = () =>
						resolve({
							connectedAccountId: "ca_single",
							redirectUrl: "https://connect.example/ca_single",
						});
				}),
		);
		proxy.waitForConnectionActive.mockImplementation(
			() => new Promise(() => {}),
		);
		const first = connectComposioToolkit("gmail");
		await vi.waitFor(() => {
			expect(proxy.initiateConnection).toHaveBeenCalledTimes(1);
		});
		// A second connect lands mid-initiation, before any pending entry exists.
		const second = await connectComposioToolkit("gmail");
		expect(second.redirectUrl).toBeUndefined();
		expect(proxy.initiateConnection).toHaveBeenCalledTimes(1);
		releaseInitiate?.();
		const firstResult = await first;
		expect(firstResult.redirectUrl).toContain("ca_single");
		await cancelComposioConnect("gmail");
	});
});

describe("cancelComposioConnect", () => {
	it("revokes the cancelled attempt via the proxy and refuses to import it later", async () => {
		const dir = useTempDataDir();
		makeAvailable();
		proxy.initiateConnection.mockResolvedValue({
			connectedAccountId: "ca_cancelled",
			redirectUrl: "https://connect.example/ca_cancelled",
		});
		// The waiter never resolves (user still in the browser) until cancel.
		proxy.waitForConnectionActive.mockImplementation(
			() => new Promise(() => {}),
		);
		// The cancel's revocation fails, so only the tombstone protects.
		proxy.deleteConnection.mockRejectedValue(
			new ConnectorsApiError("500 internal", 500),
		);
		await connectComposioToolkit("github");
		await cancelComposioConnect("github");
		expect(proxy.deleteConnection).toHaveBeenCalledWith(
			"ca_cancelled",
			expect.anything(),
		);
		expect(readStateFile(dir).cancelledAccountIds).toContain("ca_cancelled");

		// The browser flow completes afterwards; a refresh sees it ACTIVE but
		// must retry revocation, not import it.
		proxy.listConnections.mockResolvedValue([
			{ id: "ca_cancelled", status: "ACTIVE", toolkit: { slug: "github" } },
		]);
		const status = await getComposioStatus({ refresh: true });
		expect(
			status.integrations.find((e) => e.toolkit === "github")?.status,
		).toBe("not_connected");
		expect(readStateFile(dir).toolkits ?? {}).toEqual({});
	});

	it("prunes the tombstone once the revocation is confirmed", async () => {
		const dir = useTempDataDir();
		makeAvailable();
		proxy.initiateConnection.mockResolvedValue({
			connectedAccountId: "ca_pruned",
			redirectUrl: "https://connect.example/ca_pruned",
		});
		proxy.waitForConnectionActive.mockImplementation(
			() => new Promise(() => {}),
		);
		proxy.deleteConnection.mockResolvedValue(undefined); // confirmed gone
		await connectComposioToolkit("github");
		await cancelComposioConnect("github");
		expect(readStateFile(dir).cancelledAccountIds).toBeUndefined();
	});
});

describe("disconnectComposioToolkit", () => {
	const storedGithub = {
		toolkits: {
			github: {
				connectedAccountId: "ca_github",
				connectedAt: "2026-08-28T00:00:00.000Z",
				tools: [{ slug: "GITHUB_CREATE_AN_ISSUE" }],
			},
		},
	};

	it("deletes the connection through the proxy (revoke_on_delete server-side)", async () => {
		const dir = useTempDataDir();
		makeAvailable();
		writeState(dir, storedGithub);
		const status = await disconnectComposioToolkit("github");
		expect(proxy.deleteConnection).toHaveBeenCalledWith(
			"ca_github",
			expect.anything(),
		);
		expect(
			status.integrations.find((e) => e.toolkit === "github")?.status,
		).toBe("not_connected");
		expect(readStateFile(dir).toolkits).toEqual({});
	});

	it("keeps the connector installed and surfaces the error when revocation fails", async () => {
		const dir = useTempDataDir();
		makeAvailable();
		writeState(dir, storedGithub);
		proxy.deleteConnection.mockRejectedValue(
			new ConnectorsApiError("500 internal", 500),
		);
		await expect(disconnectComposioToolkit("github")).rejects.toThrow(
			/still connected/,
		);
		expect(readStateFile(dir).toolkits?.github).toBeTruthy();
	});

	it("treats a 404 as already-gone and removes local state", async () => {
		const dir = useTempDataDir();
		makeAvailable();
		writeState(dir, storedGithub);
		proxy.deleteConnection.mockRejectedValue(
			new ConnectorsApiError("not found", 404),
		);
		const status = await disconnectComposioToolkit("github");
		expect(
			status.integrations.find((e) => e.toolkit === "github")?.status,
		).toBe("not_connected");
		expect(readStateFile(dir).toolkits).toEqual({});
	});
});

describe("Composio beta access", () => {
	it("hides saved connectors and catalog without making proxy requests", async () => {
		const dir = useTempDataDir();
		writeState(dir, {
			toolkits: {
				gmail: {
					connectedAccountId: "ca_gmail",
					tools: [{ slug: "GMAIL_SEND_EMAIL" }],
				},
			},
		});
		beta.enabled = false;
		expect(await getComposioStatus({ refresh: true })).toEqual({
			configured: false,
			integrations: [],
		});
		expect(await listComposioToolkits()).toEqual({
			configured: false,
			toolkits: [],
		});
		await expect(connectComposioToolkit("gmail")).rejects.toThrow(
			/not be enabled/,
		);
		expect(proxy.listConnections).not.toHaveBeenCalled();
		expect(proxy.fetchConnectableToolkits).not.toHaveBeenCalled();
		expect(proxy.initiateConnection).not.toHaveBeenCalled();
	});

	it("does not reuse cached availability after beta access is removed", async () => {
		useTempDataDir();
		await getComposioStatus();
		proxy.listConnections.mockClear();
		beta.enabled = false;
		expect(await getComposioStatus()).toEqual({
			configured: false,
			integrations: [],
		});
		expect(proxy.listConnections).not.toHaveBeenCalled();
	});
});

describe("connector operation ordering", () => {
	const storedGithub = {
		toolkits: {
			github: {
				connectedAccountId: "ca_old",
				tools: [{ slug: "GITHUB_LIST_ISSUES" }],
			},
		},
	};

	afterEach(() => vi.restoreAllMocks());

	it.each([
		0, -1_000,
	])("keeps a newer reconnect while disconnect is pending (clock delta %i)", async (clockDelta) => {
		const clock = vi.spyOn(Date, "now").mockReturnValue(10_000);
		const dir = useTempDataDir();
		writeState(dir, storedGithub);
		let releaseDelete!: () => void;
		proxy.deleteConnection.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					releaseDelete = resolve;
				}),
		);
		proxy.initiateConnection.mockResolvedValue({
			connectedAccountId: "ca_new",
		});
		const disconnect = disconnectComposioToolkit("github");
		await vi.waitFor(() =>
			expect(proxy.deleteConnection).toHaveBeenCalledOnce(),
		);
		clock.mockReturnValue(10_000 + clockDelta);
		try {
			expect((await connectComposioToolkit("github")).alreadyConnected).toBe(
				true,
			);
		} finally {
			releaseDelete();
			await disconnect;
		}
		expect(readStateFile(dir).toolkits?.github?.connectedAccountId).toBe(
			"ca_new",
		);
		expect(proxy.deleteConnection).not.toHaveBeenCalledWith(
			"ca_new",
			expect.anything(),
		);
	});

	it.each([
		0, -1_000,
	])("honors a newer disconnect while connect is pending (clock delta %i)", async (clockDelta) => {
		const clock = vi.spyOn(Date, "now").mockReturnValue(10_000);
		const dir = useTempDataDir();
		writeState(dir, storedGithub);
		let releaseInitiation!: () => void;
		proxy.initiateConnection.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					releaseInitiation = () => resolve({ connectedAccountId: "ca_new" });
				}),
		);
		const connect = connectComposioToolkit("github");
		await vi.waitFor(() =>
			expect(proxy.initiateConnection).toHaveBeenCalledOnce(),
		);
		clock.mockReturnValue(10_000 + clockDelta);
		try {
			await disconnectComposioToolkit("github");
		} finally {
			releaseInitiation();
		}
		expect((await connect).alreadyConnected).toBeUndefined();
		expect(readStateFile(dir).toolkits).toEqual({});
		expect(proxy.deleteConnection).toHaveBeenCalledWith(
			"ca_new",
			expect.anything(),
		);
	});
});
