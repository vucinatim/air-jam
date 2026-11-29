import path from "node:path";
import which from "which";

export const resolvePnpmExecutable = (): string =>
  path.resolve(which.sync("pnpm"));
