import { detectProjectContext } from "@air-jam/devtools/context";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  buildToolDefinitions,
  getRegisteredToolNamesForProjectMode,
} from "./tools.js";
import { AIR_JAM_MCP_SERVER_VERSION } from "./version.js";

/**
 * Tools an embedding application replaces when it owns the game room: it runs
 * the development server, hosts the game and admits test runs into that room,
 * so agents never start another host, dev server or run of their own.
 */
const EMBEDDED_ROOM_OMITTED_TOOLS = new Set([
  "airjam.start_dev",
  "airjam.stop_dev",
  "airjam.reset_local",
  "airjam.start_game_run",
  "airjam.stop_game_run",
  "airjam.steer_game_run",
  "airjam.open_game_session",
  "airjam.control_game_session_participant",
  "airjam.send_game_session_input",
  "airjam.read_game_session",
  "airjam.observe_game_session",
  "airjam.read_game_settings",
  "airjam.update_game_settings",
  "airjam.invoke_game_session_action",
  "airjam.capture_game_session_visuals",
  "airjam.close_game_session",
]);

export const createAirJamMcpServer = async ({
  cwd = process.cwd(),
  embeddedRoom = false,
}: {
  cwd?: string;
  embeddedRoom?: boolean;
} = {}): Promise<McpServer> => {
  const context = await detectProjectContext({ cwd });
  const toolDefinitions = buildToolDefinitions({
    projectMode: context.mode,
  });
  const registeredToolNames = getRegisteredToolNamesForProjectMode(
    context.mode,
  );
  const server = new McpServer(
    {
      name: "air-jam",
      version: AIR_JAM_MCP_SERVER_VERSION,
    },
    {
      instructions:
        "Use Air Jam tools before falling back to raw shell commands for Air Jam-native workflows. Start with inspect_project, read_logs with view=signal, and inspect_game when debugging runtime or game issues. A cancelled or timed-out call returns nothing: after one on a release tool, look with release_list and release_inspect before repeating it.",
    },
  );

  for (const toolName of registeredToolNames) {
    if (embeddedRoom && EMBEDDED_ROOM_OMITTED_TOOLS.has(toolName)) continue;
    const tool = toolDefinitions[toolName];
    server.registerTool(
      toolName,
      { description: tool.description, inputSchema: tool.inputSchema },
      async (args: unknown, { signal }) => tool.run(args as never, { signal }),
    );
  }

  return server;
};
