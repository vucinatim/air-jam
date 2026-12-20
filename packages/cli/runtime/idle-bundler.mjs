import { createRequire, registerHooks } from "node:module";
import { pathToFileURL } from "node:url";

const IDLE_MS = 3000;

export function releaseIdleBundler(vitePath) {
  const require = createRequire(vitePath);
  let bundlerPath;
  try {
    bundlerPath = require.resolve("esbuild");
  } catch (error) {
    if (error.code === "MODULE_NOT_FOUND") return;
    throw error;
  }
  if (require.cache[bundlerPath]) return;

  const bundler = require(bundlerPath);
  let active = 0;
  let idle;
  function begin() {
    clearTimeout(idle);
    active++;
  }
  function finish() {
    if (--active === 0)
      idle = setTimeout(() => void bundler.stop(), IDLE_MS).unref();
  }

  const tracked = { ...bundler };
  for (const name of [
    "build",
    "transform",
    "formatMessages",
    "analyzeMetafile",
    "initialize",
  ]) {
    tracked[name] = async (...arguments_) => {
      begin();
      try {
        return await bundler[name](...arguments_);
      } finally {
        finish();
      }
    };
  }
  for (const name of [
    "buildSync",
    "transformSync",
    "formatMessagesSync",
    "analyzeMetafileSync",
  ]) {
    tracked[name] = (...arguments_) => {
      begin();
      try {
        return bundler[name](...arguments_);
      } finally {
        finish();
      }
    };
  }
  tracked.context = async (...arguments_) => {
    begin();
    try {
      const context = await bundler.context(...arguments_);
      // Watches and rebuilds can run until the context is disposed.
      let disposal;
      return {
        ...context,
        dispose: () => (disposal ??= context.dispose().then(finish)),
      };
    } catch (error) {
      finish();
      throw error;
    }
  };
  tracked.default = tracked;
  Object.defineProperty(tracked, "__esModule", { value: bundler.__esModule });
  require.cache[bundlerPath].exports = tracked;

  // Node's ESM interop can retain the original CommonJS exports despite the cache replacement.
  const bundlerUrl = pathToFileURL(bundlerPath).href;
  const moduleSource = `import { createRequire } from "node:module";
const bundler = createRequire(${JSON.stringify(bundlerUrl)})(${JSON.stringify(bundlerPath)});
export const { ${Object.keys(tracked)
    .filter((name) => name !== "default")
    .join(", ")} } = bundler;
export default bundler;`;
  const trackedUrl = `data:text/javascript,${encodeURIComponent(moduleSource)}`;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context);
      if (
        resolved.url === bundlerUrl &&
        !context.conditions.includes("require")
      ) {
        return { url: trackedUrl, format: "module", shortCircuit: true };
      }
      return resolved;
    },
  });
}
