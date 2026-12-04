import crossSpawn from "cross-spawn";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";

export const isPortOpen = (port) =>
  new Promise((resolve) => {
    const socket = net.createConnection({ port, host: "127.0.0.1" });
    const done = (value) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(value);
    };

    socket.setTimeout(400);
    socket.on("connect", () => done(true));
    socket.on("timeout", () => done(false));
    socket.on("error", () => done(false));
  });

export const waitForPort = (port, timeoutMs) =>
  new Promise((resolve, reject) => {
    const start = Date.now();

    const tryConnect = () => {
      const socket = net.createConnection({ port, host: "127.0.0.1" });

      socket.on("connect", () => {
        socket.end();
        resolve(true);
      });

      socket.on("error", () => {
        socket.destroy();
        if (Date.now() - start > timeoutMs) {
          reject(new Error(`Timed out waiting for localhost:${port}`));
          return;
        }

        setTimeout(tryConnect, 300);
      });
    };

    tryConnect();
  });

export const loadEnvFile = (filePath, env = process.env) => {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const content = fs.readFileSync(filePath, "utf8");
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }

    const eq = line.indexOf("=");
    if (eq <= 0) {
      continue;
    }

    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (!env[key]) {
      env[key] = value;
    }
  }
};

const isPrivateIpv4 = (ip) =>
  ip.startsWith("10.") ||
  ip.startsWith("192.168.") ||
  /^172\.(1[6-9]|2[0-9]|3[01])\./.test(ip);

const isVirtualInterface = (name) =>
  /^(lo|docker|br-|veth|vbox|vmnet|utun|gif|stf|awdl|llw)/i.test(name);

const scoreIp = (ip) => {
  if (ip.startsWith("192.168.")) {
    const parts = ip.split(".");
    const third = Number(parts[2] ?? "0");
    return third < 64 ? 300 - third : 200 - third;
  }

  if (ip.startsWith("10.")) {
    return 150;
  }

  if (/^172\.(1[6-9]|2[0-9]|3[01])\./.test(ip)) {
    return 100;
  }

  return 0;
};

export const detectLocalIpv4 = () => {
  const networks = os.networkInterfaces();
  const candidates = [];

  for (const [name, entries] of Object.entries(networks)) {
    if (!entries || isVirtualInterface(name)) {
      continue;
    }

    for (const entry of entries) {
      if (!entry || entry.internal || entry.family !== "IPv4") {
        continue;
      }

      const ip = entry.address;
      if (!isPrivateIpv4(ip) || ip.startsWith("169.254.")) {
        continue;
      }

      candidates.push({ ip, score: scoreIp(ip) });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.ip ?? null;
};

export const getFlagValue = (argv, flag) => {
  const inlineArg = argv.find((arg) => arg.startsWith(`${flag}=`));
  if (inlineArg) {
    return inlineArg.slice(flag.length + 1);
  }

  const index = argv.indexOf(flag);
  return index === -1 ? null : (argv[index + 1] ?? null);
};

export const hasFlag = (argv, flag) => argv.includes(flag);

export const upsertEnv = (filePath, key, value) => {
  let content = "";
  if (fs.existsSync(filePath)) {
    content = fs.readFileSync(filePath, "utf8");
  }

  const nextLine = `${key}=${value}`;
  const pattern = new RegExp(`^${key}=.*$`, "m");

  if (pattern.test(content)) {
    content = content.replace(pattern, nextLine);
  } else {
    content += `${content.endsWith("\n") || content.length === 0 ? "" : "\n"}${nextLine}\n`;
  }

  fs.writeFileSync(filePath, content, "utf8");
};

export const commandExists = (command, args = ["--version"]) => {
  try {
    execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return true;
  } catch {
    return false;
  }
};

const logChunk = (prefix, data) => {
  const text = data.toString();
  for (const line of text.split("\n")) {
    if (!line.trim()) {
      continue;
    }

    console.log(`[${prefix}] ${line}`);
  }
};

// Children stay in the caller's process group, so a caller that stops that group
// (a terminal, Studio's workspace supervisor) stops them even if this runner is killed.
// Package managers do not forward signals, so a graceful stop signals every descendant.
const processTrees = (rootPids) => {
  const childPids = new Map();
  const table = execFileSync("ps", ["-A", "-o", "pid=,ppid="], {
    encoding: "utf8",
  });
  for (const line of table.trim().split("\n")) {
    const [pid, parentPid] = line.trim().split(/\s+/).map(Number);
    childPids.set(parentPid, [...(childPids.get(parentPid) ?? []), pid]);
  }

  const pids = [];
  const pending = [...rootPids];
  while (pending.length > 0) {
    const pid = pending.pop();
    pids.push(pid);
    pending.push(...(childPids.get(pid) ?? []));
  }
  return pids;
};

export const createProcessGroup = () => {
  const children = [];
  let isShuttingDown = false;

  const shutdown = (code = 0) => {
    if (isShuttingDown) {
      return;
    }

    isShuttingDown = true;
    const runningPids = children
      .filter((child) => child.exitCode === null && child.signalCode === null)
      .map((child) => child.pid);
    if (process.platform === "win32") {
      for (const pid of runningPids) {
        try {
          execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
            stdio: "ignore",
          });
        } catch (error) {
          if (error.status !== 128) {
            throw error;
          }
        }
      }
    } else {
      for (const pid of processTrees(runningPids)) {
        try {
          process.kill(pid, "SIGTERM");
        } catch (error) {
          if (error.code !== "ESRCH") {
            throw error;
          }
        }
      }
    }

    setTimeout(() => process.exit(code), 100);
  };

  const run = (name, command, args, options = {}) => {
    const { fatal = true, ...spawnOptions } = options;
    const child = crossSpawn(command, args, {
      stdio: ["inherit", "pipe", "pipe"],
      ...spawnOptions,
    });

    child.stdout.on("data", (data) => logChunk(name, data));
    child.stderr.on("data", (data) => logChunk(name, data));
    child.on("error", (error) => {
      console.error(`[${name}] failed to start: ${error.message}`);
      shutdown(1);
    });
    child.on("exit", (code, signal) => {
      if (!fatal) {
        return;
      }

      if (code === 0 || signal === "SIGTERM") {
        return;
      }

      console.error(`[${name}] exited with code ${code ?? "null"}`);
      shutdown(code ?? 1);
    });

    children.push(child);
    return child;
  };

  const registerSignalHandlers = () => {
    process.on("SIGINT", () => shutdown(0));
    process.on("SIGTERM", () => shutdown(0));
    process.on("SIGHUP", () => shutdown(0));
  };

  return {
    run,
    shutdown,
    registerSignalHandlers,
  };
};
