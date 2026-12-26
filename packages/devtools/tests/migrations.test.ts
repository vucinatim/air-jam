import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  GAME_MIGRATIONS,
  migrateGame,
  migrationsBetween,
} from "../src/migrations.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function game(
  files: Record<string, string>,
  dependencies: Record<string, string> = { "@air-jam/sdk": "^0.9.3" },
) {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "airjam-migrate-"));
  roots.push(cwd);
  await mkdir(path.join(cwd, "node_modules"));
  await symlink(
    path.dirname(
      createRequire(import.meta.url).resolve("typescript/package.json"),
    ),
    path.join(cwd, "node_modules/typescript"),
    "dir",
  );
  await writeFile(
    path.join(cwd, "package.json"),
    `${JSON.stringify({ name: "game", dependencies }, null, 2)}\n`,
  );
  for (const [file, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
    await writeFile(path.join(cwd, file), text);
  }
  return {
    cwd,
    read: (file: string) => readFile(path.join(cwd, file), "utf8"),
  };
}

describe("airjam migrate from 0.9 to 1.0", () => {
  it("moves a 0.9 game's agent helpers, capture, players hook and tests, and a second run changes nothing", async () => {
    const { cwd, read } = await game({
      "src/game/agent.ts": `import {
  agentAction,
  defineAirJamAgentContract,
} from "@air-jam/sdk";
export const contract = defineAirJamAgentContract({ actions: { start: agentAction({}) } });
`,
      "src/host/index.tsx": `import {
  captureAgentCanvas,
  getReconnectingPlayerIds,
  useHostAgentCapture,
  useSimulationFrame,
} from "@air-jam/sdk";

export function HostView({ getContext, players }: Props) {
  const waiting = getReconnectingPlayerIds(players, controllers);
  useHostAgentCapture((options) =>
    captureAgentCanvas(getContext()?.canvas ?? null, options),
  );
  useSimulationFrame(({ sim }) => {
    draw(sim);
  });
  return waiting;
}
`,
      "src/airjam.config.ts": `import { defineAirJamGame } from "@air-jam/sdk/core";
import { defineAirJamGameMetadata } from "@air-jam/sdk/metadata";
export const airjam = defineAirJamGame({
  metadata: defineAirJamGameMetadata({ inputModalities: ["buttons"] }),
});
`,
      "src/controller.tsx": `import { Stick, SurfaceViewport } from "@air-jam/sdk/ui";
export const Controller = () => <SurfaceViewport orientation="landscape"><Stick control={input.move} /></SurfaceViewport>;
`,
      "tests/replay.test.ts": `import { replayAirJamInputLog, type AirJamInputLog } from "@air-jam/sdk/core";
import { airjam } from "../src/airjam.config";
import { contract } from "../src/game/agent";
const live = await replayAirJamInputLog(airjam.createHostRuntime, { version: 2, seed: 7, entries: [] });
const recorded = airjam.createHostRuntime(dependencies, { ...options, record: true });
let log: AirJamInputLog = live.runtime.inputLog();
expect(log).toMatchObject({ version: 2 });
expect(log.entries.filter(({ event }) => event === "airjam:settings")).toEqual([]);
const snapshot = await contract.projectSnapshot({ controllerId: "a", stores: {} });
`,
    });
    const report = await migrateGame({ cwd, from: "0.9.3", to: "1.0.0" });
    expect(report.decisions).toEqual([]);
    expect(await read("src/game/agent.ts")).toBe(`import {
  agentAction,
  defineAirJamAgentContract,
} from "@air-jam/sdk/core";
export const contract = defineAirJamAgentContract({ actions: { start: agentAction({}) } });
`);
    expect(await read("src/host/index.tsx")).toBe(`import {
  getReconnectingPlayerIds,
  useHostAgentCapture,
  useSimulationFrame,
  drawAgentCanvas,
} from "@air-jam/sdk";

export function HostView({ getContext, players }: Props) {
  const waiting = getReconnectingPlayerIds(players);
  const captureFrame = useHostAgentCapture((canvas, options) =>
    drawAgentCanvas(getContext()?.canvas ?? null, canvas, options),
  );
  useSimulationFrame(({ sim }) => {
    draw(sim);
    captureFrame();
  });
  return waiting;
}
`);
    expect(await read("tests/replay.test.ts"))
      .toBe(`import { replayAirJamInputLog, type AirJamInputLog } from "@air-jam/sdk/core";
import { airjam } from "../src/airjam.config";
import { contract } from "../src/game/agent";
const live = await replayAirJamInputLog(airjam.createHostRuntime, { version: 3, seed: 7, entries: [] });
const recorded = airjam.createHostRuntime(dependencies, { ...options });
let log: AirJamInputLog = live.runtime.inputLog();
expect(log).toMatchObject({ version: 3 });
expect(log.entries.filter(({ event }) => event === "settings")).toEqual([]);
const snapshot = await contract.projectSnapshot({ controllerId: "a", stores: {}, players: [] });
`);
    expect(await read("src/airjam.config.ts")).toContain(
      'inputModalities: ["buttons", "joystick"]',
    );
    expect(JSON.parse(await read("package.json")).dependencies).toEqual({
      "@air-jam/sdk": "^1.0.0",
    });
    const again = await migrateGame({ cwd, to: "1.0.0" });
    expect(again).toMatchObject({
      from: null,
      applied: [],
      decisions: [],
      dependencies: [],
    });
  });

  it("declares the game in core, binds it in app.tsx and turns hook stores into declared store objects", async () => {
    const { cwd, read } = await game({
      "src/airjam.config.ts": `import { createAirJamApp, env } from "@air-jam/sdk";
import { gameMetadata } from "./metadata";

export const airjam = createAirJamApp({
  runtime: env.vite(import.meta.env),
  metadata: gameMetadata,
  controllerPath: "/controller",
});
`,
      "src/metadata.ts": "export const gameMetadata = { slug: 'game' };\n",
      "src/store.ts": `import { createAirJamStore } from "@air-jam/sdk";
export const useGameStore = createAirJamStore<GameState>(() => ({ score: 0, actions: {} }));
`,
      "src/app.tsx": `import { airjam } from "./airjam.config";
import { useGameStore } from "./store";

export const App = () => {
  const score = useGameStore((state) => state.score);
  const actions = useGameStore.useActions();
  return <airjam.Host><Score value={score} onReset={actions.reset} /></airjam.Host>;
};
`,
    });
    const report = await migrateGame({ cwd, from: "0.9.3", to: "1.0.0" });
    expect(report.decisions).toEqual([]);
    expect(await read("src/airjam.config.ts"))
      .toBe(`import { defineAirJamGame } from "@air-jam/sdk/core";
import { gameMetadata } from "./metadata";
import { useGameStore } from "./store";

export const airjam = defineAirJamGame({
  metadata: gameMetadata,
  controllerPath: "/controller",
  stores: [useGameStore],
});
`);
    expect(await read("src/store.ts"))
      .toBe(`import { createAirJamStore } from "@air-jam/sdk/core";
export const useGameStore = createAirJamStore<GameState>(() => ({ score: 0, actions: {} }));
`);
    expect(await read("src/app.tsx"))
      .toBe(`import { airjam } from "./airjam.config";
import { useGameStore } from "./store";
import { createAirJamApp, env, useAirJamStore } from "@air-jam/sdk";

const app = createAirJamApp(airjam, { runtime: env.vite(import.meta.env) });

export const App = () => {
  const score = useAirJamStore(useGameStore, (state) => state.score);
  const actions = useGameStore.actions;
  return <app.Host><Score value={score} onReset={actions.reset} /></app.Host>;
};
`);
  });

  it("gives actions everyone with a place where they read the connected ids", async () => {
    const { cwd, read } = await game({
      "src/store.ts": `import { createAirJamStore } from "@air-jam/sdk/core";
export const store = createAirJamStore((set) => ({
  actions: {
    join: ({ actorId, connectedPlayerIds }, { team }) =>
      set((state) => join(state, { actorId, connectedPlayerIds, team })),
    start: (ctx) => set((state) => start(state, ctx.connectedPlayerIds)),
    sync: (_ctx, { connectedPlayerIds }) => set({ connectedPlayerIds }),
  },
}));
`,
    });
    const report = await migrateGame({ cwd, from: "0.9.3", to: "1.0.0" });
    expect(report.decisions).toEqual([]);
    expect(await read("src/store.ts"))
      .toBe(`import { createAirJamStore } from "@air-jam/sdk/core";
export const store = createAirJamStore((set) => ({
  actions: {
    join: ({ actorId, players }, { team }) =>
      set((state) => join(state, { actorId, connectedPlayerIds: players.map((player) => player.id), team })),
    start: (ctx) => set((state) => start(state, ctx.players.map((player) => player.id))),
    sync: (_ctx, { connectedPlayerIds }) => set({ connectedPlayerIds }),
  },
}));
`);
  });

  it("removes the game's mute button with the props that only fed it, and stops where its preference feeds the game's own sound", async () => {
    const host = `import { MusicPlaylist, useHostAudioMutePreference } from "@air-jam/sdk";
import { HostMuteButton } from "@air-jam/sdk/ui";

const Content = ({
  muted,
  toggle,
}: {
  muted: boolean;
  toggle: () => void;
}) => (
  <Dock
    accessory={
      <HostMuteButton muted={muted} onToggle={toggle} />
    }
  />
);

export const HostView = () => {
  const preference = useHostAudioMutePreference("game");

  return (
    <>
      <MusicPlaylist playing={!preference.muted} tracks={tracks} />
      <Content
        muted={preference.muted}
        toggle={preference.toggleMuted}
      />
    </>
  );
};
`;
    const moved = await game({ "src/host.tsx": host });
    expect(
      (await migrateGame({ cwd: moved.cwd, from: "0.9.3", to: "1.0.0" }))
        .decisions,
    ).toEqual([]);
    expect(await moved.read("src/host.tsx"))
      .toBe(`import { MusicPlaylist } from "@air-jam/sdk";

const Content = () => (
  <Dock />
);

export const HostView = () => {
  return (
    <>
      <MusicPlaylist playing={true} tracks={tracks} />
      <Content />
    </>
  );
};
`);
    const elsewhere = host.replace(
      "<MusicPlaylist playing={!preference.muted} tracks={tracks} />",
      "<Announcer silent={preference.muted} />",
    );
    const stopped = await game({ "src/host.tsx": elsewhere });
    const report = await migrateGame({
      cwd: stopped.cwd,
      from: "0.9.3",
      to: "1.0.0",
    });
    expect(report.decisions).toEqual([
      expect.objectContaining({
        migration: "sound-controls-in-settings",
        file: "src/host.tsx",
        line: 23,
        column: 26,
        guide:
          "/docs/getting-started/migrating-legacy-games#sound-controls-belong-to-air-jam-settings",
      }),
    ]);
    expect(await stopped.read("src/host.tsx")).toBe(elsewhere);
  });

  it("writes nothing while a decision is open and names each site in the files as they are", async () => {
    const files = {
      "src/host.tsx": `import { agentAction, useHostTick } from "@air-jam/sdk";
export const start = agentAction({});
export const Host = () => useHostTick({ onTick: step });
`,
      "src/controller.tsx": `import { Stick, SurfaceViewport } from "@air-jam/sdk/ui";
export const Controller = () => (
  <SurfaceViewport orientation={lobby ? "portrait" : "landscape"}>
    <Stick control={input.move} />
  </SurfaceViewport>
);
`,
      "src/metadata.ts": `import { defineAirJamGameMetadata } from "@air-jam/sdk/metadata";
export const metadata = defineAirJamGameMetadata({ inputModalities: ["buttons"] });
`,
      "tests/log.test.ts": `import { replayAirJamInputLog } from "@air-jam/sdk/core";
await replayAirJamInputLog(factory, { version: 2, entries: [{ tick: 1, event: "server:input", payload: {} }] });
`,
    };
    const { cwd, read } = await game(files);
    const report = await migrateGame({ cwd, from: "0.9.3", to: "1.0.0" });
    expect(report.written).toBe(false);
    expect(
      report.decisions.map(({ migration, file, line, column }) => ({
        migration,
        file,
        line,
        column,
      })),
    ).toEqual([
      {
        migration: "input-log-version-3",
        file: "tests/log.test.ts",
        line: 2,
        column: 37,
      },
      {
        migration: "stick-declares-joystick",
        file: "src/controller.tsx",
        line: 3,
        column: 20,
      },
      {
        migration: "sdk-exports-removed",
        file: "src/host.tsx",
        line: 3,
        column: 27,
      },
    ]);
    for (const [file, text] of Object.entries(files))
      expect(await read(file)).toBe(text);
    expect(JSON.parse(await read("package.json")).dependencies).toEqual({
      "@air-jam/sdk": "^0.9.3",
    });
  });

  it("rewrites only what is proven to be Air Jam's, even once 1.0 is installed", async () => {
    const lookalikes = `const profile = { version: 2, entries: [{ event: "airjam:settings" }] };
export const channel = "airjam:settings";
export const changes = profile.entries.filter((entry) => entry.event === "airjam:settings");
class Recorder {
  createHostRuntime(_: unknown, options: { record: boolean }) {}
  projectSnapshot(context: object) {}
}
const recorder = new Recorder();
recorder.createHostRuntime(null, { record: true });
recorder.projectSnapshot({ controllerId: "a", stores: {} });
`;
    // A store's container comes from Air Jam, but its actions are the game's own.
    const storeLookalikes = `import { createAirJamStore } from "@air-jam/sdk/core";
import { expect, it } from "vitest";
const gameEvents = createAirJamStore({
  initial: {},
  actions: { inputLog: () => ({ version: 2, entries: [{ event: "airjam:settings" }] }) },
});
it("keeps the game's own history", () => {
  const history = gameEvents.getState().actions.inputLog();
  expect(history).toMatchObject({ version: 2 });
  expect(history.entries.filter(({ event }) => event === "airjam:settings")).toHaveLength(1);
  gameEvents.getState().actions.createHostRuntime(null, { record: true });
  gameEvents.getState().actions.projectSnapshot({ controllerId: "a", stores: {} });
});
`;
    const { cwd, read } = await game(
      {
        "src/history.ts": `import { agentAction } from "@air-jam/sdk";
import { replayAirJamInputLog } from "@air-jam/sdk/core";
export const start = agentAction({});
export const replay = (factory: unknown) =>
  replayAirJamInputLog(factory, { version: 2, seed: 1, entries: [] });
${lookalikes}`,
        "tests/history.test.ts": storeLookalikes,
      },
      { "@air-jam/sdk": "^1.0.0" },
    );
    const report = await migrateGame({ cwd, to: "1.0.0" });
    expect(report.decisions).toEqual([]);
    expect(await read("tests/history.test.ts")).toBe(storeLookalikes);
    expect(await read("src/history.ts"))
      .toBe(`import { replayAirJamInputLog, agentAction } from "@air-jam/sdk/core";
export const start = agentAction({});
export const replay = (factory: unknown) =>
  replayAirJamInputLog(factory, { version: 3, seed: 1, entries: [] });
${lookalikes}`);
  });

  it("raises ranges npm would not match to the target and leaves pins, local specifiers and newer requirements to the creator", async () => {
    const { cwd, read } = await game(
      {},
      {
        "@air-jam/sdk": "^0.9.3",
        "@air-jam/runtime": "~0.9.3",
        "@air-jam/cli": "0.9.x",
        "@air-jam/mcp-server": ">=0.9.0 <1.0.0",
        "@air-jam/agent": ">=0.9.0 <2.0.0",
        "@air-jam/core": "~ 0.9.3",
        "@air-jam/ui": "^2.1.0",
        "@air-jam/server": "0.9.3",
        "@air-jam/devtools": "file:../devtools.tgz",
      },
    );
    const report = await migrateGame({
      cwd,
      dryRun: true,
      to: "1.0.0-beta.30",
    });
    expect(report.dependencies).toEqual([
      { name: "@air-jam/sdk", from: "^0.9.3", to: "^1.0.0-beta.30" },
      { name: "@air-jam/runtime", from: "~0.9.3", to: "~1.0.0-beta.30" },
      { name: "@air-jam/cli", from: "0.9.x", to: "^1.0.0-beta.30" },
      {
        name: "@air-jam/mcp-server",
        from: ">=0.9.0 <1.0.0",
        to: "^1.0.0-beta.30",
      },
      // npm never matches a prerelease against a range of releases.
      { name: "@air-jam/agent", from: ">=0.9.0 <2.0.0", to: "^1.0.0-beta.30" },
      { name: "@air-jam/core", from: "~ 0.9.3", to: "~1.0.0-beta.30" },
    ]);
    expect(report.notes.map(({ message }) => message)).toEqual([
      expect.stringContaining("@air-jam/server is pinned"),
      expect.stringContaining("@air-jam/devtools is not a version range"),
      expect.stringContaining("@air-jam/ui already requires"),
    ]);
    expect(
      JSON.parse(await read("package.json")).dependencies["@air-jam/sdk"],
    ).toBe("^0.9.3");
  });
});

