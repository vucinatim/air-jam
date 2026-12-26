import type { AirJamActionInvocationResult } from "@air-jam/sdk";
import type { AirJamGameDescription } from "@air-jam/sdk/core";
import type {
  PlatformMachineCreateOwnedGameInput,
  PlatformMachineCreateOwnedGameResult,
  PlatformMachineFinalizeReleaseUploadResult,
  PlatformMachineGetOwnedGameMediaResult,
  PlatformMachineGetOwnedGameResult,
  PlatformMachineGetReleaseResult,
  PlatformMachineListOwnedGamesResult,
  PlatformMachineListReleasesResult,
  PlatformMachineMutateOwnedGameMediaAssetResult,
  PlatformMachinePublishReleaseResult,
  PlatformMachineReleaseGeneration,
  PlatformMachineReleaseJob,
  PlatformMachineRequestOwnedGameMediaUploadTargetInput,
  PlatformMachineRequestOwnedGameMediaUploadTargetResult,
  PlatformMachineRequestReleaseGenerationExportResult,
  PlatformMachineRequestReleaseUploadTargetResult,
  PlatformMachineUpdateOwnedGameInput,
  PlatformMachineUpdateOwnedGameResult,
} from "@air-jam/sdk/platform-machine";
import type { ControllerDisconnection } from "./controller-protocol.js";
import type { AirJamRuntimeOwnerScreenshot } from "./runtime-owner-protocol.js";

export type AirJamProjectMode = "monorepo" | "standalone-game" | "unknown";

export type JsonObject = Record<string, unknown>;

