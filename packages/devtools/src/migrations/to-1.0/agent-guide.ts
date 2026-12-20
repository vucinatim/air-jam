import { createHash } from "node:crypto";

/**
 * Pong's old generic agent guide, which took the place of Air Jam's guide in every
 * game created from Pong before 1.0, as fingerprints of its blocks. Its printings
 * differ only in where "Identity & Goals" sends agents for docs.
 */
const PONG_GUIDE_BLOCKS = [
  "97e0f5cac585aa15b3ef195162ebff0eac1c486b39d7597633368856a59a23e2",
  "30c1bfaee1683ba07956fe2975b5511ab8b7b220de8177e99f2f94312474f61f",
  "559d7919eb4f7b04d1ddd804796b872c00bc467584786ff4be034fef10eb8a48",
  "78c8971ba2f52b2f1d332c7fb75a788f66b6a4000c3b464ee3c91ad7057c295c",
  "ef1caded6a770b0685e806fdc11b2f505a46a2b6e7f47345aa4b1139f74814d3",
  "3b3b646d7eb0a674d428d71ae46a8de390d35de3427519ab4905cc0c7a1be0ff",
];
const PONG_GUIDE_PRINTINGS = [
  "8d105794b9d803c5fea8e80582b7453c46de8f72bac1f4126e875fcdc7722356",
  "46d798715e40a0b38e2ea2783845e2d47c9e2acbd3f373b185bbf759c81c64e9",
  "15b18d45be0e5bd3cdb53c422bb43ebbcc02fac3aee6f0df316720d4fb88a5cc",
].map((identity) => new Set([identity, ...PONG_GUIDE_BLOCKS]));

const fingerprint = (block: string) =>
  createHash("sha256").update(block).digest("hex");

/**
 * The frontmatter, any text before the first heading, then each heading with what follows
 * it: slices of the text as written, fingerprinted with line endings and edges normalised.
 */
function guideBlocks(text: string) {
  const frontmatter =
    /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(text)?.[0] ?? "";
  return [
    frontmatter,
    ...text.slice(frontmatter.length).split(/^(?=#{1,6}[ \t])/m),
  ].map((text) => ({
    text,
    fingerprint: fingerprint(text.replace(/\r\n/g, "\n").trim()),
  }));
}

/**
 * Air Jam's guide followed by every block the game added, exactly as written, when the
 * game's guide is Pong's with only blocks added; "edited" when Pong's guide is there but
 * changed, so which text is the game's own needs a reader; null when it is not Pong's guide.
 */
export function adoptAgentGuide(
  text: string,
  airJamGuide: string,
): string | "edited" | null {
  const blocks = guideBlocks(text);
  const printing = PONG_GUIDE_PRINTINGS.find((printing) =>
    [...printing].every((retired) =>
      blocks.some((block) => block.fingerprint === retired),
    ),
  );
  if (!printing)
    return blocks.some((block) =>
      PONG_GUIDE_PRINTINGS.some((printing) => printing.has(block.fingerprint)),
    )
      ? "edited"
      : null;
  // Adjacent blocks the game added stay one run, so a heading inside its code keeps its spacing.
  const runs = [""];
  for (const block of blocks)
    if (printing.has(block.fingerprint)) runs.push("");
    else runs[runs.length - 1] += block.text;
  const own = runs
    .map((run) =>
      run.replace(/^(?:[ \t]*\r?\n)+/, "").replace(/(?:\r?\n[ \t]*)+$/, ""),
    )
    .filter((run) => run.trim());
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  return own.length
    ? `${airJamGuide.trimEnd()}${newline}${newline}${own.join(newline + newline)}${newline}`
    : airJamGuide;
}
