/**
 * Diagnoses a fresh checkout and reports exactly what is missing.
 *
 * Every failure mode here has a confusing symptom if you hit it cold:
 * an unset APP_ACCESS_SECRET makes every route return 503, which reads as a
 * broken app rather than a missing setting, and an unreachable database
 * surfaces as a Prisma stack trace on first page load.
 *
 * Run with: npm run setup
 */
import { existsSync, readFileSync } from "node:fs";
import { execSync } from "node:child_process";

type Check = {
  label: string;
  ok: boolean;
  detail: string;
  fix?: string[];
};

const checks: Check[] = [];

function loadEnvFile(): Record<string, string> {
  if (!existsSync(".env")) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(".env", "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const i = trimmed.indexOf("=");
    if (i === -1) continue;
    out[trimmed.slice(0, i)] = trimmed
      .slice(i + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
  }
  return out;
}

// --- Node version -----------------------------------------------------------
const major = Number(process.versions.node.split(".")[0]);
checks.push({
  label: "Node 22+",
  ok: major >= 22,
  detail: `found v${process.versions.node}`,
  fix: [
    "Install Node 22 or newer — https://nodejs.org",
    "With nvm:  nvm install 22 && nvm use 22",
  ],
});

// --- .env exists ------------------------------------------------------------
const hasEnvFile = existsSync(".env");
checks.push({
  label: ".env file",
  ok: hasEnvFile,
  detail: hasEnvFile ? "present" : "missing",
  fix: ["cp .env.example .env"],
});

const env = { ...loadEnvFile(), ...process.env } as Record<string, string>;

// --- Required secrets -------------------------------------------------------
const openrouter = env.OPENROUTER_API_KEY?.trim();
checks.push({
  label: "OPENROUTER_API_KEY",
  ok: Boolean(openrouter),
  detail: openrouter ? "set" : "empty — reviews will fail with a 502",
  fix: [
    "Create a key at https://openrouter.ai/keys",
    "Set a spend limit on it — one submission bills every selected model",
    "Add it to .env as OPENROUTER_API_KEY=...",
  ],
});

const secret = env.APP_ACCESS_SECRET?.trim();
checks.push({
  label: "APP_ACCESS_SECRET",
  ok: Boolean(secret),
  detail: secret
    ? `set (${secret.length} chars)`
    : "empty — every route will return 503, which looks like a broken app",
  fix: [
    "Generate one:  openssl rand -hex 32",
    "Add it to .env as APP_ACCESS_SECRET=...",
    "Then visit /?secret=<value> once to set the access cookie",
  ],
});

// --- Database ---------------------------------------------------------------
const dbUrl = env.DATABASE_URL?.trim();

if (!dbUrl) {
  checks.push({
    label: "DATABASE_URL",
    ok: false,
    detail: "empty — you need a Postgres database",
    fix: [
      "Easiest, if you have Docker:",
      "  docker compose up -d",
      '  then set DATABASE_URL="postgresql://postgres:postgres@localhost:5432/code_review"',
      "",
      "Or a Postgres you already run:",
      '  createdb code_review  →  DATABASE_URL="postgresql://USER@localhost:5432/code_review"',
      "",
      "Or a free hosted one (Neon, Supabase, Railway) — paste the connection string.",
    ],
  });
} else {
  const looksPostgres = /^postgres(ql)?:\/\//.test(dbUrl);
  if (!looksPostgres) {
    checks.push({
      label: "DATABASE_URL",
      ok: false,
      detail: "set, but is not a postgres:// URL",
      fix: [
        "This app uses Postgres. SQLite and MySQL URLs will not work.",
        'Expected form: postgresql://USER:PASSWORD@HOST:5432/DATABASE',
      ],
    });
  } else {
    let reachable = false;
    let reason = "";
    try {
      execSync("npx prisma db execute --stdin --schema prisma/schema.prisma", {
        input: "SELECT 1;",
        stdio: ["pipe", "ignore", "pipe"],
        timeout: 25_000,
      });
      reachable = true;
    } catch (err) {
      reason =
        err instanceof Error && "stderr" in err
          ? String((err as { stderr?: Buffer }).stderr ?? "").trim().split("\n").pop() ?? ""
          : "";
    }

    checks.push({
      label: "Database reachable",
      ok: reachable,
      detail: reachable ? "connected" : `cannot connect${reason ? ` — ${reason}` : ""}`,
      fix: [
        "If using Docker:   docker compose up -d",
        "Check the database named in DATABASE_URL exists, and the host and port are right.",
      ],
    });

    if (reachable) {
      let migrated = false;
      try {
        const out = execSync("npx prisma migrate status --schema prisma/schema.prisma", {
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 25_000,
        }).toString();
        migrated = /up to date|No pending migrations/i.test(out);
      } catch {
        migrated = false;
      }

      checks.push({
        label: "Schema migrated",
        ok: migrated,
        detail: migrated ? "up to date" : "migrations not applied",
        fix: ["npx prisma migrate deploy"],
      });
    }
  }
}

// --- Report -----------------------------------------------------------------
console.log("");
for (const c of checks) {
  console.log(`${c.ok ? "  ok " : "  -- "} ${c.label.padEnd(20)} ${c.detail}`);
}

const failed = checks.filter((c) => !c.ok);

if (failed.length === 0) {
  console.log("\nEverything is configured. Start it with:\n\n  npm run dev\n");
  console.log(
    `Then open  http://localhost:3000/?secret=${
      secret ? "<your APP_ACCESS_SECRET>" : "<value>"
    }  once to set the access cookie.\n`
  );
  process.exit(0);
}

console.log(`\n${failed.length} thing${failed.length === 1 ? "" : "s"} to fix:\n`);
for (const c of failed) {
  console.log(`  ${c.label}`);
  for (const line of c.fix ?? []) console.log(line ? `    ${line}` : "");
  console.log("");
}
process.exit(1);