export type PackageJson = JsonObject & {
  name?: string;
  version?: string;
  private?: boolean;
  packageManager?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

export type AirJamPackageManager = "pnpm" | "npm" | "yarn" | "bun" | "unknown";

export type AirJamProjectContext = {
  rootDir: string;
  mode: AirJamProjectMode;
  packageManager: AirJamPackageManager;
  packageJsonPath: string | null;
  packageJson: PackageJson | null;
  workspaceRoot: string | null;
  reasons: string[];
};

export type AirJamCapabilityGroup =
  | "project"
  | "games"
  | "logs"
  | "runtime"
  | "quality"
  | "repo-workspace"
  | "ai-pack";

export type AirJamProjectInspection = {
  context: AirJamProjectContext;
  capabilities: AirJamCapabilityGroup[];
  scripts: Record<string, string>;
  airJamPackages: Record<string, string>;
  files: {
    agents: string | null;
    plan: string | null;
    suggestions: string | null;
    docsIndex: string | null;
  };
};

export type AirJamGameSummary = {
  id: string;
  name: string;
  rootDir: string;
  packageName: string | null;
  description: string | null;
  category: string | null;
  scaffold: boolean | null;
  manifestPath: string | null;
  configPath: string;
  declaration: AirJamGameDescription;
};

export type AirJamGameInspection = AirJamGameSummary & {
  packageJsonPath: string | null;
  scripts: Record<string, string>;
  qualityGates: AirJamQualityGate[];
};

export type AirJamLocalHostedGameDefaults = {
  projectDir: string;
  configPath: string | null;
  manifestPath: string | null;
  packageJsonPath: string | null;
  packageName: string | null;
  sourceUrl: string | null;
  metadata: {
    name: string | null;
    slug: string | null;
    description: string | null;
    category: string | null;
    tags: string[];
  };
  template: {
    id: string | null;
    name: string | null;
    description: string | null;
    category: string | null;
  };
};

export type AirJamQualityGate =
  | "typecheck"
  | "lint"
  | "test"
  | "build"
  | "format-check"
  | "scaffold-smoke"
  | "release-check";

export type AirJamLocalReleaseIssue = {
  code: string;
  severity: "error" | "warning";
  message: string;
  path: string | null;
};

export type InspectLocalReleaseOptions = {
  cwd?: string;
  distDir?: string;
};

export type AirJamLocalReleaseDoctor = {
  projectDir: string;
  packageJsonPath: string | null;
  packageName: string | null;
  packageVersion: string | null;
  packageManager: AirJamPackageManager;
  configPath: string | null;
  buildScript: string | null;
  gameSlug: string | null;
  controllerPath: string | null;
  distDir: string;
  distExists: boolean;
  distEntryExists: boolean;
  recommendedBundlePath: string;
  canBundle: boolean;
  issues: AirJamLocalReleaseIssue[];
  hostedContract: {
    entryPath: string;
    manifestPath: string;
    hostPath: string;
    controllerPath: string;
  };
};

export type ValidateLocalReleaseOptions = {
  cwd?: string;
  distDir?: string;
  bundlePath?: string;
  skipBuild?: boolean;
};

export type AirJamLocalReleaseValidation = {
  source:
    | {
        kind: "project";
        projectDir: string;
        distDir: string;
        bundlePath: null;
      }
    | {
        kind: "bundle";
        projectDir: null;
        distDir: null;
        bundlePath: string;
      };
  ok: boolean;
  issues: AirJamLocalReleaseIssue[];
  manifest: JsonObject | null;
  entryPath: string | null;
  wrapperDirectory: string | null;
  fileCount: number;
  extractedSizeBytes: number;
};

export type BundleLocalReleaseOptions = {
  cwd?: string;
  distDir?: string;
  out?: string;
  skipBuild?: boolean;
  signal?: AbortSignal;
};

export type BundleLocalReleaseResult = {
  projectDir: string;
  distDir: string;
  outputFile: string;
  built: boolean;
  buildResult: CommandResult | null;
  validation: AirJamLocalReleaseValidation;
};

export type ListPlatformReleaseTargetsOptions = {
  platformUrl?: string;
  token?: string;
};

export type ListPlatformGamesOptions = {
  platformUrl?: string;
  token?: string;
};

export type InspectPlatformGameOptions = {
  platformUrl?: string;
  token?: string;
  slugOrId: string;
};

export type CreatePlatformGameOptions = {
  platformUrl?: string;
  token?: string;
  input: PlatformMachineCreateOwnedGameInput;
};

export type UpdatePlatformGameOptions = {
  platformUrl?: string;
  token?: string;
  slugOrId: string;
  input: PlatformMachineUpdateOwnedGameInput;
};

export type InspectPlatformGameMediaOptions = {
  platformUrl?: string;
  token?: string;
  slugOrId: string;
};

export type RequestPlatformGameMediaUploadTargetOptions = {
  platformUrl?: string;
  token?: string;
  slugOrId: string;
  input: PlatformMachineRequestOwnedGameMediaUploadTargetInput;
};

export type MutatePlatformGameMediaAssetOptions = {
  platformUrl?: string;
  token?: string;
  slugOrId: string;
  assetId: string;
};

export type UploadPlatformGameMediaFileOptions = {
  platformUrl?: string;
  token?: string;
  slugOrId: string;
  kind: "thumbnail" | "cover" | "preview_video";
  filePath: string;
};

export type ListPlatformReleasesOptions = {
  platformUrl?: string;
  token?: string;
  slugOrId: string;
};

export type InspectPlatformReleaseOptions = {
  platformUrl?: string;
  token?: string;
  releaseId: string;
};

export type ArchivePlatformReleaseOptions = InspectPlatformReleaseOptions;

export type PublishPlatformReleaseOptions = {
  platformUrl?: string;
  token?: string;
  releaseId: string;
  /** Stops the publish only until its request is sent. */
  signal?: AbortSignal;
};

export type UploadPlatformReleaseGenerationOptions = {
  platformUrl?: string;
  token?: string;
  releaseId: string;
  cwd?: string;
  bundlePath: string;
  signal?: AbortSignal;
};

export type FinalizePlatformReleaseGenerationOptions = {
  platformUrl?: string;
  token?: string;
  releaseId: string;
  generationId: string;
  signal?: AbortSignal;
};

export type ExportPlatformReleaseGenerationOptions = {
  platformUrl?: string;
  token?: string;
  releaseId: string;
  generationId: string;
  cwd?: string;
  out?: string;
  signal?: AbortSignal;
};

export type ExportPlatformReleaseGenerationResult =
  PlatformMachineRequestReleaseGenerationExportResult & {
    outputFile: string;
    sizeBytes: number;
  };

export type SubmitPlatformReleaseOptions = {
  platformUrl?: string;
  token?: string;
  slugOrId: string;
  versionLabel?: string;
  cwd?: string;
  distDir?: string;
  bundlePath?: string;
  skipBuild?: boolean;
  waitForProcessing?: boolean;
  processingTimeoutMs?: number;
  processingPollIntervalMs?: number;
  publish?: boolean;
  /** Stops the work at its next step; a publish request already sent is awaited. */
  signal?: AbortSignal;
};

export type ListPlatformReleaseTargetsResult =
  PlatformMachineListOwnedGamesResult;

export type InspectPlatformGameMediaResult =
  PlatformMachineGetOwnedGameMediaResult;

export type RequestPlatformGameMediaUploadTargetResult =
  PlatformMachineRequestOwnedGameMediaUploadTargetResult;

export type MutatePlatformGameMediaAssetResult =
  PlatformMachineMutateOwnedGameMediaAssetResult;

export type ListPlatformReleasesResult = PlatformMachineListReleasesResult;

export type InspectPlatformReleaseResult = PlatformMachineGetReleaseResult;

export type PublishPlatformReleaseResult = PlatformMachinePublishReleaseResult;

export type UploadPlatformReleaseGenerationResult =
  PlatformMachineRequestReleaseUploadTargetResult & {
    bundlePath: string;
  };

export type FinalizePlatformReleaseGenerationResult =
  PlatformMachineFinalizeReleaseUploadResult;

export type ListPlatformGamesResult = PlatformMachineListOwnedGamesResult;

export type InspectPlatformGameResult = PlatformMachineGetOwnedGameResult;

export type CreatePlatformGameResult = PlatformMachineCreateOwnedGameResult;

export type UpdatePlatformGameResult = PlatformMachineUpdateOwnedGameResult;

export type SubmitPlatformReleaseResult = {
  bundlePath: string;
  createdRelease: PlatformMachineGetReleaseResult["release"];
  createdGeneration: PlatformMachineReleaseGeneration;
  submittedRelease: PlatformMachineGetReleaseResult["release"];
  submittedGeneration: PlatformMachineReleaseGeneration;
  processingJob: PlatformMachineReleaseJob;
  processedRelease: PlatformMachineGetReleaseResult["release"] | null;
  publishedRelease: PlatformMachineGetReleaseResult["release"] | null;
};

export type AirJamPlatformAuthStatus = {
  authenticated: boolean;
  storagePath: string;
  platformBaseUrl: string | null;
  clientName: string | null;
  storedAt: string | null;
  user: {
    id: string;
    name: string;
    email: string;
    role: "creator" | "ops_admin";
  } | null;
  session: {
    id: string;
    expiresAt: string;
    refreshExpiresAt: string;
    createdAt: string;
    userAgent: string;
  } | null;
};

export type CommandResult = {
  command: string;
  args: string[];
  cwd: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  ok: boolean;
};

export type ReadDevLogsOptions = {
  cwd?: string;
  view?: "signal" | "full" | string;
  source?: string;
  trace?: string;
  room?: string;
  controller?: string;
  event?: string;
  process?: string;
  level?: string;
  runtime?: string;
  epoch?: number;
  consoleCategory?: string;
  file?: string;
  tail?: number;
};

export type RunQualityGateOptions = {
  cwd?: string;
  gate: AirJamQualityGate;
  packageFilter?: string;
};

export type RunCompleteEvaluationOptions = {
  cwd?: string;
};

export type AirJamCompleteEvaluationResult = {
  contract: "air-jam-complete-evaluation/v1";
  status: "passed" | "failed";
  startedAt: string;
  endedAt: string;
  gates: Array<{
    gate: AirJamQualityGate;
    result: CommandResult;
  }>;
};

export type AirJamDevMode = "standalone-dev" | "arcade-dev" | "arcade-test";

export type AirJamVisualArtifactMode = "standalone-dev" | "arcade-built";

export type AirJamVisualCaptureMode = "standalone-dev" | "arcade-test";

export type AirJamManagedDevProcess = {
  id: string;
  pid: number;
  cwd: string;
  projectMode: Exclude<AirJamProjectMode, "unknown">;
  mode: AirJamDevMode;
  topologyMode: "standalone-dev" | "arcade-live" | "arcade-built";
  secure: boolean;
  gameId: string | null;
  command: string;
  args: string[];
  logPath: string;
  expectedLogPath: string | null;
  startedAt: string;
  /** The ports it was started on. */
  ports: number[];
  /** Its supervisor first, then what listens on those ports for it. */
  recorded: import("./recorded-processes.js").RecordedProcess[];
};

export type AirJamSurfaceUrlSummary = {
  appOrigin: string | null;
  hostUrl: string | null;
  controllerBaseUrl: string | null;
  publicHost: string | null;
  localBuildUrl: string | null;
  browserBuildUrl: string | null;
};

export type AirJamRuntimeTopology = {
  projectMode: Exclude<AirJamProjectMode, "unknown">;
  mode: AirJamDevMode;
  topologyMode: "standalone-dev" | "arcade-live" | "arcade-built";
  gameId: string | null;
  secure: boolean;
  surfaces: Record<string, JsonObject>;
  urls: AirJamSurfaceUrlSummary;
  process: AirJamManagedDevProcess | null;
};

export type StartDevOptions = {
  cwd?: string;
  gameId?: string;
  mode?: AirJamDevMode;
  secure?: boolean;
};

export type StartDevResult = {
  /** Null when this project's game already runs from its own `airjam dev`. */
  process: AirJamManagedDevProcess | null;
  reusedExistingProcess: boolean;
  topology: AirJamRuntimeTopology;
};

export type StopDevOptions = {
  cwd?: string;
  processId?: string;
  mode?: AirJamDevMode;
};

export type StopDevResult = {
  stopped: AirJamManagedDevProcess[];
};

/** Who listens on some of a project's ports, as far as the system tells. */
export type AirJamPortHolder = {
  /** Null when the system does not name the process. */
  pid: number | null;
  ports: number[];
  /** The program's name, never its command line, which may hold secrets. */
  program: string | null;
  folder: string | null;
  /** True only when this project's own records name the process. */
  ours: boolean;
};

export type GetDevStatusOptions = {
  cwd?: string;
};

export type AirJamDevStatus = {
  gameSessionBroker: Awaited<
    ReturnType<
      typeof import("./game-session-broker.js").getGameSessionBrokerStatus
    >
  >;
  /** Running dev processes started through devtools. */
  processes: AirJamManagedDevProcess[];
  /** Everything else on this project's ports, `ours` or not. */
  unmanagedProcesses: AirJamPortHolder[];
  /** The ports this project is set to use or is using. */
  knownPorts: number[];
  /** What to do when a port is held by something that is not ours. */
  advice: string | null;
};

export type ResetLocalDevOptions = {
  cwd?: string;
};

export type ResetLocalDevResult = {
  gameSessionBroker: Awaited<
    ReturnType<typeof import("./game-session-broker.js").stopGameSessionBroker>
  >;
  stoppedManaged: AirJamManagedDevProcess[];
  /** This project's own processes that were not started through devtools. */
  stoppedUnmanaged: AirJamPortHolder[];
  /** What still holds this project's ports and was left alone. */
  remainingUnmanaged: AirJamPortHolder[];
  knownPorts: number[];
  advice: string | null;
};

export type GetTopologyOptions = {
  cwd?: string;
  gameId?: string;
  mode?: AirJamDevMode;
  secure?: boolean;
};

export type AirJamVisualScenarioSummary = {
  gameId: string;
  scenarioId: string;
  description: string | null;
  supportedModes: AirJamVisualCaptureMode[];
};

export type AirJamGameAgentActionDescriptor = import("zod").z.infer<
  typeof import("@air-jam/sdk/agent-tooling").agentActionDescriptorSchema
>;

export type AirJamGameSnapshotInspection = {
  contractId: string;
  runtimeId: string;
  controllerSessionId: string;
  gameId: string;
  /** Logical store names declared by the game contract. */
  snapshotStoreDomains: string[];
  /** Concrete replicated store domains used by the active runtime. */
  runtimeStoreDomains: string[];
  storeDomainBindings: Array<{
    contractStoreDomain: string;
    runtimeStoreDomain: string;
  }>;
  snapshotDescription: string | null;
  actions: AirJamGameAgentActionDescriptor[];
  snapshot: JsonObject;
  rawStores: AirJamRuntimeStoreSnapshot[];
};

export type AirJamGameActionAcknowledgementObservation =
  | "host-acknowledged"
  | "host-acknowledgement-not-observed";

export type AirJamGameActionOutcome =
  | "contract_changed"
  | "runtime_replaced"
  | "accepted"
  | "rejected"
  | "acknowledgement-not-observed-state-changed"
  | "acknowledgement-not-observed-no-state-change-observed";

export type InvokeGameActionResult = AirJamVirtualControllerSessionSummary & {
  actionId: string;
  lane: "player" | "host";
  actionName: string;
  storeDomain: string;
  payload?: unknown;
  sentAt: string;
  acknowledgement: AirJamActionInvocationResult;
  acknowledgementObservation: AirJamGameActionAcknowledgementObservation;
  outcome: AirJamGameActionOutcome;
  snapshotBefore: AirJamGameSnapshotInspection;
  snapshotAfter: AirJamGameSnapshotInspection;
  snapshotAfterStatus:
    | "committed-update-observed"
    | "no-new-commit-before-timeout"
    | "contract_changed"
    | "runtime_replaced";
  observedStateChange: boolean;
};

export type AirJamGameSessionActionDescriptor = {
  actionId: string;
  lane: "player" | "host";
  source: "semantic-game";
  description: string | null;
  availability: string | null;
  payload: {
    kind: "none" | "boolean" | "number" | "string" | "enum" | "json";
    description: string | null;
    allowedValues?: string[];
  };
  resultDescription: string | null;
};

export type AirJamVisualScenarioList = {
  gameId: string;
  configPath: string;
  scenarios: AirJamVisualScenarioSummary[];
};

export type ListVisualScenariosOptions = {
  cwd?: string;
  gameId?: string;
};

export type CaptureVisualsOptions = {
  cwd?: string;
  gameId?: string;
  scenarioId?: string;
  mode?: AirJamVisualCaptureMode;
  secure?: boolean;
};

export type AirJamVisualScenarioMetadata = {
  gameId: string;
  scenarioId: string;
  scenarioDescription: string | null;
  runtimeMode: AirJamVisualArtifactMode;
  capturedAt: string;
  status: "captured" | "failed";
  urls: JsonObject;
  screenshots: Array<{
    surface: "host" | "controller";
    viewportName: string;
    width: number;
    height: number;
    fileName: string;
    relativePath: string;
  }>;
  notes: string[];
  error: {
    message: string;
    stack: string | null;
  } | null;
};

export type CaptureVisualsResult = {
  gameId: string;
  artifactRoot: string;
  summaryPath: string;
  summary: AirJamVisualCaptureSummary;
  scenarios: AirJamVisualScenarioMetadata[];
};

export type ConnectControllerOptions = {
  cwd?: string;
  gameId?: string;
  mode?: AirJamDevMode;
  secure?: boolean;
  roomId?: string;
  controllerJoinUrl?: string;
  nickname?: string;
  avatarId?: string;
  timeoutMs?: number;
};

export type SendControllerInputOptions = {
  controllerSessionId: string;
  input: JsonObject;
};

export type InvokeControllerActionOptions = {
  timeoutMs?: number;
  controllerSessionId: string;
  actionName: string;
  storeDomain: string;
  payload?: JsonObject;
};

export type DisconnectControllerOptions = {
  controllerSessionId: string;
};

export type ReadRuntimeSnapshotOptions = {
  controllerSessionId: string;
  storeDomains?: string[];
  requestSync?: boolean;
  timeoutMs?: number;
};

export type AirJamRuntimeStoreSnapshot = {
  storeDomain: string;
  data: JsonObject;
  updatedAt: string;
  revision: number;
};

export type AirJamVirtualControllerSessionSummary = {
  controllerSessionId: string;
  gameId: string | null;
  projectMode: AirJamProjectMode;
  mode: AirJamDevMode | null;
  topologyMode:
    | "standalone-dev"
    | "arcade-live"
    | "arcade-built"
    | "self-hosted-production"
    | null;
  secure: boolean;
  process: AirJamManagedDevProcess | null;
  roomId: string;
  /** The seat the room gave this phone. */
  controllerId: string;
  controllerJoinUrl: string;
  socketOrigin: string;
  connected: boolean;
  connectedAt: string;
  disconnectedAt: string | null;
  disconnectReason: string | null;
};

export type AirJamVirtualControllerSession =
  AirJamVirtualControllerSessionSummary & {
    welcome: JsonObject | null;
    controllerState: JsonObject | null;
    players: JsonObject[];
    storeSnapshots: AirJamRuntimeStoreSnapshot[];
    lastSignal: JsonObject | null;
    lastError: JsonObject | null;
    requestedStoreDomains: string[];
    missingStoreDomains: string[];
  };

export type SendControllerInputResult =
  AirJamVirtualControllerSessionSummary & {
    input: JsonObject;
    sentAt: string;
  };

export type InvokeControllerActionResult =
  AirJamVirtualControllerSessionSummary & {
    actionName: string;
    storeDomain: string;
    payload?: JsonObject;
    sentAt: string;
    acknowledgement: AirJamActionInvocationResult;
  };

export type DisconnectControllerResult = ControllerDisconnection & {
  disconnected: boolean;
  session: AirJamVirtualControllerSessionSummary;
};

export type AirJamRuntimeSnapshotInspection = AirJamVirtualControllerSession;

export type OpenGameSessionOptions = ConnectControllerOptions;

export type ReadGameSessionOptions = {
  cwd?: string;
  gameSessionId: string;
  timeoutMs?: number;
};

export type SendGameSessionInputOptions = {
  cwd?: string;
  gameSessionId: string;
  input: JsonObject;
};

export type InvokeGameSessionActionOptions = {
  cwd?: string;
  gameSessionId: string;
  actionId: string;
  payload?: unknown;
  timeoutMs?: number;
};

export type CaptureGameSessionVisualsOptions = {
  cwd?: string;
  gameSessionId: string;
  timeoutMs?: number;
};

export type CloseGameSessionOptions = {
  cwd?: string;
  gameSessionId: string;
};

export type AirJamGameSessionSummary = {
  ownerInstanceId: string;
  semanticAccess: "owned-host" | "delegated-host" | "participant-only";
  gameSessionId: string;
  cwd: string;
  gameId: string | null;
  controllerSessionId: string;
  projectMode: AirJamProjectMode;
  mode: AirJamDevMode | null;
  topologyMode:
    | "standalone-dev"
    | "arcade-live"
    | "arcade-built"
    | "self-hosted-production"
    | null;
  secure: boolean;
  process: AirJamManagedDevProcess | null;
  roomId: string;
  /** The seat the room gave this phone. */
  controllerId: string;
  controllerJoinUrl: string;
  socketOrigin: string;
  connected: boolean;
  connectedAt: string;
  disconnectedAt: string | null;
  disconnectReason: string | null;
  hasAgentContract: boolean;
  actions: AirJamGameSessionActionDescriptor[];
};

export type AirJamGameSessionInspection = AirJamGameSessionSummary & {
  runtimeSnapshot: AirJamRuntimeSnapshotInspection;
  gameSnapshot: AirJamGameSnapshotInspection | null;
};

export type SendGameSessionInputResult = AirJamGameSessionSummary & {
  input: JsonObject;
  sentAt: string;
};

export type InvokeGameSessionActionResult = AirJamGameSessionSummary & {
  actionId: string;
  lane: "player" | "host";
  invocation: InvokeGameActionResult;
};

export type AirJamGameSessionVisualCaptureResult = AirJamGameSessionSummary & {
  contract: "air-jam-game-session-visual-capture/v1";
  capturedAt: string;
  artifactDir: string;
  screenshots: Array<AirJamRuntimeOwnerScreenshot & { filePath: string }>;
};

export type CloseGameSessionResult = {
  closed: boolean;
  disconnection: Pick<DisconnectControllerResult, "release" | "leave">;
  session: AirJamGameSessionSummary;
};

export type AirJamVisualCaptureSummary = {
  gameId: string;
  mode: AirJamVisualArtifactMode;
  secure: boolean;
  capturedAt: string;
  scenarios: Array<{
    scenarioId: string;
    status: "captured" | "failed";
    screenshotCount: number;
    relativeDir: string;
  }>;
};

export type AirJamVisualCaptureInspection = {
  gameId: string;
  summaryPath: string;
  summary: AirJamVisualCaptureSummary;
};

export type AirJamPlatformMachineSessionStore = import("zod").infer<
  typeof import("./platform-auth.js").storedPlatformSessionSchema
>;

export type StartPlatformDeviceAuthorizationOptions = {
  platformUrl?: string;
  clientName?: string;
};

export type PollPlatformDeviceAuthorizationOptions = {
  platformUrl?: string;
  deviceCode: string;
};

export type LoginPlatformWithDeviceFlowOptions = {
  platformUrl?: string;
  clientName?: string;
  onPrompt?: (payload: {
    deviceCode: string;
    userCode: string;
    verificationUrl: string;
    verificationUriComplete: string;
    expiresAt: string;
    intervalSeconds: number;
  }) => void | Promise<void>;
};

export type GetPlatformMachineProfileOptions = {
  platformUrl?: string;
  token?: string;
};

export type LogoutPlatformMachineSessionOptions = {
  platformUrl?: string;
  token?: string;
};
