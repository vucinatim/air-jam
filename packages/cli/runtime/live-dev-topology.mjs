import { parseRuntimeTopology } from "@air-jam/sdk/runtime-topology";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

const recordSchema = z.object({
  pid: z.number().int().positive(),
  topology: z
    .unknown()
    .transform((value) => parseRuntimeTopology(JSON.stringify(value))),
});

const recordPath = (cwd) =>
  path.join(cwd, ".airjam", "devtools", "dev-topology.json");

export const readLiveDevTopology = (cwd) => {
  let contents;
  try {
    contents = fs.readFileSync(recordPath(cwd), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  const record = recordSchema.parse(JSON.parse(contents));
  try {
    process.kill(record.pid, 0);
  } catch (error) {
    if (error.code === "ESRCH") return null;
    throw error;
  }
  return record.topology;
};

export const registerLiveDevTopology = ({ cwd, serializedTopology }) => {
  const record = recordSchema.parse({
    pid: process.pid,
    topology: JSON.parse(serializedTopology),
  });
  const file = recordPath(cwd);
  const contents = `${JSON.stringify(record)}\n`;
  const temporaryFile = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(temporaryFile, contents);
  fs.renameSync(temporaryFile, file);
  return () => {
    try {
      if (fs.readFileSync(file, "utf8") === contents) fs.unlinkSync(file);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  };
};
