import crossSpawn from "cross-spawn";
import path from "node:path";
import which from "which";

export const resolvePnpmExecutable = (): string =>
  path.resolve(which.sync("pnpm"));

export async function runPnpm(
  args: string[],
  cwd: string,
  options: { environment?: NodeJS.ProcessEnv; quiet?: boolean } = {},
) {
  const child = crossSpawn(resolvePnpmExecutable(), args, {
    cwd,
    stdio: ["ignore", "pipe", options.quiet ? "ignore" : "inherit"],
    env: { ...(options.environment ?? process.env), CI: "true" },
  });
  let output = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    output += chunk.toString();
    if (output.length > 1_000_000) output = output.slice(-1_000_000);
  });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  if (code !== 0)
    throw new Error(
      `build_command_failed: pnpm ${args.join(" ")} (${code})\n${output}`,
    );
  return output.trim();
}
