# Runtime Inspection Contract

Last updated: 2026-05-08  
Status: current contract

Related docs:

1. [../contracts/agent-session-contract.md](./agent-session-contract.md)
2. [../architecture/agent-tooling-architecture.md](../architecture/agent-tooling-architecture.md)
3. [../capability-inventory.md](../capability-inventory.md)

## Purpose

This document defines the contract for publishing and reading runtime inspection
state in Air Jam.

## Core Position

Runtime inspection is a first-class contract, not a debugging accident.

It exists so tools and agents can read authoritative runtime facts without
scraping arbitrary UI state.

## Contract Responsibilities

The runtime inspection contract should make these things readable:

1. room identity and state
2. player identity and connection state
3. host runtime state
4. controller runtime state
5. action metadata exposed by the runtime

## Boundary Rule

Runtime inspection is for reading and understanding runtime state.

It is not the same thing as:

1. semantic session control
2. platform release operations
3. low-level socket inspection

## Publication Rule

Host and controller runtimes should publish explicit inspection contracts rather
than expecting tools to infer state from component trees or debug globals.

## Design Rules

1. Keep inspection state typed and explicit.
2. Prefer semantic runtime facts over transport internals.
3. Keep reading surfaces machine-friendly and stable.
4. Do not collapse inspection and control into one muddy abstraction.

## Embedded stage pictures

`AIRJAM_STAGE_PICTURE` is the one picture-only window message an embedder uses to
ask a host or controller document for its stage. This read-only channel is available
in every embedded runtime topology, including `hosted-release`, independently of
the dev-only host and controller agent channels.

```ts
import { requestStagePicture } from "@air-jam/sdk/runtime-inspection";

const picture = await requestStagePicture(iframe.contentWindow, gameOrigin, {
  signal,
  timeoutMs: 12_000,
});
// captured: { status: "captured", image: Blob, width, height }
// unavailable: { status: "unavailable", reason, detail? }
```

The request is strictly `{ type: "AIRJAM_STAGE_PICTURE", requestId }`, where
`requestId` contains 1–128 characters. The response is strictly
`{ type: "AIRJAM_STAGE_PICTURE_RESULT", requestId, result }`. Captured results
contain a JPEG `Blob` and positive integer dimensions; unavailable reasons are
`unsupported`, `surface-unavailable`, `timeout` and `busy`, with optional detail
limited to 1024 characters. The `stagePictureRequestSchema`,
`stagePictureResultSchema`, `StagePictureRequest` and `StagePictureResult` exports
in `@air-jam/sdk/runtime-control` define this contract.

Documents accept requests only from the direct parent window and origin declared
by their runtime topology, and answer only that parent. A non-embedded document
publishes no listener. The parent helper generates a fresh request id, accepts only
the matching result from the target window and origin, and removes its listener
when settled. It returns `timeout` after 12 seconds by default; abort rejects with
the signal's reason and removes the listener and timer. A document runs one capture
at a time, immediately answers concurrent requests with `busy`, and aborts its
capture after ten seconds with `timeout`. A timed-out capture remains busy until
its work settles; a late result is discarded. Unmount aborts pending capture.

Hosts and controllers both picture their whole page as it looks, through the
shared HTML-in-Canvas stage: bounded to a 1280-pixel maximum edge and encoded
as JPEG at quality 0.8 in a short-lived blob worker, with the captured bitmap
closed. A game that keeps its main thread busy makes the document itself defer
canvas encoding by about a second; the worker encodes in tens of milliseconds.
A page whose policy forbids blob workers (`worker-src`) answers
`surface-unavailable` with that detail; Air Jam's hosted releases allow them. A
host never substitutes its game's render surface, so the picture keeps the
scores, overlays and layout around it; host-agent observation's `includeImage`
behavior is unchanged. Hosts draw through the stage automatically wherever the
browser supports it. A preview controller, one launched with a preview parent,
opts into this stage when its embedding page sets `aj_stage_capture=1` (the
`AIR_JAM_STAGE_CAPTURE_QUERY_PARAM` export in `@air-jam/sdk/runtime-inspection`);
`buildPreviewControllerUrl({ capture: true })` sets it. Real phones, controllers
without this exact opt-in, and browsers without stage capture support retain
their original DOM tree, because drawing through the stage slows every tap. A missing stage reports `unsupported` explicitly; thrown errors retain
their message as bounded detail.

## Timeline and controller press

The host-agent `timeline-read` request reads this simulation load's room facts,
declared `AirJamSimulation.moment(event)` lines and five-second real host fps/speed
windows. It changes no room or replay state. Host-agent `observe` still returns its
optional image within the observation result.

The dev controller-agent channel accepts only `operation: "press"` with normalized
screen coordinates for tap/hold, or text for the focused editable field. Its optional
`press` result reports the target or a miss alongside a capture bitmap; a hold
captures while down and releases even on failure. Only the configured preview
parent and matching room and controller identity may request it, with the existing
busy and ten-second deadline. Standalone `operation: "capture"` is removed; embedders
use the stage-picture channel for pictures. Studio owns phone selection, requestId
idempotency and its `studio_press_phone` MCP adapter.

The Arcade shell's `airJamArcadePlatformActions.reportPicture`
(`airjam.arcade.report_picture`) command lets a phone ask the Arcade screen to
upload its picture for the phone's bug report under the supplied key. The exported
`arcadeReportPicturePayloadSchema` in `@air-jam/sdk/protocol` accepts strictly
`{ key }`, with 22–64 characters from `A–Z`, `a–z`, `0–9`, `_` and `-`. This is an
Arcade shell command on its own surface, not a game-frame command.
