import { writeStoredPlatformMachineSession } from "@air-jam/devtools/platform-auth";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { execFileSync } from "node:child_process";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { afterEach, vi } from "vitest";
import {
  renderMcpClientProfile,
  writeProjectLocalMcpConfig,
} from "../dist/config.js";
import {
  createAirJamMcpServer,
  inspectMcpProjectSetup,
} from "../dist/index.js";

import {
  RELEASE_PLATFORM_URL,
  stubReleasePlatform,
} from "../../devtools/tests/release-platform-fixture.js";
import { buildToolDefinitions } from "../dist/tools.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packageVersion = JSON.parse(
  await readFile(path.resolve(__dirname, "../package.json"), "utf8"),
).version;
const tempRoots: string[] = [];

const createTempRoot = async (): Promise<string> => {
  const root = await mkdtemp(path.join(os.tmpdir(), "airjam-mcp-server-"));
  tempRoots.push(root);
  return root;
};

const createStandaloneGameRoot = async (): Promise<string> => {
  const root = await createTempRoot();
  await mkdir(path.join(root, "src"), { recursive: true });
  await writeFile(
    path.join(root, "package.json"),
    JSON.stringify(
      {
        name: "standalone-airjam-fixture",
        private: true,
        dependencies: {
          "@air-jam/sdk": "^1.0.0",
        },
      },
      null,
      2,
    ),
    "utf8",
  );
  await writeFile(
    path.join(root, "src", "airjam.config.ts"),
    `import {defineAirJamGame} from ${JSON.stringify(new URL("../../sdk/dist/core.js", import.meta.url).href)};
     export const airjam = defineAirJamGame({metadata:{version:1,slug:"standalone-airjam-fixture",name:"Fixture",tagline:"Fixture",category:"arcade",minPlayers:1,maxPlayers:4,inputModalities:["buttons"],supportedSdkRange:"^1.0.0",maintainer:{name:"Air Jam"}}});`,
    "utf8",
  );
  return root;
};

const createStandaloneAgentGameRoot = async (): Promise<string> => {
  const root = await createStandaloneGameRoot();
  await mkdir(path.join(root, "src", "game", "contracts"), {
    recursive: true,
  });
  await writeFile(
    path.join(root, "src", "game", "contracts", "agent.ts"),
    `export const agentContract = {
  stores: { default: {} },
  snapshotDescription: "Extensionless TypeScript fixture",
  projectSnapshot: ({ stores }) => stores.default ?? {},
  actions: {},
};
`,
    "utf8",
  );
  await writeFile(
    path.join(root, "src", "airjam.config.ts"),
    `import { agentContract } from "./game/contracts/agent";
import {defineAirJamGame} from ${JSON.stringify(new URL("../../sdk/dist/core.js", import.meta.url).href)};
export const airjam = defineAirJamGame({
  metadata: {version:1,slug:"standalone-agent-fixture",name:"Fixture",tagline:"Fixture",category:"arcade",minPlayers:1,maxPlayers:4,inputModalities:["buttons"],supportedSdkRange:"^1.0.0",maintainer:{name:"Air Jam"}},
  controllerPath: "/controller",
  agent: agentContract,
});
`,
    "utf8",
  );
  return root;
};

const storePlatformLogin = (platformBaseUrl: string) =>
  writeStoredPlatformMachineSession({
    version: 2,
    platformBaseUrl,
    clientName: null,
    storedAt: new Date().toISOString(),
    user: {
      id: "creator",
      name: "Creator",
      email: "creator@example.com",
      role: "creator",
    },
    session: {
      id: "session",
      token: "secret-access",
      refreshToken: "secret-refresh",
      expiresAt: "2099-01-01T00:00:00Z",
      refreshExpiresAt: "2099-02-01T00:00:00Z",
      createdAt: new Date().toISOString(),
      userAgent: "airjam-cli",
    },
  });

const connectClient = async (cwd: string): Promise<Client> => {
  const server = await createAirJamMcpServer({ cwd });
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return client;
};

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await Promise.all(
    tempRoots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
});

