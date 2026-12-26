# Hosted Release Guide

Last updated: 2026-12-26
Status: current guide

Related docs:

1. [Framework paradigm](../framework-paradigm.md#runtime-and-hosted-policy-boundary)
2. [Capability inventory](../capability-inventory.md)

## Purpose

This guide explains the intended happy path for producing and publishing a
hosted release.

This repository owns the publishing clients and portable validation. The
managed service, account policy, processing workers and operational runbooks
belong to the private product. Hosting is optional for local game development.

## Happy Path

1. run local release doctor checks
2. validate the hosted release contract
3. bundle the release artifact
4. authenticate the machine workflow
5. submit the release draft
6. return after durable enqueue, or explicitly wait while checks complete
7. publish when the release is ready

## Canonical Local Commands

```bash
pnpm exec airjam release doctor
pnpm exec airjam release validate
pnpm exec airjam release bundle
```

## Canonical Hosted Operations

The machine release flow should support:

1. submit
2. upload an exact immutable generation
3. finalize an exact immutable generation
4. inspect
5. publish
6. list
7. archive

Those operations exist across CLI and MCP because the release pipeline is a
control-plane workflow, not just a local script.

Finalization means durable submission, not completion inside the HTTP request.
For one-shot CLI operation, use `airjam release submit --wait`; use `--publish`
to wait for the exact generation and publish only after it becomes ready.

## Failure Rule

Do not treat "artifact uploaded somewhere" as success.

A hosted release is only valid when:

1. the platform has a release record
2. the returned immutable generation is finalized
3. that exact generation remains the release candidate through validation
4. trusted checks for that generation have completed
5. the generation is explicitly promoted and the release is publishable

## Design Rule

If a workflow bypasses release state, trusted checks, or hosted authority, it
is outside the intended Air Jam hosted release model.

Retrying a submission creates a new generation. Tools must preserve the
generation ID returned with the upload target and must never reconstruct,
guess, or substitute another generation when finalizing. The CLI and MCP
submission workflows own this automatically.

If an all-in-one submission is interrupted after the draft exists, resume it
through the explicit machine boundary:

```bash
pnpm exec airjam release upload --release <release-id> --bundle <bundle.zip>
pnpm exec airjam release finalize --release <release-id> --generation <generation-id>
pnpm exec airjam release inspect --release <release-id>
```

The upload result prints the exact finalize command. MCP clients use the same
contract through `airjam.release_upload`, `airjam.release_finalize`, and
`airjam.release_inspect`.

Finalization returns the exact processing job. If a wait times out or the caller
disconnects, the job remains durable and inspectable; do not resubmit merely
because the client stopped waiting.

## Cancelled and lost calls

Every MCP release tool is an ordinary call; none needs task support. A client
that cancels a call, or gives up on it, hears nothing more about it. Many
clients give up by themselves after 60 seconds, which is shorter than most
waits for processing. For those, publish in three calls:

1. `airjam.release_submit` without `waitForProcessing` or `publish`
2. `airjam.release_inspect` until the release is `ready`
3. `airjam.release_publish`

If the build alone takes too long, call again with `skipBuild` once it has
ended; its output is still in `dist`.

What a cancel does depends on when it arrives:

- Before the publish request is sent, the work stops at its next step and
  nothing becomes public. A running build cannot be interrupted, so there the
  cancel takes effect when the build ends. A draft or generation that already
  exists on the platform stays.
- After the publish request is sent, it cannot be called back. It can still
  take effect, or the platform may refuse it. Only the release itself tells.

So after a cancelled or timed-out call, find the release with
`airjam.release_list`, look at it with `airjam.release_inspect`, and go on from
there instead of submitting again.

If the publish request was sent but its answer was lost, CLI and MCP both say
that the release may or may not be live, and name it. Inspect that release
before publishing again. The tools never archive a release to undo a publish:
archiving does not bring the previous release back, and it hides the game from
the public Arcade.

## Inspect and retire a release

`airjam release inspect --release <release-id>` and `airjam release list --game <slug-or-id>`
return the exact `playUrl`, including hidden live releases at `/play/<release-id>`.
A hidden live release also retains its host and controller links. Hidden means
unlisted, so keep its play link only with the intended audience.

```bash
pnpm exec airjam release archive --release <release-id>
```

Archiving uses the platform's existing ownership and lifecycle rules. The command
prints the updated release as JSON, including its play URL and archived status.
An archived release cannot be played; retaining its URL identifies the same release.
MCP clients use `airjam.release_archive` with `releaseId` and optional `platformUrl`.
`airjam.release_inspect` and `airjam.release_list` expose the same summaries.
