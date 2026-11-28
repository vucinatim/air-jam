import {
  platformEnvironmentNames,
  resolveExplicitPlatformUrl,
} from "@air-jam/devtools/platform-auth";
import { Command, Option } from "commander";

export const configurePlatformSelection = (program: Command) => {
  const visit = (command: Command) => {
    if (
      command.options.some((option) => option.attributeName() === "platformUrl")
    ) {
      command.addOption(
        new Option(
          "--environment <name>",
          "Hosted Air Jam environment",
        ).choices(platformEnvironmentNames),
      );
    }
    command.commands.forEach(visit);
  };
  visit(program);
  program.hook("preAction", (_program, command) => {
    const options = command.optsWithGlobals<{
      environment?: string;
      platformUrl?: string;
    }>();
    if (
      options.environment !== undefined ||
      options.platformUrl !== undefined
    ) {
      command.setOptionValue(
        "platformUrl",
        resolveExplicitPlatformUrl(options),
      );
    }
  });
};
