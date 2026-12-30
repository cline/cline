import { describe, expect, it } from "vitest";
import { buildInviteUrl, resolveClineHubServerOptions } from "./options";

describe("resolveClineHubServerOptions", () => {
	it("brackets an IPv6 loopback host in the default public URL", () => {
		const options = resolveClineHubServerOptions({ HOST: "::1" });
		expect(options.host).toBe("::1");
		expect(options.publicUrl).toBe("http://[::1]:8787");
		expect(buildInviteUrl(options.publicUrl, undefined)).toBe(
			"http://[::1]:8787/",
		);
	});

	it("brackets a non-loopback IPv6 host in the default public URL", () => {
		const options = resolveClineHubServerOptions({
			HOST: "2001:db8::1",
			ROOM_SECRET: "invite-123",
		});
		expect(options.publicUrl).toBe("http://[2001:db8::1]:8787");
	});

	it("keeps the IPv4 and wildcard defaults unchanged", () => {
		expect(resolveClineHubServerOptions({}).publicUrl).toBe(
			"http://127.0.0.1:8787",
		);
		expect(
			resolveClineHubServerOptions({
				HOST: "0.0.0.0",
				ROOM_SECRET: "invite-123",
			}).publicUrl,
		).toBe("http://127.0.0.1:8787");
	});
});
