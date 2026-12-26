import { access, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { inspectProject } from "./context.js";
export type AirJamMcpServerDeclaration = {
  name: "airjam";
  transport: "stdio";
  command: "pnpm";
  args: ["exec", "airjam-mcp"];
};

export type AirJamProjectLocalMcpConfig = {
  mcpServers: {
    airjam: {
      command: string;
      args: string[];
    };
  };
};

export type AirJamMcpClientProfile = "portable" | "codex" | "claude-desktop";

export type AirJamMcpClientProfileRender = {
  profile: AirJamMcpClientProfile;
  format: "json" | "toml";
  scope: "project" | "client-global";
  configPath: string | null;
  content: string;
  installCommand: string | null;
};

export type AirJamMcpRegistrationInspection = {
  profile: AirJamMcpClientProfile;
  configPath: string | null;
  configPresent: boolean | null;
  registered: boolean | null;
};

export type InspectMcpProjectSetupResult = {
  projectDir: string;
  server: AirJamMcpServerDeclaration;
  package: {
    dependencyPresent: boolean;
    scriptPresent: boolean;
  };
  portableDeclaration: {
    configPath: string;
    present: boolean;
  };
  clients: {
    codex: AirJamMcpRegistrationInspection;
    claudeDesktop: AirJamMcpRegistrationInspection;
  };
  recommendedConfig: AirJamProjectLocalMcpConfig;
};

export const AIRJAM_PROJECT_MCP_FILE = ".mcp.json";
export const AIRJAM_CODEX_PROJECT_MCP_FILE = path.join(".codex", "config.toml");

export const createAirJamMcpServerDeclaration =
  (): AirJamMcpServerDeclaration => ({
    name: "airjam",
    transport: "stdio",
    command: "pnpm",
    args: ["exec", "airjam-mcp"],
  });

export const createProjectLocalMcpConfig = (): AirJamProjectLocalMcpConfig => {
  const server = createAirJamMcpServerDeclaration();
  return {
    mcpServers: {
      airjam: {
        command: server.command,
        args: [...server.args],
      },
    },
  };
};

const pathExists = async (targetPath: string): Promise<boolean> => {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
};

type JsonFields = Record<string, unknown>;
const isFields = (value: unknown): value is JsonFields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Reads a client's MCP file; `servers` is null when it is not one we can add to. */
const readMcpFile = async (configPath: string) => {
  const source = await readFile(configPath, "utf8");
  let fields: unknown;
  try {
    // The parser quotes the file in its errors, and these files hold keys.
    fields = JSON.parse(source.replace(/^\uFEFF/, "")) as unknown;
  } catch {
    return {
      source,
      fields: null,
      servers: null,
      problem: "is not valid JSON",
    };
  }
  if (!isFields(fields))
    return { source, fields: null, servers: null, problem: "is not an object" };
  const servers = fields.mcpServers ?? {};
  return isFields(servers)
    ? { source, fields, servers, problem: null }
    : {
        source,
        fields,
        servers: null,
        problem: "has an `mcpServers` that is not an object",
      };
};

const resolveClaudeDesktopConfigPath = (): string | null => {
  if (process.platform === "darwin") {
    return path.join(
      os.homedir(),
      "Library",
      "Application Support",
      "Claude",
      "claude_desktop_config.json",
    );
  }
  if (process.platform === "win32") {
    const appData = process.env.APPDATA;
    return appData
      ? path.join(appData, "Claude", "claude_desktop_config.json")
      : null;
  }
  return path.join(
    os.homedir(),
    ".config",
    "Claude",
    "claude_desktop_config.json",
  );
};

const inspectJsonRegistration = async (
  profile: AirJamMcpClientProfile,
  configPath: string | null,
): Promise<AirJamMcpRegistrationInspection> => {
  if (!configPath) {
    return { profile, configPath, configPresent: null, registered: null };
  }
  if (!(await pathExists(configPath))) {
    return { profile, configPath, configPresent: false, registered: false };
  }
  const { servers } = await readMcpFile(configPath);
  return {
    profile,
    configPath,
    configPresent: true,
    registered:
      isFields(servers?.airjam) && typeof servers.airjam.command === "string",
  };
};

const inspectCodexRegistration = async (
  projectDir: string,
): Promise<AirJamMcpRegistrationInspection> => {
  const configPath = path.join(projectDir, AIRJAM_CODEX_PROJECT_MCP_FILE);
  if (!(await pathExists(configPath))) {
    return {
      profile: "codex",
      configPath,
      configPresent: false,
      registered: false,
    };
  }
  const source = await readFile(configPath, "utf8");
  return {
    profile: "codex",
    configPath,
    configPresent: true,
    registered: /^\s*\[mcp_servers\.airjam\]\s*$/m.test(source),
  };
};

export const renderMcpClientProfile = ({
  profile,
  projectDir = process.cwd(),
}: {
  profile: AirJamMcpClientProfile;
  projectDir?: string;
}): AirJamMcpClientProfileRender => {
  const server = createAirJamMcpServerDeclaration();
  if (profile === "codex") {
    const escapedCwd = projectDir
      .replaceAll("\\", "\\\\")
      .replaceAll('"', '\\"');
    return {
      profile,
      format: "toml",
      scope: "project",
      configPath: path.join(projectDir, AIRJAM_CODEX_PROJECT_MCP_FILE),
      content: `[mcp_servers.airjam]\ncommand = "${server.command}"\nargs = ["exec", "airjam-mcp"]\ncwd = "${escapedCwd}"\n`,
      installCommand: `codex mcp add airjam -- ${server.command} ${server.args.join(" ")}`,
    };
  }

  const config = createProjectLocalMcpConfig();
  if (profile === "claude-desktop") {
    // Desktop launches globally, not from the game's project directory.
    config.mcpServers.airjam.args = [
      "--dir",
      path.resolve(projectDir),
      ...server.args,
    ];
  }

  return {
    profile,
    format: "json",
    scope: profile === "portable" ? "project" : "client-global",
    configPath:
      profile === "portable"
        ? path.join(projectDir, AIRJAM_PROJECT_MCP_FILE)
        : resolveClaudeDesktopConfigPath(),
    content: `${JSON.stringify(config, null, 2)}\n`,
    installCommand: null,
  };
};

export const inspectMcpProjectSetup = async ({
  cwd = process.cwd(),
}: {
  cwd?: string;
} = {}): Promise<InspectMcpProjectSetupResult> => {
  const project = await inspectProject({ cwd });
  const projectDir = project.context.rootDir;
  const configPath = path.join(projectDir, AIRJAM_PROJECT_MCP_FILE);

  return {
    projectDir,
    server: createAirJamMcpServerDeclaration(),
    package: {
      dependencyPresent: Boolean(project.airJamPackages["@air-jam/mcp-server"]),
      scriptPresent: Boolean(project.scripts.mcp),
    },
    portableDeclaration: {
      configPath,
      present:
        (await inspectJsonRegistration("portable", configPath)).registered ===
        true,
    },
    clients: {
      codex: await inspectCodexRegistration(projectDir),
      claudeDesktop: await inspectJsonRegistration(
        "claude-desktop",
        resolveClaudeDesktopConfigPath(),
      ),
    },
    recommendedConfig: createProjectLocalMcpConfig(),
  };
};

/** Adds our entry to the project's MCP file and leaves everything else in it as it was. */
export const writeProjectLocalMcpConfig = async ({
  cwd = process.cwd(),
  force = false,
}: {
  cwd?: string;
  force?: boolean;
} = {}): Promise<InspectMcpProjectSetupResult> => {
  const { portableDeclaration, projectDir } = await inspectMcpProjectSetup({
    cwd,
  });
  const { configPath } = portableDeclaration;
  if (!(await pathExists(configPath))) {
    const { content } = renderMcpClientProfile({
      profile: "portable",
      projectDir,
    });
    await writeFile(configPath, content, "utf8");
    return inspectMcpProjectSetup({ cwd });
  }

  const { source, fields, servers, problem } = await readMcpFile(configPath);
  if (problem !== null)
    throw new Error(
      `${configPath} ${problem}, so it was left as it is. Correct it and run this again.`,
    );
  const { airjam } = createProjectLocalMcpConfig().mcpServers;
  if (isDeepStrictEqual(servers.airjam, airjam))
    return inspectMcpProjectSetup({ cwd });
  if ("airjam" in servers && !force)
    throw new Error(
      `${configPath} already has an "airjam" server with other settings, so it was left as it is. Use --force to renew that one entry; everything else in the file stays.`,
    );

  const indent = /^\s*\{\r?\n([ \t]+)/.exec(source)?.[1] ?? "  ";
  const ending = /\s*$/.exec(source)![0];
  const next = { ...fields, mcpServers: { ...servers, airjam } };
  await writeFile(
    configPath,
    `${JSON.stringify(next, null, indent)}${ending}`,
    "utf8",
  );
  return inspectMcpProjectSetup({ cwd });
};
