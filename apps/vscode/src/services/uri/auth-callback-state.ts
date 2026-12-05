import { randomBytes } from "node:crypto"

/**
 * How long a pending auth callback state stays valid before it expires.
 * Matches the 10 minute window used by the OCA PKCE state map.
 */
const AUTH_CALLBACK_STATE_TTL_MS = 10 * 60 * 1000

/**
 * Tracks one-time states for the `/auth` deep-link callback.
 *
 * The `/auth` route is reached from an externally initiated login (for example
 * a browser redirect from Cline web into an already-open editor). Without a
 * state check, any page can deliver `vscode://.../auth?refreshToken=...` and
 * overwrite the user's signed-in session. Initiators call `create()` when a
 * login starts; the callback calls `consume()` to prove it belongs to that
 * login. A state can only be consumed once, which also blocks replay.
 */
class AuthCallbackStateRegistry {
	private static instance: AuthCallbackStateRegistry | null = null
	private readonly pending = new Map<string, number>()

	public static getInstance(): AuthCallbackStateRegistry {
		if (!AuthCallbackStateRegistry.instance) {
			AuthCallbackStateRegistry.instance = new AuthCallbackStateRegistry()
		}
		return AuthCallbackStateRegistry.instance
	}

	/**
	 * Creates a random state for a new login attempt and remembers it as pending.
	 */
	public create(): string {
		const state = randomBytes(32).toString("base64url")
		this.pruneExpired()
		this.pending.set(state, Date.now())
		return state
	}

	/**
	 * Validates and consumes a state. Returns false when the state is missing,
	 * unknown, expired, or already used (replay).
	 */
	public consume(state: string | null | undefined): boolean {
		if (!state) {
			return false
		}
		const createdAt = this.pending.get(state)
		if (createdAt === undefined) {
			return false
		}
		// Consume before the expiry check so a stale state cannot be retried.
		this.pending.delete(state)
		return Date.now() - createdAt <= AUTH_CALLBACK_STATE_TTL_MS
	}

	/**
	 * Clears all pending states. Used by tests and on sign-out.
	 */
	public clear(): void {
		this.pending.clear()
	}

	private pruneExpired(): void {
		const cutoff = Date.now() - AUTH_CALLBACK_STATE_TTL_MS
		for (const [state, createdAt] of this.pending) {
			if (createdAt < cutoff) {
				this.pending.delete(state)
			}
		}
	}
}

export const authCallbackState = AuthCallbackStateRegistry.getInstance()

/** Creates a one-time state at login initiation. */
export function createAuthCallbackState(): string {
	return authCallbackState.create()
}

/** Validates and consumes the state carried by an `/auth` callback. */
export function consumeAuthCallbackState(state: string | null | undefined): boolean {
	return authCallbackState.consume(state)
}

/** Clears pending states (tests and sign-out). */
export function clearAuthCallbackStates(): void {
	authCallbackState.clear()
}
