import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { runPnpm } from "./package-manager.js";

const settingsSchema = z.record(z.string(), z.unknown());

/** The settings as `version` of PNPM resolves them, or null when only another version answers. */
export async function resolvedSettings(
  projectDir: string,
  version: string,
  environment: NodeJS.ProcessEnv,
) {
  // Whoever started this may have named itself here, and PNPM would repeat that name.
  const asked = Object.fromEntries(
    Object.entries(environment).filter(
      ([name]) => !/^npm_config_user_agent$/i.test(name),
    ),
  );
  // A newer PNPM leaves installing to the project's pinned version but answers `config` itself.
  for (const as of [[], ["with", version]]) {
    try {
      const settings = settingsSchema.parse(
        JSON.parse(
          await runPnpm([...as, "config", "list", "--json"], projectDir, {
            environment: asked,
            quiet: true,
          }),
        ),
      );
      const answeredBy = settings["user-agent"] ?? settings.userAgent;
      if (String(answeredBy).startsWith(`pnpm/${version} `)) return settings;
    } catch {
      // What PNPM says may quote credentials, so neither it nor the failure is logged.
    }
  }
  return null;
}

/**
 * Everything outside the game that decides what an install without scripts
 * gives. Credentials decide only whether it may download, so they are left out.
 * Settings that cannot be read match nothing, not even themselves.
 */
export async function installSettingsHash(
  projectDir: string,
  version: string,
  environment: NodeJS.ProcessEnv = process.env,
) {
  const settings = await resolvedSettings(projectDir, version, environment);
  if (!settings)
    console.error(
      "Nothing kept is reused: PNPM's settings could not be read for the version that installs.",
    );
  return createHash("sha256")
    .update(
      JSON.stringify(
        settings
          ? [
              Object.entries(settings)
                .filter(([name]) => !/^(\/\/|_)/.test(name))
                .sort(([left], [right]) => (left < right ? -1 : 1)),
              environment.NODE_ENV,
              environment.NODE_OPTIONS,
            ]
          : randomUUID(),
      ),
    )
    .digest("hex");
}
