import { vi } from "vitest";

export const RELEASE_PLATFORM_URL = "https://platform.airjam.test";

const game = {
  id: "game_1",
  slug: "pong",
  name: "Pong",
  description: null,
  url: null,
  arcadeVisibility: "hidden",
  arcadeListing: { status: "not_requested", reason: null },
  sourceUrl: null,
  templateId: "pong",
  createdAt: "2026-04-25T09:00:00.000Z",
  updatedAt: "2026-04-25T09:30:00.000Z",
};
const generation = ({
  status,
}: {
  status: "awaiting_upload" | "processing" | "ready";
}) => ({
  id: "gen_1",
  releaseId: "rel_1",
  sequence: 1,
  status,
  originalFilename: "release.zip",
  contentType: "application/zip",
  declaredSizeBytes: 123,
  observedSizeBytes: status === "awaiting_upload" ? null : 123,
  observedContentType: status === "awaiting_upload" ? null : "application/zip",
  observedEtag: status === "awaiting_upload" ? null : '"etag-1"',
  observedLastModifiedAt:
    status === "awaiting_upload" ? null : "2026-04-25T10:05:00.000Z",
  extractedSizeBytes: status === "ready" ? 456 : null,
  fileCount: status === "ready" ? 3 : null,
  entryPath: status === "ready" ? "index.html" : null,
  contentHash: status === "ready" ? "hash" : null,
  createdAt: "2026-04-25T10:01:00.000Z",
  uploadObservedAt:
    status === "awaiting_upload" ? null : "2026-04-25T10:05:00.000Z",
  processingStartedAt:
    status === "awaiting_upload" ? null : "2026-04-25T10:05:30.000Z",
  readyAt: status === "ready" ? "2026-04-25T10:06:00.000Z" : null,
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
});
const processingJob = ({ status }: { status: "queued" | "succeeded" }) => ({
  id: "job_1",
  kind: "release_artifact_processing" as const,
  status,
  releaseId: "rel_1",
  generationId: "gen_1",
  correlationId: "release:rel_1:generation:gen_1",
  attemptCount: status === "succeeded" ? 1 : 0,
  maxAttempts: 3,
  progressStage: status === "succeeded" ? "completed" : null,
  progressMessage: null,
  lastErrorCode: null,
  lastErrorRetryable: null,
  availableAt: "2026-04-25T10:05:00.000Z",
  deadlineAt: "2026-04-25T10:15:00.000Z",
  createdAt: "2026-04-25T10:05:00.000Z",
  startedAt: status === "succeeded" ? "2026-04-25T10:05:10.000Z" : null,
  finishedAt: status === "succeeded" ? "2026-04-25T10:06:00.000Z" : null,
  updatedAt: "2026-04-25T10:06:00.000Z",
});
const release = ({
  status,
  generation: releaseGeneration = null,
  promoted = false,
  jobs = [],
}: {
  status: "draft" | "uploading" | "checking" | "ready" | "live";
  generation?: ReturnType<typeof generation> | null;
  promoted?: boolean;
  jobs?: Array<ReturnType<typeof processingJob>>;
}) => ({
  id: "rel_1",
  gameId: "game_1",
  sourceKind: "upload",
  status,
  candidateGenerationId: releaseGeneration?.id ?? null,
  promotedGenerationId: promoted ? (releaseGeneration?.id ?? null) : null,
  versionLabel: "v1",
  createdAt: "2026-04-25T10:00:00.000Z",
  uploadedAt: releaseGeneration?.uploadObservedAt ?? null,
  checkedAt: releaseGeneration?.readyAt ?? null,
  publishedAt: promoted ? "2026-04-25T10:07:00.000Z" : null,
  quarantinedAt: null,
  archivedAt: null,
  game,
  candidateGeneration: releaseGeneration,
  promotedGeneration: promoted ? releaseGeneration : null,
  generations: releaseGeneration ? [releaseGeneration] : [],
  checks: [],
  jobs,
  reports: [],
  playUrl: "https://platform.airjam.test/play/rel_1",
  hostUrl:
    status === "ready" || status === "live"
      ? "https://cdn.airjam.test/games/game_1/releases/rel_1/"
      : null,
  controllerUrl:
    status === "ready" || status === "live"
      ? "https://cdn.airjam.test/games/game_1/releases/rel_1/controller"
      : null,
});
const awaitingGeneration = generation({ status: "awaiting_upload" });
const processingGeneration = generation({ status: "processing" });
const readyGeneration = generation({ status: "ready" });
const queuedJob = processingJob({ status: "queued" });
const succeededJob = processingJob({ status: "succeeded" });

export const releaseFixtures = {
  awaitingGeneration,
  processingGeneration,
  queuedJob,
};

type RequestHook = (init: RequestInit) => unknown;

/** Fakes the platform through fetch and records each request as "METHOD path". */
export const stubReleasePlatform = ({
  inspected = ["ready"],
  onInspect,
  onPublish,
}: {
  inspected?: Array<"checking" | "ready" | "live">;
  onInspect?: RequestHook;
  onPublish?: RequestHook;
} = {}) => {
  const statuses = [...inspected];
  const requests: string[] = [];
  const uploads: RequestInit[] = [];
  const releasePath = "/api/cli/releases/rel_1";
  const live = release({
    status: "live",
    generation: readyGeneration,
    promoted: true,
  });

  const answers: Record<string, (init: RequestInit) => Promise<unknown>> = {
    "POST /api/cli/releases": async () => ({
      release: release({ status: "draft" }),
    }),
    [`POST ${releasePath}/upload-target`]: async () => ({
      release: release({ status: "uploading", generation: awaitingGeneration }),
      generation: awaitingGeneration,
      upload: {
        method: "PUT",
        url: "https://uploads.airjam.test/release.zip",
        headers: { "content-type": "application/zip", "if-none-match": "*" },
        expiresAt: "2026-04-25T11:00:00.000Z",
      },
    }),
    "PUT /release.zip": async (init) => {
      uploads.push(init);
      return null;
    },
    [`POST ${releasePath}/generations/gen_1/finalize`]: async () => ({
      release: release({
        status: "checking",
        generation: processingGeneration,
        jobs: [queuedJob],
      }),
      generation: processingGeneration,
      job: queuedJob,
    }),
    [`GET ${releasePath}`]: async (init) => {
      await onInspect?.(init);
      return {
        release: release({
          status: statuses.shift() ?? "ready",
          generation: readyGeneration,
          promoted: true,
          jobs: [succeededJob],
        }),
      };
    },
    [`POST ${releasePath}/publish`]: async (init) => {
      await onPublish?.(init);
      return { release: live };
    },
  };

  vi.stubGlobal("fetch", async (input: unknown, init: RequestInit = {}) => {
    const request = `${init.method} ${new URL(String(input)).pathname}`;
    requests.push(request);
    const answer = answers[request];
    if (!answer) throw new Error(`Unexpected request ${request}`);
    return new Response(JSON.stringify(await answer(init)), { status: 200 });
  });

  return { requests, uploads };
};