describe("the game's agent guide", () => {
  it("replaces Pong's old guide with Air Jam's, keeps the sections the game added, and leaves an edited one with a note", async () => {
    const pong = await readFile(
      new URL("fixtures/pong-agent-guide.md", import.meta.url),
      "utf8",
    );
    const agentGuide = "# Air Jam Project Contract\n\nRead docs/airjam.\n";
    const look = "# Look and sound\n\n- Dry, cartoony pops.";
    const notes = "## Our notes\n\n```bash\n# a bot round\npnpm bot\n```";
    const { cwd, read } = await game({
      "AGENTS.md": `${pong.replace("# Agent Behavior", `${look}\n\n# Agent Behavior`)}\n${notes}\n`,
    });

    const report = await migrateGame({ cwd, agentGuide });
    expect(report.applied.map(({ id }) => id)).toEqual(["agent-guide"]);
    expect(await read("AGENTS.md")).toBe(
      `${agentGuide}\n${look}\n\n${notes}\n`,
    );
    expect((await migrateGame({ cwd, agentGuide })).applied).toEqual([]);

    const edited = await game({
      "AGENTS.md": pong.replace("pnpm add", "pnpm install"),
    });
    const editedReport = await migrateGame({ cwd: edited.cwd, agentGuide });
    expect(editedReport.applied).toEqual([]);
    expect(editedReport.notes.map(({ migration }) => migration)).toEqual([
      "agent-guide",
    ]);
    expect(await edited.read("AGENTS.md")).toBe(
      pong.replace("pnpm add", "pnpm install"),
    );
  });

  it("carries the game's text exactly as written and leaves a linked or non-file guide alone", async () => {
    const pong = (
      await readFile(
        new URL("fixtures/pong-agent-guide.md", import.meta.url),
        "utf8",
      )
    ).replace(/\n/g, "\r\n");
    const agentGuide = "# Air Jam Project Contract\n\nRead docs/airjam.\n";
    const look = "# Look and sound\r\n\r\n- Dry, cartoony pops.";
    const windows = await game({
      "AGENTS.md": `${pong
        .replace("\r\n# Identity", "\r\n    pnpm bot\r\n\r\n# Identity")
        .replace("# Agent Behavior", `${look}\r\n\r\n# Agent Behavior`)}`,
    });
    await migrateGame({ cwd: windows.cwd, agentGuide });
    expect(await windows.read("AGENTS.md")).toBe(
      `${agentGuide.trimEnd()}\r\n\r\n    pnpm bot\r\n\r\n${look}\r\n`,
    );

    const linked = await game({ "shared/guide.md": pong });
    await symlink("shared/guide.md", path.join(linked.cwd, "AGENTS.md"));
    expect(
      (await migrateGame({ cwd: linked.cwd, agentGuide })).applied,
    ).toEqual([]);
    expect(await linked.read("shared/guide.md")).toBe(pong);

    const folder = await game({ "AGENTS.md/notes.md": pong });
    expect(
      (await migrateGame({ cwd: folder.cwd, agentGuide })).applied,
    ).toEqual([]);
  });
});

