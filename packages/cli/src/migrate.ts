import { migrateGame } from "@air-jam/devtools/migrations";
import type { Command } from "commander";
import kleur from "kleur";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { resolveAirJamBootstrapAssetsDir } from "./scaffold";

export function registerMigrateCommand(program: Command) {
  program
    .command("migrate")
    .description(
      "Move a game's source and @air-jam/* ranges to this Air Jam release",
    )
    .option("--dir <path>", "Game project directory", process.cwd())
    .option(
      "--from <version>",
      "Air Jam version the game was written for; without it, every migration up to this release is checked",
    )
    .option("--dry-run", "Report what would change without writing", false)
    .option("--json", "Print one machine-readable JSON document", false)
    .action(
      async (input: {
        dir: string;
        from?: string;
        dryRun: boolean;
        json: boolean;
      }) => {
        const report = await migrateGame({
          cwd: input.dir,
          from: input.from ?? null,
          dryRun: input.dryRun,
          agentGuide: await readFile(
            path.join(resolveAirJamBootstrapAssetsDir(), "AGENTS.md"),
            "utf8",
          ),
        });
        if (report.decisions.length) process.exitCode = 1;
        if (input.json) {
          process.stdout.write(`${JSON.stringify(report)}\n`);
          return;
        }
        console.log(
          `${report.written ? "Moved" : "Would move"} to Air Jam ${report.to} ${
            report.from === null
              ? "(no --from given: checked every migration)"
              : `from ${report.from}`
          }`,
        );
        for (const migration of report.applied)
          console.log(
            `  ${kleur.green("✓")} ${migration.title}: ${migration.files.join(", ")}`,
          );
        for (const dependency of report.dependencies)
          console.log(
            `  ${kleur.green("✓")} ${dependency.name} ${dependency.from} -> ${dependency.to}`,
          );
        if (!report.applied.length && !report.dependencies.length)
          console.log("  Nothing to move.");
        for (const note of report.notes)
          console.log(
            `  ${kleur.cyan("note")} ${note.file ? `${note.file}${note.line ? `:${note.line}` : ""} ` : ""}${note.message}`,
          );
        if (report.decisions.length) {
          console.log(
            kleur.yellow(
              `\nNothing was written: ${report.decisions.length} ${report.decisions.length === 1 ? "place needs" : "places need"} a decision before the game moves. Lines refer to the files as they are now; decide them, then run migrate again.`,
            ),
          );
          for (const decision of report.decisions)
            console.log(
              `  ${decision.file}:${decision.line}:${decision.column} ${decision.message}\n    ${kleur.dim(guideHint(decision.guide))}`,
            );
        }
        if (report.dependencies.length && report.written)
          console.log("\nInstall dependencies, then typecheck the game.");
      },
    );
}

const guideHint = (guide: string) => {
  const [page, section] = guide.replace(/^\/docs\//, "").split("#");
  return `airjam docs read ${page}${section ? ` (section #${section})` : ""}`;
};
