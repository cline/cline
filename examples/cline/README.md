# Cline: read the route's own facts from the listing

- Upstream: `cline/cline`, mapped at `fa6a3452` (apps/vscode/src/shared/api.ts
  `ModelInfo`). Deliverables: `client/check.ts` (reference client, bun/node) and
  `server/` (a listing item whose `describedby` carries the provider-layer facts
  document `examples/facts/openrouter.claude-sonnet-5.5.json` inline, contract H4).
- Integration point: where `ModelInfo` is populated from a provider's model list —
  facts `limit.context`/`limit.output` would feed the same fields, under explicit
  user configuration (C4). Only the `describedby` extension is read; native model
  listing members are untouched.
- Behavior: decode `describedby` data, verify size and sha256 over the exact bytes,
  read limits type-checked; any failure is a warning and behavior is unchanged (C1-C5).
- Verification: `bun client/check.ts server/listing.json` prints
  `{"model":"anthropic/claude-sonnet-5.5","layer":"provider","context":1000000,"output":128000}`
  with digest and size verified. Not wired into a Cline checkout; the checker is the
  contract logic the model-list load path would call.