describe("which migrations run", () => {
  it("runs a release's migrations for older versions and its prereleases, and all of them without a version", () => {
    const all = GAME_MIGRATIONS.length;
    expect(migrationsBetween("0.9.3", "1.0.0-beta.26")).toHaveLength(all);
    expect(migrationsBetween("1.0.0-beta.5", "1.0.0")).toHaveLength(all);
    expect(migrationsBetween(null, "1.0.0")).toHaveLength(all);
    expect(migrationsBetween("1.0.0", "1.0.3")).toHaveLength(0);
    expect(migrationsBetween(null, "0.9.3")).toHaveLength(0);
  });

  it("links every diagnostic to a section of the creator migration guide", async () => {
    const root = fileURLToPath(new URL("..", import.meta.url));
    const guide = await readFile(
      path.join(
        root,
        "../../content/docs/getting-started/migrating-legacy-games/page.mdx",
      ),
      "utf8",
    );
    const anchors = new Set(
      [...guide.matchAll(/^#{2,3} (.+)$/gm)].map(([, title]) =>
        title
          .toLowerCase()
          .replace(/[^a-z0-9 -]/g, "")
          .trim()
          .replace(/ +/g, "-"),
      ),
    );
    const sources = path.join(root, "src/migrations/to-1.0");
    const linked = new Set<string>();
    for (const file of await readdir(sources)) {
      const text = await readFile(path.join(sources, file), "utf8");
      for (const [, anchor] of text.matchAll(
        /(?:migrationGuide\(|anchor: )"([a-z0-9-]+)"/g,
      ))
        linked.add(anchor);
    }
    expect(linked.size).toBeGreaterThan(5);
    expect([...linked].filter((anchor) => !anchors.has(anchor))).toEqual([]);
  });
});