it("reports the installed MCP package version", () => {
  const output = execFileSync(
    process.execPath,
    [path.resolve(__dirname, "../dist/cli.js"), "--version"],
    { cwd: path.resolve(__dirname, ".."), encoding: "utf8" },
  );
  expect(output.trim()).toBe(packageVersion);
});

it("uses the installed devtools helpers without shipping duplicate copies", async () => {
  const devtoolsDistribution = path.dirname(
    fileURLToPath(
      execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "--eval",
          'console.log(import.meta.resolve("@air-jam/devtools/mcp-config"))',
        ],
        { cwd: path.resolve(__dirname, ".."), encoding: "utf8" },
      ).trim(),
    ),
  );
  for (const name of [
    "describe-game",
    "hold-runtime-host",
    "list-visual-scenarios",
    "managed-dev-supervisor",
    "run-visual-capture",
  ]) {
    await expect(
      access(path.join(devtoolsDistribution, "tooling", `${name}.js`)),
    ).resolves.toBeUndefined();
    await expect(
      access(path.resolve(__dirname, `../dist/tooling/${name}.js`)),
    ).rejects.toMatchObject({ code: "ENOENT" });
  }
});

describe("createAirJamMcpServer", () => {
  it("leaves the game room to an embedding application while keeping inspection", async () => {
    const root = await createStandaloneGameRoot();
    const server = await createAirJamMcpServer({
      cwd: root,
      embeddedRoom: true,
    });
    const client = new Client({ name: "test-client", version: "1" });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);
    try {
      const tools = (await client.listTools()).tools.map((tool) => tool.name);
      for (const omitted of [
        "airjam.start_dev",
        "airjam.start_game_run",
        "airjam.steer_game_run",
        "airjam.open_game_session",
        "airjam.capture_game_session_visuals",
        "airjam.read_game_settings",
        "airjam.update_game_settings",
      ])
        expect(tools).not.toContain(omitted);
      expect(tools).toEqual(
        expect.arrayContaining([
          "airjam.inspect_game",
          "airjam.read_logs",
          "airjam.list_game_test_profiles",
          "airjam.read_game_run",
          "airjam.wait_game_run",
          "airjam.list_game_runs",
        ]),
      );
    } finally {
      await client.close();
      await server.close();
    }
  });
  it("registers the core Air Jam tools", async () => {
    const server = await createAirJamMcpServer({
      cwd: path.resolve(__dirname, "../../.."),
    });
    const client = new Client({
      name: "test-client",
      version: "1.0.0",
    });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();

    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    expect(client.getServerVersion()).toEqual({
      name: "air-jam",
      version: packageVersion,
    });

    const listed = await client.listTools();
    expect(listed.tools.map((tool) => tool.name)).toEqual([
      "airjam.inspect_project",
      "airjam.auth_status",
      "airjam.list_games",
      "airjam.inspect_game",
      "airjam.read_logs",
      "airjam.run_quality_gate",
      "airjam.evaluate",
      "airjam.release_list",
      "airjam.release_inspect",
      "airjam.release_upload",
      "airjam.release_finalize",
      "airjam.release_export",
      "airjam.release_publish",
      "airjam.release_archive",
      "airjam.start_dev",
      "airjam.stop_dev",
      "airjam.status",
      "airjam.reset_local",
      "airjam.topology",
      "airjam.list_game_test_profiles",
      "airjam.start_game_run",
      "airjam.read_game_run",
      "airjam.wait_game_run",
      "airjam.stop_game_run",
      "airjam.steer_game_run",
      "airjam.list_game_runs",
      "airjam.open_game_session",
      "airjam.control_game_session_participant",
      "airjam.send_game_session_input",
      "airjam.read_game_session",
      "airjam.observe_game_session",
      "airjam.invoke_game_session_action",
      "airjam.read_game_settings",
      "airjam.update_game_settings",
      "airjam.capture_game_session_visuals",
      "airjam.close_game_session",
    ]);

    expect(listed.tools.map((tool) => tool.name)).toContain(
      "airjam.inspect_project",
    );
    expect(listed.tools.map((tool) => tool.name)).toContain(
      "airjam.auth_status",
    );
    expect(listed.tools.map((tool) => tool.name)).toContain("airjam.read_logs");
    expect(listed.tools.map((tool) => tool.name)).toContain(
      "airjam.release_list",
    );
    expect(listed.tools.map((tool) => tool.name)).toContain(
      "airjam.release_inspect",
    );
    expect(listed.tools.map((tool) => tool.name)).toContain(
      "airjam.release_upload",
    );
    expect(listed.tools.map((tool) => tool.name)).toContain(
      "airjam.release_finalize",
    );
    expect(listed.tools.map((tool) => tool.name)).toContain(
      "airjam.capture_game_session_visuals",
    );
    expect(listed.tools.map((tool) => tool.name)).toContain(
      "airjam.release_export",
    );
    expect(listed.tools.map((tool) => tool.name)).toContain(
      "airjam.release_publish",
    );
    expect(listed.tools.map((tool) => tool.name)).toContain(
      "airjam.release_archive",
    );
    expect(listed.tools.map((tool) => tool.name)).not.toContain(
      "airjam.release_doctor",
    );
    expect(listed.tools.map((tool) => tool.name)).not.toContain(
      "airjam.release_validate",
    );
    expect(listed.tools.map((tool) => tool.name)).not.toContain(
      "airjam.release_bundle",
    );
    expect(listed.tools.map((tool) => tool.name)).not.toContain(
      "airjam.release_submit",
    );
    expect(listed.tools.map((tool) => tool.name)).toContain("airjam.start_dev");
    expect(listed.tools.map((tool) => tool.name)).toContain("airjam.evaluate");
    expect(listed.tools.map((tool) => tool.name)).toContain(
      "airjam.reset_local",
    );
    expect(listed.tools.map((tool) => tool.name)).toContain(
      "airjam.inspect_game",
    );
    expect(listed.tools.map((tool) => tool.name)).toContain(
      "airjam.open_game_session",
    );
    expect(listed.tools.map((tool) => tool.name)).toContain(
      "airjam.control_game_session_participant",
    );
    expect(listed.tools.map((tool) => tool.name)).toContain(
      "airjam.send_game_session_input",
    );
    expect(listed.tools.map((tool) => tool.name)).toContain(
      "airjam.read_game_session",
    );
    expect(listed.tools.map((tool) => tool.name)).toContain(
      "airjam.observe_game_session",
    );
    expect(listed.tools.map((tool) => tool.name)).toContain(
      "airjam.invoke_game_session_action",
    );
    expect(listed.tools.map((tool) => tool.name)).toContain(
      "airjam.capture_game_session_visuals",
    );
    expect(listed.tools.map((tool) => tool.name)).toContain(
      "airjam.close_game_session",
    );
    expect(listed.tools.map((tool) => tool.name)).not.toContain(
      "airjam.read_harness_snapshot",
    );
    expect(listed.tools.map((tool) => tool.name)).not.toContain(
      "airjam.list_harness_sessions",
    );
    expect(listed.tools.map((tool) => tool.name)).not.toContain(
      "airjam.connect_controller",
    );
    expect(listed.tools.map((tool) => tool.name)).not.toContain(
      "airjam.read_runtime_snapshot",
    );
    expect(listed.tools.map((tool) => tool.name)).not.toContain(
      "airjam.read_game_snapshot",
    );
    expect(listed.tools.map((tool) => tool.name)).not.toContain(
      "airjam.invoke_game_action",
    );
    expect(listed.tools.map((tool) => tool.name)).not.toContain(
      "airjam.list_visual_scenarios",
    );
    expect(listed.tools.map((tool) => tool.name)).not.toContain(
      "airjam.capture_visuals",
    );
    expect(listed.tools.map((tool) => tool.name)).not.toContain(
      "airjam.list_visual_capture_summaries",
    );
    expect(listed.tools.map((tool) => tool.name)).not.toContain(
      "airjam.read_visual_capture_summary",
    );
  });

  it("registers standalone release tools for standalone game projects", async () => {
    const root = await createStandaloneGameRoot();
    const server = await createAirJamMcpServer({ cwd: root });
    const client = new Client({
      name: "test-client",
      version: "1.0.0",
    });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();

    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    const listed = await client.listTools();

    expect(listed.tools.map((tool) => tool.name)).toContain(
      "airjam.release_doctor",
    );
    expect(listed.tools.map((tool) => tool.name)).toContain(
      "airjam.release_validate",
    );
    expect(listed.tools.map((tool) => tool.name)).toContain(
      "airjam.release_bundle",
    );
    expect(listed.tools.map((tool) => tool.name)).toContain(
      "airjam.release_submit",
    );
    expect(listed.tools.map((tool) => tool.name)).toContain(
      "airjam.release_upload",
    );
    expect(listed.tools.map((tool) => tool.name)).toContain(
      "airjam.release_finalize",
    );
  });

  it("gives an ordinary client the result of a release bundle", async () => {
    const root = await createStandaloneGameRoot();
    const packagePath = path.join(root, "package.json");
    await writeFile(
      packagePath,
      JSON.stringify({
        ...JSON.parse(await readFile(packagePath, "utf8")),
        scripts: { build: "unused" },
      }),
    );
    await mkdir(path.join(root, "dist"));
    await writeFile(path.join(root, "dist", "index.html"), "<html></html>");
    const client = await connectClient(root);

    const result = await client.callTool({
      name: "airjam.release_bundle",
      arguments: { cwd: root, skipBuild: true },
    });

    expect(result.isError).not.toBe(true);
    expect(JSON.stringify(result.content)).toContain("hosted-release.zip");
  });

  it("publishes nothing after a client cancels and still answers its next call", async () => {
    const root = await createStandaloneGameRoot();
    const bundle = path.join(root, "release.zip");
    await writeFile(bundle, "release upload fixture");
    vi.stubEnv("AIRJAM_STATE_DIR", path.join(root, "state"));
    await storePlatformLogin(RELEASE_PLATFORM_URL);
    const client = await connectClient(root);
    const cancel = new AbortController();
    let submitSignal: AbortSignal | null | undefined;
    const { requests } = stubReleasePlatform({
      onInspect: async ({ signal }) => {
        submitSignal ??= signal;
        cancel.abort();
        await setImmediate();
      },
    });

    await expect(
      client.callTool(
        {
          name: "airjam.release_submit",
          arguments: { cwd: root, game: "pong", bundle, publish: true },
        },
        undefined,
        { signal: cancel.signal },
      ),
    ).rejects.toThrow(/abort/u);
    const inspected = await client.callTool({
      name: "airjam.release_inspect",
      arguments: { releaseId: "rel_1" },
    });

    expect(inspected.isError).not.toBe(true);
    expect(submitSignal?.aborted).toBe(true);
    expect(requests).not.toContain("POST /api/cli/releases/rel_1/publish");
  });

  it("runs inspect_project through MCP", async () => {
    const server = await createAirJamMcpServer();
    const client = new Client({
      name: "test-client",
      version: "1.0.0",
    });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();

    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    const result = await client.callTool({
      name: "airjam.inspect_project",
      arguments: {
        cwd: path.resolve(__dirname, "../../.."),
      },
    });

    expect(result.isError).not.toBe(true);
    const typedResult = result as {
      content: Array<{
        type: string;
        text?: string;
      }>;
    };
    const textBlock = typedResult.content.find(
      (block) => block.type === "text",
    );
    const parsed = JSON.parse(textBlock?.text ?? "{}");
    expect(parsed).toMatchObject({
      context: {
        mode: "monorepo",
      },
    });
  });

  it("inspects a scaffold-style extensionless TypeScript agent contract through the built MCP helper", async () => {
    const root = await createStandaloneAgentGameRoot();
    const server = await createAirJamMcpServer({ cwd: root });
    const client = new Client({
      name: "test-client",
      version: "1.0.0",
    });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();

    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    const result = await client.callTool({
      name: "airjam.inspect_game",
      arguments: { cwd: root },
    });

    expect(result.isError).not.toBe(true);
    const textBlock = (
      result.content as Array<{ type: string; text?: string }>
    ).find((block) => block.type === "text");
    expect(JSON.parse(textBlock?.text ?? "{}")).toMatchObject({
      declaration: {
        agent: {
          snapshotDescription: "Extensionless TypeScript fixture",
          actions: [],
        },
      },
    });
  });

  it("exposes arcade-capable dev modes for monorepo game projects", async () => {
    const standaloneProjectRoot = path.resolve(
      __dirname,
      "../../../games/pong",
    );
    const server = await createAirJamMcpServer({
      cwd: standaloneProjectRoot,
    });
    const client = new Client({
      name: "test-client",
      version: "1.0.0",
    });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();

    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    const listed = await client.listTools();
    const startDevTool = listed.tools.find(
      (tool) => tool.name === "airjam.start_dev",
    );

    expect(startDevTool).toBeDefined();
    expect(JSON.stringify(startDevTool?.inputSchema ?? {})).toContain(
      "arcade-dev",
    );
  });

  it("only registers inspect_project outside recognized Air Jam projects", async () => {
    const root = await createTempRoot();
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({ name: "not-air-jam", private: true }, null, 2),
      "utf8",
    );

    const server = await createAirJamMcpServer({ cwd: root });
    const client = new Client({
      name: "test-client",
      version: "1.0.0",
    });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();

    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    const listed = await client.listTools();
    expect(listed.tools.map((tool) => tool.name)).toEqual([
      "airjam.inspect_project",
    ]);
  });
});

