import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import { createInterface } from "node:readline";
import test from "node:test";

const serverScript = `
  const server = require("node:net").createServer();
  server.listen(0, "127.0.0.1", () => console.log(JSON.stringify({
    port: server.address().port,
    pid: process.pid,
  })));
`;
const launcherScript = `
  require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(serverScript)}], {
    stdio: "inherit",
  });
`;
const runnerScript = `
  import { createProcessGroup } from ${JSON.stringify(new URL("./dev-utils.mjs", import.meta.url).href)};
  const group = createProcessGroup();
  group.registerSignalHandlers();
  const child = group.run("server", process.execPath, ["-e", ${JSON.stringify(launcherScript)}]);
  console.log(JSON.stringify({ launcherPid: child.pid }));
`;

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  test(
    `${signal} stops the runner's launcher and grandchild server`,
    { skip: process.platform === "win32", timeout: 10_000 },
    async (context) => {
      const runner = spawn(
        process.execPath,
        ["--input-type=module", "-e", runnerScript],
        {
          stdio: ["ignore", "pipe", "inherit"],
        },
      );
      const exited = once(runner, "exit");
      const lines = createInterface({ input: runner.stdout });
      let launcherPid;
      let server;
      context.after(() => {
        lines.close();
        runner.kill("SIGKILL");
        if (launcherPid) {
          try {
            process.kill(-launcherPid, "SIGKILL");
          } catch (error) {
            if (error.code !== "ESRCH") throw error;
          }
        }
        for (const pid of [server?.pid, launcherPid]) {
          if (!pid) continue;
          try {
            process.kill(pid, "SIGKILL");
          } catch (error) {
            if (error.code !== "ESRCH") throw error;
          }
        }
      });

      for await (const line of lines) {
        const data = JSON.parse(line.replace(/^\[server\] /, ""));
        if (data.launcherPid) launcherPid = data.launcherPid;
        if (data.port) {
          server = data;
          break;
        }
      }
      assert.ok(server, "grandchild server must be listening before shutdown");
      runner.kill(signal);
      assert.deepEqual(await exited, [0, null]);

      const replacement = net.createServer();
      context.after(() => replacement.close());
      replacement.listen(server.port, "127.0.0.1");
      await once(replacement, "listening");
    },
  );
}
