// Local finder: runs sources that need the owner's own logins (the `yc` CLI's
// Bookface session, `gh`'s GitHub token, `bird`'s X browser cookies) on this
// machine, then pushes the
// results to the deployed app. Credentials never leave the machine; only the
// found companies/people/signals are sent.
//
//   pnpm scout yc "ios app, mac ci"      Bookface company search via `yc`
//   pnpm scout yc-json results.json       import saved `yc ... --json` output
//   pnpm scout ycdir "ios testing, qa"    the public YC directory (no login)
//   pnpm scout github                     GitHub Actions macOS/Xcode workflows
//   pnpm scout hn                         Hacker News pain-point launches
//   pnpm scout x ["q1, q2"]               X posts about Mac CI / Mac minis via `bird`
//   add --dry to print instead of import, --category "Name" to file them
//   under that persona, --project "Name" to file them in that project
//
// Env (.env.local): OUTBOUND_URL (default https://threadline.viraat.dev), IMPORT_TOKEN.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { config } from "dotenv";

import { findMacCiTeams } from "@/lib/sources/github";
import { searchHackerNews } from "@/lib/sources/hn";
import type { FindResult } from "@/lib/sources/types";
import { DEFAULT_X_QUERIES, mergeResults, parseBirdSearch } from "@/lib/sources/x";
import { parseYcCliOutput, searchYcDirectory } from "@/lib/sources/yc";

config({ path: [".env.local", ".env"], quiet: true });

const argv = process.argv.slice(2);
const categoryAt = argv.indexOf("--category");
const category = categoryAt >= 0 ? argv[categoryAt + 1] : undefined;
if (categoryAt >= 0 && !category) throw new Error('--category needs a name, e.g. --category "iOS teams"');
const projectAt = argv.indexOf("--project");
const project = projectAt >= 0 ? argv[projectAt + 1] : undefined;
if (projectAt >= 0 && !project) throw new Error('--project needs a name, e.g. --project "Libra"');
// Each flag and the value after it.
const flagged = new Set([categoryAt, projectAt].filter((at) => at >= 0).flatMap((at) => [at, at + 1]));
const args = argv.filter((arg, index) => arg !== "--dry" && !flagged.has(index));
const dry = argv.includes("--dry");
const [command, ...rest] = args;

const INSTALL: Record<string, string> = {
  yc: "Install: curl -fsSL https://bookface.ycombinator.com/cli/install.sh | bash && yc login",
  // Reads auth_token/ct0 from your browser; be logged in to x.com there.
  bird: "Install: npm i -g @jtsang/bird@0.8.1, then check `bird whoami`.",
};

function run(binary: string, argv: string[]): string {
  try {
    return execFileSync(binary, argv, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"] });
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    throw new Error(
      missing
        ? `\`${binary}\` is not installed. ${INSTALL[binary] ?? ""}`
        : `\`${binary} ${argv[0] ?? ""}\` failed.`,
    );
  }
}

async function find(): Promise<FindResult> {
  switch (command) {
    case "yc": {
      const queries = (rest.join(" ") || "ios app, macos app, mobile ci")
        .split(",")
        .map((q) => q.trim())
        .filter(Boolean)
        .slice(0, 8);
      const output = run("yc", ["tools", "run", "search.companies", "--input", JSON.stringify({ queries }), "--json"]);
      return { ...parseYcCliOutput(output), source: "yc-cli" };
    }
    case "yc-json": {
      if (!rest[0]) throw new Error("Usage: pnpm scout yc-json <file.json>");
      return { ...parseYcCliOutput(readFileSync(rest[0], "utf8")), source: "yc-cli" };
    }
    case "ycdir": {
      if (!rest.length) throw new Error('Usage: pnpm scout ycdir "phrase, phrase"');
      return searchYcDirectory({ query: rest.join(" "), limit: Number(process.env.YC_LIMIT ?? 60) });
    }
    case "github": {
      const token = process.env.GITHUB_TOKEN || run("gh", ["auth", "token"]).trim();
      const found = await findMacCiTeams({ token, maxOrgs: Number(rest[0]) || 40 });
      // A macOS workflow in a repo nobody has pushed to in months is history,
      // not a team feeling Mac CI pain today.
      const cutoff = Date.now() - Number(process.env.GITHUB_SINCE_DAYS ?? 180) * 86_400_000;
      const live = found.companies.filter((company) => company.signals.some((signal) => signal.observedAt && Date.parse(signal.observedAt) >= cutoff));
      return { ...found, companies: live, warnings: [...found.warnings, ...(live.length < found.companies.length ? [`Dropped ${found.companies.length - live.length} with no push in the last ${process.env.GITHUB_SINCE_DAYS ?? 180} days.`] : [])] };
    }
    case "hn":
      return searchHackerNews(rest.length ? { queries: rest.join(" ").split(",").map((q) => q.trim()) } : {});
    case "x": {
      const queries = rest.length ? rest.join(" ").split(",").map((q) => q.trim()).filter(Boolean) : DEFAULT_X_QUERIES;
      const count = process.env.X_PER_QUERY ?? "40";
      // Recent posts only: a DM about a post from years ago reads as careless.
      const since = new Date(Date.now() - Number(process.env.X_SINCE_DAYS ?? 90) * 86_400_000).toISOString().slice(0, 10);
      // One query at a time: bird shares one logged-in session.
      const results = queries.map((query) =>
        parseBirdSearch(
          run("bird", ["search", /\bsince:/.test(query) ? query : `${query} since:${since}`, "-n", count, "--json-full", "--plain"]),
          query,
        ),
      );
      return mergeResults(results);
    }
    default:
      throw new Error('Usage: pnpm scout <yc|yc-json|ycdir|github|hn|x> [args] [--dry] [--category "Name"] [--project "Name"]');
  }
}

async function main() {
  const result = await find();
  const people = result.companies.reduce((sum, company) => sum + company.people.length, 0);
  console.log(`${result.source}: ${result.companies.length} companies, ${people} people`);
  for (const warning of result.warnings) console.warn(`  ! ${warning}`);
  if (dry) {
    for (const company of result.companies.slice(0, 25)) {
      console.log(`  ${company.name}${company.domain ? ` (${company.domain})` : ""} — ${company.signals[0]?.title ?? ""}`);
    }
    return;
  }
  const url = (process.env.OUTBOUND_URL ?? "https://threadline.viraat.dev").replace(/\/$/, "");
  const token = process.env.IMPORT_TOKEN;
  if (!token) throw new Error("Set IMPORT_TOKEN in .env.local (the same value as the deployment's IMPORT_TOKEN).");
  const query = new URLSearchParams({ ...(category ? { category } : {}), ...(project ? { project } : {}) }).toString();
  const response = await fetch(`${url}/api/import${query ? `?${query}` : ""}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(result),
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) throw new Error(`Import failed (HTTP ${response.status}): ${String(body.error ?? "")}`);
  console.log(
    `Imported: ${body.newCompanies} new companies, ${body.newPeople} new people, ${body.signals} new signals → ${url}${body.categoryId ? `/categories/${String(body.categoryId)}` : "/prospects"}`,
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
