# Multi-model code review

> ## 📦 This repo is archived — continued as **[More Eyes](https://github.com/A-Liminal-Company/more-eyes)**
>
> This was a hand-curated snapshot of the web app, frozen at 2026-07-31. Development
> continued in the original repo, which is now public under the name **More Eyes**.
>
> The active version has everything here plus a GitHub Action that reviews pull
> requests, a bring-your-own-key MCP server, per-finding rationale, re-review delta
> tracking, diff submissions, and an adversarial red-team pass that tries to build
> each finding's exploit as a second trust signal alongside agreement.
>
> **Go to [A-Liminal-Company/more-eyes](https://github.com/A-Liminal-Company/more-eyes).**

Paste code, have several AI models review it independently, and see where they
agree. Bring your own OpenRouter key.

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/new/template?template=https://github.com/A-Liminal-Company/multi-model-code-review)

> **A reference implementation, not a supported product.** It works and it's
> tested, but it's published because the notes below are hard to find elsewhere
> — not because anyone is on call for it. Fork it, take the ideas, expect no
> roadmap.

An issue five models flagged separately appears as one finding with five voices
behind it. Something only one model caught is visibly one opinion.

---

## What building this actually taught us

The code is a few hundred lines and you could rebuild it in an afternoon. These
five things cost real time to discover, and they're why this repo exists.

### 1. Models ignore `required` in a tool schema

Forced `tool_choice`, with `summary` and `findings` both marked required. Claude
returned 7 findings and **no `summary` field** — `finish_reason: "tool_calls"`,
valid JSON, 1.3k tokens against a 16k limit. Not truncation. The same prompt
included it on a rerun.

A strict parse threw away an entire good review over one missing string. So
`summary` is optional, malformed findings are dropped individually, and only a
response with neither summary nor findings counts as a failure.

**Treat a tool schema as a strong hint, not a contract.** Validate leniently and
degrade per field. → `src/lib/validation.ts`

### 2. Single-pass clustering is order-dependent

Grouping findings by similarity, first match wins. One authorization flaw came
back as two groups — "Missing authorization check" (3 models) and "Broken Access
Control" (2 models). Same bug, almost no shared vocabulary.

Two causes. Title-token overlap alone is too narrow when models describe
identical issues differently. And a finding could start its own group purely
because the findings it would have matched hadn't been processed yet.

Fixed by also comparing descriptions, scoring **best match instead of first
match**, and merging groups until stable. 33 findings → 13 groups, every
critical issue showing full agreement. → `src/lib/consensus.ts`

### 3. Single-provider model slugs fail with no fallback

`qwen/qwen3-coder-plus` returned a hard 404: *"No endpoints available matching
your guardrail restrictions."* Not a spend or key problem — that model is served
by **Alibaba alone**, so an account data policy excluding that one provider left
nowhere to route. `qwen/qwen3-coder` has six providers and worked immediately.

**Prefer multi-provider slugs.** `npm run check:models` warns about
single-provider entries before a user hits one. → `scripts/check-models.ts`

### 4. Synthetic fixtures make consensus look easy

Hand-written test findings share vocabulary, because one person wrote them. Real
models don't. Every clustering bug above survived a green synthetic suite and
appeared on the first live run.

`src/lib/consensus.real.test.ts` runs against a captured real five-model run.
Capture real output early and test against it.

### 5. Asking a model to merge findings over-merges

Token overlap can't see paraphrase — three models calling one defect "chain
unrelated findings", "hide distinct issues" and "join unrelated issues" share
almost no vocabulary. So there's now an opt-in pass that asks a model to merge
the groups lexical matching left split.

Its first run against the captured fixture fused one model's "no check for user
existence" and "no input validation on email field" behind another model's
broader "Missing Input Validation" title — two real issues hidden behind one
name, the exact failure the whole design tries to avoid.

**The fix was cheaper than better prompting: two groups sharing a model are
never merged.** A model that filed them as two findings is asserting they're two
issues, and its own separation is stronger evidence than another model's
grouping. → `src/lib/consensus-llm.ts`

This one is worth generalising. When several models disagree about structure,
the *disagreement itself* is usable signal — you rarely need a smarter judge,
just a rule that respects what one of them already told you.

---

## Design decisions

**Partial failure over all-or-nothing.** Each model's result is stored
separately. One provider failing doesn't discard the reviews that worked — the
failure shows inline. With six reviewers, all-or-nothing throws away good work
over one flaky provider.

**Deterministic consensus by default.** Grouping is plain code: category match
plus token overlap. Free, instant, testable. A wrong merge is worse than no
merge because it hides one issue behind another's title, so it errs toward
over-splitting — a missed match only costs a duplicate row.

The optional model-assisted pass (`CONSENSUS_MERGE_MODEL`) runs **once at
submission**, never at render. Grouping is recomputed on every page view, so a
model call inside it would re-bill on each view and make renders
non-deterministic; the pass stores its answer on the row instead. It fails soft
— a timeout, missing key, or malformed response is logged and the lexical
grouping stands.

**Two-layer timeouts.** SDK timeouts apply *per attempt*, so retries multiply
wall-clock time. There's a 45s socket timeout **and** a hard 90s deadline per
model covering retries. Only the outer one guarantees a bound.

**Not built for serverless.** A six-model review takes 27–90s, beyond typical
function limits, and the rate limiter holds state in process memory — on
serverless each instance would keep its own copy of the budget. Target a single
always-on container.

---

## Getting it running from nothing

You need three things: **Node 22+**, a **Postgres database**, and an
**OpenRouter API key**. No database is bundled — you bring your own, and any
Postgres works.

At any point, run this to see exactly what's still missing:

```bash
npm run setup
```

It checks your Node version, your `.env`, whether the database is reachable, and
whether migrations have run — and prints the specific command to fix whatever
isn't ready.

### 1. Install

```bash
npm install
cp .env.example .env
```

### 2. Get a Postgres database

Pick whichever fits. All three are equally supported.

**Docker — easiest, nothing to install beyond Docker itself:**

```bash
docker compose up -d
```

Then in `.env`:

```
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/code_review"
```

**Postgres you already run locally:**

```bash
createdb code_review
```

```
DATABASE_URL="postgresql://YOUR_USERNAME@localhost:5432/code_review"
```

**Hosted, free tiers available** — [Neon](https://neon.tech),
[Supabase](https://supabase.com), or [Railway](https://railway.com). Create a
Postgres instance and paste its connection string into `DATABASE_URL`. Nothing
else changes.

### 3. Get an OpenRouter key

Create one at [openrouter.ai/keys](https://openrouter.ai/keys) and add it as
`OPENROUTER_API_KEY`.

**Set a spend limit on the key.** One submission bills *every* selected model,
so six reviewers is six charges. OpenRouter lets you cap a key's monthly spend —
do that before pointing it at anything large.

### 4. Set an access secret

```bash
openssl rand -hex 32
```

Add it as `APP_ACCESS_SECRET`. This gates the whole app. If it's empty, every
route returns 503, which reads as a broken app rather than a missing setting.

### 5. Create the tables and start

```bash
npx prisma generate
npx prisma migrate deploy
npm run dev
```

Open `http://localhost:3000/?secret=<your APP_ACCESS_SECRET>` once. The app sets
an httpOnly cookie and immediately redirects to the same URL without the query
string, so the secret doesn't linger in the address bar, in `Referer` headers, or
in later access logs. You'll need to do it once per browser and per device.

The cookie holds a signed token derived from the secret, never the secret itself,
so a captured cookie isn't a captured master credential. Rotating
`APP_ACCESS_SECRET` invalidates every issued token. If even one history entry
matters in your setup, send the secret as an `x-access-secret` header instead —
same path, no redirect.

### Environment variables

| Variable | Required | Notes |
|---|---|---|
| `DATABASE_URL` | **Yes** | Postgres connection string. You supply the database. |
| `OPENROUTER_API_KEY` | **Yes** | Powers every reviewer. Set a spend limit. |
| `APP_ACCESS_SECRET` | **Yes** | Gates the app. Empty means 503 on every route. |
| `ANTHROPIC_API_KEY` | No | Only if you repoint the Claude entry in `src/lib/models.ts` at the Anthropic API directly. |
| `REVIEW_REQUEST_TIMEOUT_MS` | No | Per-attempt socket timeout. Default 45000. |
| `REVIEW_DEADLINE_MS` | No | Hard ceiling per model, retries included. Default 90000. |
| `TRUSTED_PROXY_HOPS` | No | Proxies in front of the app. Default 1. The rate-limit key is read from the *right* of `X-Forwarded-For` so the caller can't choose it. |
| `RATE_LIMIT_GLOBAL_MAX` | No | Model calls per minute across all clients combined. Default 120. |
| `CONSENSUS_MERGE_MODEL` | No | An OpenRouter slug enabling the consensus merge pass. Unset by default. |

Access is a single shared secret — enough to keep an internal tool off the open
internet, not a substitute for real auth. Submitted code is stored in plaintext
in your database.

### Deploying

The Railway button above provisions the app and a Postgres database together,
and injects `DATABASE_URL` for you — you supply the other two variables.

Deploying elsewhere works too, with one constraint: **this is built for a single
always-on container, not serverless.** A six-model review takes 27–90s, beyond
typical function limits, and the rate limiter holds state in process memory, so
each serverless instance would keep its own copy of the budget.

## Reviewers

Six models across six labs, all tool-capable:

| Model | Lab |
|---|---|
| Claude Sonnet 5 | Anthropic |
| GPT-5.5 | OpenAI |
| Gemini 3.5 Flash | Google |
| Grok 4.5 | xAI |
| DeepSeek V3.1 | DeepSeek |
| Qwen3 Coder | Qwen |

Edit `src/lib/models.ts`, then run `npm run check:models` to confirm each slug
still exists, still supports tools, and has more than one provider.

## Commands

```bash
npm run setup          # check what still needs configuring
npm run dev            # development server
npm test               # vitest
npm run lint           # eslint
npm run build          # production build
npm run check:models   # verify the registry against OpenRouter's catalogue
```

## Layout

```
src/
  app/
    page.tsx              submission history
    submit/               the form
    review/[id]/          consensus view + per-model summaries
    api/reviews/          POST fans out to models, GET lists
    api/health/           platform healthcheck, exempt from the gate
  lib/
    models.ts             reviewer registry
    providers/            shared prompt + Anthropic and OpenRouter clients
    consensus.ts          groups findings describing the same issue
    validation.ts         zod schemas for input and model output
    consensus-llm.ts      optional model-assisted merge pass, off by default
    access-token.ts       issues and verifies the signed access cookie
    client-key.ts         rate-limit key, read from trusted proxy headers
    rate-limit.ts         30 model calls/min per client, 120 overall
  proxy.ts                shared-secret gate + security headers
```

## Prompt injection

Submitted content is wrapped in delimited tags marked untrusted, with angle
brackets escaped so input can't close them, and the system prompt instructs the
model to report injection attempts as findings rather than obey them.

This is defense in depth, not a guarantee. Forced `tool_choice` constrains the
response *shape*, not its *content* — crafted input can still steer what a model
reports. **Reviews are advisory. A clean review is not evidence that code is
correct, and this is not a security gate.**

## Review status

[`CODE_REVIEW.md`](CODE_REVIEW.md) tracks every finding from reviewing this
codebase — what was found, what was done, what remains. It's included because
the "Remains" notes are the honest part: accepted limits, not oversights.

`.claude/skills/code-review-app-review/SKILL.md` is a Claude Code skill that
re-verifies each finding against the actual code rather than trusting the
document, sweeps for new issues, and updates the changelog.

## Known limitations

- Shared-secret auth — no per-user identity or audit trail. A token proves its
  holder presented the secret, not who they are.
- Rate limiting is in-memory and per-process; resets on restart, doesn't
  coordinate across instances.
- The per-client rate-limit key assumes exactly `TRUSTED_PROXY_HOPS` proxies in
  front. Set it wrong and the key is either caller-controlled or shared by
  everyone. The global ceiling bounds spend either way.
- `script-src` allows `'unsafe-inline'` because Next inlines hydration scripts.
- Consensus still splits the tail occasionally — deliberate, see above.

## License

MIT — see [LICENSE](LICENSE).
