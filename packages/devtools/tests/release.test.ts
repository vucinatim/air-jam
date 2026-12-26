import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as yauzl from "yauzl";
import {
  bundleLocalRelease,
  exportPlatformReleaseGeneration,
  inspectLocalRelease,
  listPlatformReleaseTargets,
  submitPlatformRelease,
  validateLocalRelease,
} from "../dist/release.js";
import { declarationSource } from "./game-declaration-fixture.js";
import {
  RELEASE_PLATFORM_URL,
  releaseFixtures,
  stubReleasePlatform,
} from "./release-platform-fixture.js";

const tempRoots: string[] = [];
const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

const createTempRoot = async (): Promise<string> => {
  const root = await mkdtemp(path.join(os.tmpdir(), "airjam-release-"));
  tempRoots.push(root);
  return root;
};

const createReleaseFixture = async ({
  controllerPath = "/controller",
  css = null,
}: {
  controllerPath?: string;
  css?: string | null;
} = {}) => {
  const root = await createTempRoot();
  await mkdir(path.join(root, "src"), { recursive: true });
  await mkdir(path.join(root, "dist", "assets"), { recursive: true });

  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify(
      {
        name: "release-fixture",
        version: "1.2.3",
        packageManager: "pnpm@10.19.0",
        scripts: {
          build: 'node -e "process.exit(0)"',
        },
        dependencies: {
          "@air-jam/sdk": "^1.0.0",
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );

  await writeFile(
    path.join(root, "src", "airjam.config.ts"),
    declarationSource(
      { slug: "release-fixture" },
      `controllerPath: ${JSON.stringify(controllerPath)}`,
    ),
    "utf8",
  );

  await writeFile(
    path.join(root, "dist", "index.html"),
    "<!doctype html><html><body>fixture</body></html>\n",
    "utf8",
  );
  await writeFile(
    path.join(root, "dist", "assets", "app.js"),
    'console.log("fixture");\n',
    "utf8",
  );

  if (css) {
    await writeFile(path.join(root, "dist", "assets", "app.css"), css, "utf8");
  }

  return root;
};

const readZipEntries = async (
  archivePath: string,
): Promise<Map<string, Buffer>> =>
  new Promise((resolve, reject) => {
    yauzl.open(archivePath, { lazyEntries: true }, (error, zipFile) => {
      if (error) {
        reject(error);
        return;
      }

      if (!zipFile) {
        reject(new Error("Missing zip file handle."));
        return;
      }

      const entries = new Map<string, Buffer>();

      zipFile.readEntry();
      zipFile.on("entry", (entry) => {
        if (/\/$/.test(entry.fileName)) {
          zipFile.readEntry();
          return;
        }

        zipFile.openReadStream(entry, (streamError, stream) => {
          if (streamError) {
            reject(streamError);
            return;
          }

          if (!stream) {
            reject(new Error(`Missing zip entry stream for ${entry.fileName}`));
            return;
          }

          const chunks: Buffer[] = [];
          stream.on("data", (chunk) => {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          });
          stream.on("end", () => {
            entries.set(entry.fileName, Buffer.concat(chunks));
            zipFile.readEntry();
          });
          stream.on("error", reject);
        });
      });

      zipFile.once("end", () => resolve(entries));
      zipFile.once("error", reject);
    });
  });

const publishRequest = "POST /api/cli/releases/rel_1/publish";
const submission = {
  platformUrl: RELEASE_PLATFORM_URL,
  token: "agent-token",
  slugOrId: "pong",
  publish: true,
};

const createUploadFile = async (): Promise<string> => {
  const file = path.join(await createTempRoot(), "release.zip");
  await writeFile(file, "release upload fixture");
  return file;
};

const createMonorepoFixture = async (): Promise<string> => {
  const root = await createTempRoot();
  await mkdir(path.join(root, "scripts", "repo"), { recursive: true });

  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify(
      {
        name: "air-jam",
        version: "1.0.0",
        private: true,
        packageManager: "pnpm@10.19.0",
        devDependencies: { "@air-jam/sdk": "0.9.3" },
        airjam: {
          workspace: { cli: "scripts/repo/cli.mjs", modes: ["standalone-dev"] },
        },
        scripts: {
          build: "pnpm -r build",
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  await writeFile(path.join(root, "pnpm-lock.yaml"), "", "utf8");
  await writeFile(
    path.join(root, "pnpm-workspace.yaml"),
    "packages: [games/*]\n",
    "utf8",
  );
  await writeFile(path.join(root, "scripts", "repo", "cli.mjs"), "", "utf8");

  return root;
};

afterEach(async () => {
  await Promise.all(
    tempRoots
      .splice(0, tempRoots.length)
      .map((root) => rm(root, { recursive: true, force: true })),
  );
  vi.unstubAllGlobals();
});

describe("local release tooling", () => {
  it("inspects hosted release readiness from project config", async () => {
    const root = await createReleaseFixture();

    const doctor = await inspectLocalRelease({ cwd: root });

    expect(doctor.canBundle).toBe(true);
    expect(doctor.gameSlug).toBe("release-fixture");
    expect(doctor.distEntryExists).toBe(true);
    expect(doctor.recommendedBundlePath).toContain(
      ".airjam/releases/1.2.3/release-fixture-hosted-release.zip",
    );
    expect(doctor.configPath).toBe(
      path.join(await realpath(root), "src", "airjam.config.ts"),
    );
  });

  it("reports invalid hosted controller paths", async () => {
    const root = await createReleaseFixture({
      controllerPath: "/play",
    });

    const doctor = await inspectLocalRelease({ cwd: root });

    expect(doctor.canBundle).toBe(false);
    expect(doctor.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "invalid-controller-path",
          severity: "error",
        }),
      ]),
    );
  });

  it("rejects monorepo roots for local hosted release tooling", async () => {
    const root = await createMonorepoFixture();

    const doctor = await inspectLocalRelease({ cwd: root });

    expect(doctor.canBundle).toBe(false);
    expect(doctor.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "unsupported-monorepo-project",
          severity: "error",
        }),
      ]),
    );
  });

  it("allows nested repo games inside the monorepo to bundle locally", async () => {
    const gameRoot = path.join(repoRoot, "games", "pong");
    const doctor = await inspectLocalRelease({ cwd: gameRoot });

    expect(doctor.canBundle).toBe(true);
    expect(doctor.packageManager).toBe("pnpm");
    expect(doctor.packageJsonPath).toBe(path.join(gameRoot, "package.json"));
    expect(doctor.configPath).toBe(
      path.join(gameRoot, "src", "airjam.config.ts"),
    );
  });

  it("bundles and validates a hosted release archive", async () => {
    const root = await createReleaseFixture();

    const bundled = await bundleLocalRelease({
      cwd: root,
      skipBuild: true,
    });

    expect(bundled.outputFile).toContain(
      ".airjam/releases/1.2.3/release-fixture-hosted-release.zip",
    );
    expect(bundled.validation.ok).toBe(true);

    const validation = await validateLocalRelease({
      cwd: root,
      bundlePath: bundled.outputFile,
    });

    expect(validation.ok).toBe(true);
    expect(validation.fileCount).toBe(3);
    expect(validation.manifest).toEqual({
      schemaVersion: 1,
      kind: "airjam-hosted-release",
      routes: {
        host: "/",
        controller: "/controller",
      },
    });
  });

  it("rejects an unwritable bundle path without an uncaught read error", async () => {
    const root = await createReleaseFixture();
    // Enough files that the zip is still being read when the write fails.
    for (let index = 0; index < 200; index += 1) {
      await writeFile(path.join(root, "dist", "assets", `${index}.js`), "x");
    }

    await expect(
      bundleLocalRelease({ cwd: root, skipBuild: true, out: "dist" }),
    ).rejects.toThrow(/EISDIR/u);
  });

  it("vendors remote font stylesheets and font assets into the hosted release bundle", async () => {
    const root = await createReleaseFixture({
      css: '@import"https://fonts.googleapis.com/css2?family=Chewy&display=swap";\n.title { font-family: "Chewy", sans-serif; }\n',
    });

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (
        url === "https://fonts.googleapis.com/css2?family=Chewy&display=swap"
      ) {
        return new Response(
          '@font-face{font-family:"Chewy";src:url(https://fonts.gstatic.com/s/chewy/v1/chewy.woff2) format("woff2");}\n',
          {
            status: 200,
            headers: {
              "content-type": "text/css; charset=utf-8",
            },
          },
        );
      }

      if (url === "https://fonts.gstatic.com/s/chewy/v1/chewy.woff2") {
        return new Response(Buffer.from("font-bytes"), {
          status: 200,
          headers: {
            "content-type": "font/woff2",
          },
        });
      }

      throw new Error(`Unexpected fetch ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const bundled = await bundleLocalRelease({
      cwd: root,
      skipBuild: true,
    });
    const entries = await readZipEntries(bundled.outputFile);
    const cssEntry = entries.get("assets/app.css");

    expect(cssEntry?.toString("utf8")).not.toContain("fonts.googleapis.com");
    expect(cssEntry?.toString("utf8")).toMatch(
      /@import url\("\.\/airjam-vendored\/fonts\/[a-f0-9]{16}\.css"\);/,
    );

    const vendoredCssEntry = [...entries.keys()].find((entry) =>
      /^assets\/airjam-vendored\/fonts\/[a-f0-9]{16}\.css$/.test(entry),
    );
    const vendoredFontEntry = [...entries.keys()].find((entry) =>
      /^assets\/airjam-vendored\/fonts\/[a-f0-9]{16}\.woff2$/.test(entry),
    );

    expect(vendoredCssEntry).toBeTruthy();
    expect(vendoredFontEntry).toBeTruthy();
    expect(entries.get(vendoredFontEntry!)?.toString("utf8")).toBe(
      "font-bytes",
    );
    expect(entries.get(vendoredCssEntry!)?.toString("utf8")).not.toContain(
      "fonts.gstatic.com",
    );
  });

  it("lists owned hosted release targets through the agent API", async () => {
    const fetchMock = vi.fn(async (input) => {
      expect(String(input)).toBe("https://platform.airjam.test/api/cli/games");

      return new Response(
        JSON.stringify({
          games: [
            {
              id: "game_1",
              slug: "pong",
              name: "Pong",
              description: null,
              url: null,
              arcadeVisibility: "hidden",
              arcadeListing: { status: "not_requested", reason: null },
              sourceUrl: null,
              templateId: "pong",
              createdAt: "2026-04-25T10:00:00.000Z",
              updatedAt: "2026-04-25T11:00:00.000Z",
            },
          ],
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await listPlatformReleaseTargets({
      platformUrl: "https://platform.airjam.test",
      token: "agent-token",
    });

    expect(result.games).toHaveLength(1);
    expect(result.games[0]?.slug).toBe("pong");
  });

  it("exports an exact immutable hosted generation without overwriting", async () => {
    const root = await createTempRoot();
    const archive = Buffer.from("immutable release archive");
    const generation = {
      id: "gen_export",
      releaseId: "rel_export",
      sequence: 3,
      status: "ready" as const,
      originalFilename: "air-jam-v1.zip",
      contentType: "application/zip",
      declaredSizeBytes: archive.length,
      observedSizeBytes: archive.length,
      observedContentType: "application/zip",
      observedEtag: '"etag-export"',
      observedLastModifiedAt: "2026-04-25T10:05:00.000Z",
      extractedSizeBytes: 100,
      fileCount: 4,
      entryPath: "index.html",
      contentHash: "content-hash",
      createdAt: "2026-04-25T10:01:00.000Z",
      uploadObservedAt: "2026-04-25T10:05:00.000Z",
      processingStartedAt: "2026-04-25T10:05:30.000Z",
      readyAt: "2026-04-25T10:06:00.000Z",
      failedAt: null,
      abandonedAt: null,
      storageRetention: {
        state: "warned" as const,
        inactiveAt: "2025-10-25T10:06:00.000Z",
        warnedAt: "2026-04-18T10:06:00.000Z",
        eligibleAt: "2026-04-25T10:06:00.000Z",
        cleanupStartedAt: null,
        deletedAt: null,
      },
    };
    const fetchMock = vi.fn(async (input, init) => {
      const url = String(input);
      if (
        url ===
        "https://platform.airjam.test/api/cli/releases/rel_export/generations/gen_export/export"
      ) {
        expect(init?.method).toBe("POST");
        return new Response(
          JSON.stringify({
            generation,
            download: {
              method: "GET",
              url: "https://downloads.airjam.test/air-jam-v1.zip",
              filename: "air-jam-v1.zip",
              expiresAt: "2026-04-25T11:00:00.000Z",
            },
          }),
          { status: 200 },
        );
      }
      if (url === "https://downloads.airjam.test/air-jam-v1.zip") {
        expect(init?.method).toBe("GET");
        return new Response(archive, { status: 200 });
      }
      throw new Error(`Unexpected fetch ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await exportPlatformReleaseGeneration({
      platformUrl: "https://platform.airjam.test",
      token: "agent-token",
      releaseId: "rel_export",
      generationId: "gen_export",
      cwd: root,
    });

    expect(result.outputFile).toBe(path.join(root, "air-jam-v1.zip"));
    expect(await readFile(result.outputFile)).toEqual(archive);
    const downloadCallsBeforeExistingPath = fetchMock.mock.calls.filter(
      ([input]) =>
        String(input) === "https://downloads.airjam.test/air-jam-v1.zip",
    ).length;
    await expect(
      exportPlatformReleaseGeneration({
        platformUrl: "https://platform.airjam.test",
        token: "agent-token",
        releaseId: "rel_export",
        generationId: "gen_export",
        cwd: root,
      }),
    ).rejects.toThrow(/already exists|EEXIST/u);
    expect(
      fetchMock.mock.calls.filter(
        ([input]) =>
          String(input) === "https://downloads.airjam.test/air-jam-v1.zip",
      ),
    ).toHaveLength(downloadCallsBeforeExistingPath);
  });

  it.each([
    { reason: "the streamed size is invalid", error: /size mismatch/u },
    { reason: "the call is cancelled", error: /abort/u, cancelled: true },
  ])(
    "removes a partial release export when $reason",
    async ({ error, cancelled }) => {
      const cancel = new AbortController();
      const root = await createTempRoot();
      const outputFile = path.join(root, "truncated.zip");
      const generation = {
        id: "gen_truncated",
        releaseId: "rel_truncated",
        sequence: 1,
        status: "ready" as const,
        originalFilename: "truncated.zip",
        contentType: "application/zip",
        declaredSizeBytes: 10,
        observedSizeBytes: 10,
        observedContentType: "application/zip",
        observedEtag: '"etag-truncated"',
        observedLastModifiedAt: "2026-04-25T10:05:00.000Z",
        extractedSizeBytes: 10,
        fileCount: 1,
        entryPath: "index.html",
        contentHash: "content-hash",
        createdAt: "2026-04-25T10:01:00.000Z",
        uploadObservedAt: "2026-04-25T10:05:00.000Z",
        processingStartedAt: "2026-04-25T10:05:30.000Z",
        readyAt: "2026-04-25T10:06:00.000Z",
        failedAt: null,
        abandonedAt: null,
        storageRetention: {
          state: "active" as const,
          inactiveAt: null,
          warnedAt: null,
          eligibleAt: null,
          cleanupStartedAt: null,
          deletedAt: null,
        },
      };
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: unknown, init: RequestInit) => {
          if (String(input).includes("/api/cli/releases/")) {
            return new Response(
              JSON.stringify({
                generation,
                download: {
                  method: "GET",
                  url: "https://downloads.airjam.test/truncated.zip",
                  filename: "truncated.zip",
                  expiresAt: "2026-04-25T11:00:00.000Z",
                },
              }),
              { status: 200 },
            );
          }
          if (!cancelled) return new Response(Buffer.from("short"));
          return new Response(
            new ReadableStream({
              start(stream) {
                stream.enqueue(Buffer.from("short"));
                init.signal?.addEventListener("abort", () =>
                  stream.error(init.signal?.reason),
                );
              },
              pull: () => cancel.abort(),
            }),
          );
        }),
      );

      await expect(
        exportPlatformReleaseGeneration({
          platformUrl: "https://platform.airjam.test",
          token: "agent-token",
          releaseId: "rel_truncated",
          generationId: "gen_truncated",
          cwd: root,
          signal: cancel.signal,
        }),
      ).rejects.toThrow(error);
      await expect(readFile(outputFile)).rejects.toMatchObject({
        code: "ENOENT",
      });
    },
  );

  it("submits and publishes a hosted release through the agent API", async () => {
    const bundlePath = path.join(await createTempRoot(), "release.zip");
    const archive = Buffer.from("release upload fixture");
    await writeFile(bundlePath, archive);
    const { requests, uploads } = stubReleasePlatform({
      inspected: ["checking", "ready"],
    });

    const result = await submitPlatformRelease({
      ...submission,
      bundlePath,
      versionLabel: "v1",
      processingPollIntervalMs: 1,
    });

    expect(result.createdRelease.status).toBe("draft");
    expect(result.createdGeneration).toEqual(
      releaseFixtures.awaitingGeneration,
    );
    expect(result.submittedRelease.status).toBe("checking");
    expect(result.submittedGeneration).toEqual(
      releaseFixtures.processingGeneration,
    );
    expect(result.processingJob).toEqual(releaseFixtures.queuedJob);
    expect(result.processedRelease?.status).toBe("ready");
    expect(result.publishedRelease?.status).toBe("live");
    expect(uploads).toHaveLength(1);
    expect(Buffer.from(uploads[0]!.body as Uint8Array)).toEqual(archive);
    expect(uploads[0]!.headers).toEqual({
      "content-type": "application/zip",
      "if-none-match": "*",
    });
    expect(requests).toEqual([
      "POST /api/cli/releases",
      "POST /api/cli/releases/rel_1/upload-target",
      "PUT /release.zip",
      "POST /api/cli/releases/rel_1/generations/gen_1/finalize",
      "GET /api/cli/releases/rel_1",
      "GET /api/cli/releases/rel_1",
      publishRequest,
    ]);
  });

  it("stops waiting and publishes nothing when cancelled before the publish", async () => {
    const cancel = new AbortController();
    const { requests } = stubReleasePlatform({
      inspected: ["checking"],
      onInspect: () => cancel.abort(),
    });

    await expect(
      submitPlatformRelease({
        ...submission,
        bundlePath: await createUploadFile(),
        processingPollIntervalMs: 60_000,
        signal: cancel.signal,
      }),
    ).rejects.toThrow(/abort/u);
    expect(requests.at(-1)).toBe("GET /api/cli/releases/rel_1");
  });

  it("waits for the answer and undoes nothing when cancelled after the publish was sent", async () => {
    const cancel = new AbortController();
    let publishSignal: AbortSignal | null | undefined;
    const { requests } = stubReleasePlatform({
      onPublish: ({ signal }) => {
        publishSignal = signal;
        cancel.abort();
      },
    });

    const result = await submitPlatformRelease({
      ...submission,
      bundlePath: await createUploadFile(),
      signal: cancel.signal,
    });

    expect(result.publishedRelease?.status).toBe("live");
    expect(publishSignal?.aborted).not.toBe(true);
    expect(requests.at(-1)).toBe(publishRequest);
  });

  it("says it does not know when the publish answer is lost", async () => {
    stubReleasePlatform({
      onPublish: () => {
        throw new TypeError("fetch failed");
      },
    });

    await expect(
      submitPlatformRelease({
        ...submission,
        bundlePath: await createUploadFile(),
      }),
    ).rejects.toThrow(
      /rel_1 may or may not be live.*airjam release inspect --release rel_1/u,
    );
  });

  it("reports a release that went live during the wait instead of failing", async () => {
    const { requests } = stubReleasePlatform({ inspected: ["live"] });

    const result = await submitPlatformRelease({
      ...submission,
      bundlePath: await createUploadFile(),
    });

    expect(result.publishedRelease?.status).toBe("live");
    expect(requests).not.toContain(publishRequest);
  });
});