describe("inspectMcpProjectSetup", () => {
  it("reports the expected default config shape", async () => {
    const inspection = await inspectMcpProjectSetup({ cwd: process.cwd() });

    expect(inspection.recommendedConfig).toEqual({
      mcpServers: {
        airjam: {
          command: "pnpm",
          args: ["exec", "airjam-mcp"],
        },
      },
    });
  });

  it("renders one server declaration for portable, Codex, and Claude Desktop clients", async () => {
    const root = await createStandaloneGameRoot();
    const portable = renderMcpClientProfile({
      profile: "portable",
      projectDir: root,
    });
    const codex = renderMcpClientProfile({
      profile: "codex",
      projectDir: root,
    });
    const claudeDesktop = renderMcpClientProfile({
      profile: "claude-desktop",
      projectDir: root,
    });

    expect(JSON.parse(portable.content)).toEqual({
      mcpServers: {
        airjam: {
          command: "pnpm",
          args: ["exec", "airjam-mcp"],
        },
      },
    });
    expect(codex).toMatchObject({
      profile: "codex",
      format: "toml",
      scope: "project",
      configPath: path.join(root, ".codex", "config.toml"),
    });
    expect(codex.content).toContain("[mcp_servers.airjam]");
    expect(codex.content).toContain('command = "pnpm"');
    expect(codex.content).toContain('args = ["exec", "airjam-mcp"]');
    expect(codex.content).toContain(`cwd = "${root}"`);
    expect(claudeDesktop).toMatchObject({
      profile: "claude-desktop",
      format: "json",
      scope: "client-global",
      installCommand: null,
    });
    expect(JSON.parse(claudeDesktop.content)).toEqual({
      mcpServers: {
        airjam: {
          command: "pnpm",
          args: ["--dir", path.resolve(root), "exec", "airjam-mcp"],
        },
      },
    });
  });

  it.each([
    "a project with spaces",
    "./relative projects/../game project",
    path.join(os.tmpdir(), "absolute game project"),
  ])(
    "pins the Desktop launch directory as one absolute argument: %s",
    (projectDir) => {
      const profile = renderMcpClientProfile({
        profile: "claude-desktop",
        projectDir,
      });
      const declaration = JSON.parse(profile.content).mcpServers.airjam;
      expect(declaration.command).toBe("pnpm");
      expect(declaration.args).toEqual([
        "--dir",
        path.resolve(projectDir),
        "exec",
        "airjam-mcp",
      ]);
      expect(path.isAbsolute(declaration.args[1])).toBe(true);
      expect(profile.installCommand).toBeNull();
    },
  );

  it("keeps the portable declaration separate from client registration state", async () => {
    const root = await createStandaloneGameRoot();
    await writeProjectLocalMcpConfig({ cwd: root });

    const inspection = await inspectMcpProjectSetup({ cwd: root });
    const canonicalRoot = await realpath(root);
    expect(inspection.portableDeclaration).toEqual({
      configPath: path.join(canonicalRoot, ".mcp.json"),
      present: true,
    });
    expect(inspection.clients.codex).toMatchObject({
      profile: "codex",
      configPath: path.join(canonicalRoot, ".codex", "config.toml"),
      configPresent: false,
      registered: false,
    });
  });

  it("adds only our entry to an MCP file that is already there", async () => {
    const root = await createStandaloneGameRoot();
    const file = path.join(root, ".mcp.json");
    const present = async () =>
      (await inspectMcpProjectSetup({ cwd: root })).portableDeclaration.present;
    const read = async () => JSON.parse(await readFile(file, "utf8"));
    const others = {
      $schema: "https://example.test/mcp.json",
      mcpServers: { notes: { command: "notes", env: { KEY: "kept" } } },
      inputs: [{ id: "kept" }],
    };
    const withOurs = (airjam: unknown) => ({
      ...others,
      mcpServers: { ...others.mcpServers, airjam },
    });
    const ours = { command: "pnpm", args: ["exec", "airjam-mcp"] };

    await writeFile(file, JSON.stringify(others));
    expect(await present()).toBe(false);
    await writeProjectLocalMcpConfig({ cwd: root });
    expect(await read()).toEqual(withOurs(ours));
    expect(await present()).toBe(true);

    const custom = withOurs({ command: "custom" });
    await writeFile(file, JSON.stringify(custom));
    await expect(writeProjectLocalMcpConfig({ cwd: root })).rejects.toThrow(
      "--force",
    );
    expect(await read()).toEqual(custom);
    await writeProjectLocalMcpConfig({ cwd: root, force: true });
    expect(await read()).toEqual(withOurs(ours));

    await writeFile(file, '{ "secret": oops');
    await expect(
      writeProjectLocalMcpConfig({ cwd: root, force: true }),
    ).rejects.toThrow(/is not valid JSON, so it was left as it is/);
    expect(await readFile(file, "utf8")).toBe('{ "secret": oops');
  });
});

