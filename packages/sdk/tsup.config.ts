import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { defineConfig } from "tsup";

const packageJson = JSON.parse(
  readFileSync(resolve(process.cwd(), "package.json"), "utf8"),
) as { version: string };

/** The engine's sources are not shipped with the SDK, so its maps carry their text. */
const embedUnshippedSources = () => {
  const shipped = resolve(process.cwd(), "src") + sep;
  for (const file of readdirSync("dist", { recursive: true }) as string[]) {
    if (!file.endsWith(".map")) continue;
    const mapPath = resolve("dist", file);
    const map = JSON.parse(readFileSync(mapPath, "utf8")) as {
      sources: string[];
      sourcesContent?: (string | null)[];
    };
    const texts = map.sources.map((source) => {
      const sourcePath = resolve(dirname(mapPath), source);
      return sourcePath.startsWith(shipped)
        ? null
        : readFileSync(sourcePath, "utf8");
    });
    if (texts.some((text) => text !== null))
      writeFileSync(mapPath, JSON.stringify({ ...map, sourcesContent: texts }));
  }
};

export default defineConfig((options) => ({
  entry: [
    "src/index.ts",
    "src/arcade/bridge/controller.ts",
    "src/arcade/bridge/host.ts",
    "src/arcade/bridge/iframe.ts",
    "src/arcade/host.ts",
    "src/arcade/runtime.ts",
    "src/arcade/surface.ts",
    "src/arcade/url.ts",
    "src/ui.ts",
    "src/protocol.ts",
    "src/room-protocol.ts",
    "src/room-session.ts",
    "src/metadata.ts",
    "src/prefabs.ts",
    "src/runtime/prefab-inspection-bridge.ts",
    "src/release.ts",
    "src/platform-machine.ts",
    "src/preview.ts",
    "src/agent-tooling.ts",
    "src/runtime-topology.ts",
    "src/runtime-inspection.ts",
    "src/runtime-control.ts",
    "src/controller-bridge.ts",
    "src/core.ts",
  ],
  format: ["cjs", "esm"],
  // The engine is not published yet, so the packages carry their part of it.
  noExternal: [/^@air-jam\/engine/],
  dts: {
    compilerOptions: {
      // Both sources are one program while the types are bundled.
      rootDir: "..",
      paths: { "@air-jam/engine/*": ["../engine/src/*"] },
    },
  },
  clean: !options.watch,
  sourcemap: true,
  esbuildOptions(options) {
    // Maps resolve to the shipped src tree; do not embed it again per bundle.
    options.sourcesContent = false;
  },
  external: ["react", "react-dom"],
  // Workspace consumers must not import a partially written bundle generation.
  // tsup calls this only after both JavaScript formats finish successfully.
  onSuccess: async () => {
    embedUnshippedSources();
    console.log("AIR_JAM_SDK_BUILD_READY");
  },
  define: {
    __AIR_JAM_SDK_VERSION__: JSON.stringify(packageJson.version),
  },
  // Don't bundle CSS - let consumers handle it via the exported styles.css
  loader: {
    ".css": "copy",
  },
}));