it("selects and lists saved platform logins through the MCP auth contract", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "airjam-mcp-auth-"));
  vi.stubEnv("AIRJAM_STATE_DIR", root);
  vi.stubEnv("AIRJAM_PLATFORM_URL", "http://127.0.0.1:3100");
  try {
    for (const platformBaseUrl of [
      "https://beta.airjam.io",
      "http://127.0.0.1:3100",
    ]) {
      await storePlatformLogin(platformBaseUrl);
    }
    const tool = buildToolDefinitions({ projectMode: "monorepo" })[
      "airjam.auth_status"
    ];
    const selected = await tool.run(
      tool.inputSchema.parse({ environment: "beta" }) as never,
    );
    const selectedContent = selected.content[0];
    if (selectedContent.type !== "text") throw new Error("Expected JSON text");
    expect(JSON.parse(selectedContent.text)).toMatchObject({
      authenticated: true,
      platformBaseUrl: "https://beta.airjam.io",
    });
    const all = await tool.run(tool.inputSchema.parse({ all: true }) as never);
    const allContent = all.content[0];
    if (allContent.type !== "text") throw new Error("Expected JSON text");
    expect(
      JSON.parse(allContent.text).map(
        (status: { platformBaseUrl: string }) => status.platformBaseUrl,
      ),
    ).toEqual(["http://127.0.0.1:3100", "https://beta.airjam.io"]);
    expect(JSON.stringify(all)).not.toMatch(/secret-access|secret-refresh/);
    await expect(
      tool.run({
        environment: "beta",
        platformUrl: "http://127.0.0.1:3100",
      } as never),
    ).rejects.toThrow(/either/);
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
