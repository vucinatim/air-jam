import {
  agentValuesToInputState,
  completeInputState,
  ControlSampler,
  createAgentInputSchema,
  createInputStateSchema,
  neutralInputValues,
  type AirJamButtonState,
  type AirJamInput,
  type AirJamInputState,
} from "@air-jam/engine/input";
import { z } from "zod";
import { emitAirJamDiagnostic } from "../diagnostics";
import { participantInputSchemaDescriptionSchema } from "../protocol/leased-control";

interface Seat {
  state: AirJamInputState;
  readonly sampler: ControlSampler;
  values: Record<string, unknown>;
  sampled: string | null;
}

/** One seat's controls changed between two steps. */
export interface AirJamInputChange {
  controllerId: string;
  input: AirJamInputState;
}

/**
 * The host's input lane. Sources (phones, agent leases, replays) report each
 * seat's controls at any time; once per simulation step the host samples
 * every seat, applies each control kind's meaning and hands the step those
 * values until the next one.
 */
export class HostInput {
  private readonly seats = new Map<string, Seat>();
  private readonly leases = new Map<
    string,
    { deadline: number; released: boolean }
  >();
  private readonly stateSchema: ReturnType<typeof createInputStateSchema>;
  private readonly agentSchema: ReturnType<typeof createAgentInputSchema>;
  private readonly neutral: Record<string, unknown>;
  private inputDescription:
    | z.infer<typeof participantInputSchemaDescriptionSchema>
    | undefined;

  constructor(
    /** The game's declared controls. */
    readonly declaration: AirJamInput,
    /** The host clock input leases expire on. */
    private readonly now: () => number,
  ) {
    this.stateSchema = createInputStateSchema(declaration);
    this.agentSchema = createAgentInputSchema(declaration);
    this.neutral = neutralInputValues(declaration);
  }

  /** A phone's controls; ignored while an agent lease owns the seat. */
  receive(controllerId: string, state: unknown): void {
    if (this.leases.has(controllerId)) return;
    const parsed = this.stateSchema.safeParse(state);
    if (!parsed.success) {
      emitAirJamDiagnostic({
        code: "AJ_INPUT_INVALID",
        severity: "warn",
        message: `Input from controller ${controllerId} does not match the declared controls.`,
        details: { controllerId, issueCount: parsed.error.issues.length },
      });
      return;
    }
    this.setState(
      controllerId,
      completeInputState(this.declaration, parsed.data as AirJamInputState),
    );
  }

  /** What the current step reads for a player; released and centred before any input. */
  read(controllerId: string): Record<string, unknown> {
    return this.seats.get(controllerId)?.values ?? this.neutral;
  }

  /**
   * Applies each control's meaning for the next step and returns the seats
   * whose source state changed since the previous step.
   */
  sample(): AirJamInputChange[] {
    const now = this.now();
    const changes: AirJamInputChange[] = [];
    for (const [controllerId, lease] of this.leases)
      if (!lease.released && now >= lease.deadline) this.release(controllerId);
    for (const [controllerId, seat] of this.seats) {
      seat.values = seat.sampler.sample(seat.state);
      const sampled = JSON.stringify(seat.state);
      if (sampled === seat.sampled) continue;
      seat.sampled = sampled;
      changes.push({ controllerId, input: seat.state });
    }
    return changes;
  }

  /** Lets go of everything the seat holds; its presses stay counted and a lease on it stays. */
  release(controllerId: string): void {
    const lease = this.leases.get(controllerId);
    if (lease) lease.released = true;
    const seat = this.seats.get(controllerId);
    if (seat) seat.state = this.letGo(seat.state);
  }

  /** Forgets a seat that left the room. */
  clearInput(controllerId: string): void {
    this.seats.delete(controllerId);
    this.leases.delete(controllerId);
  }

  get supportsLeasedInput(): boolean {
    return true;
  }

  describeInputSchema(): z.infer<
    typeof participantInputSchemaDescriptionSchema
  > {
    this.inputDescription ??= participantInputSchemaDescriptionSchema.parse({
      status: "available",
      // Zod attaches a non-enumerable Standard Schema validator; it is not wire data.
      schema: structuredClone(
        z.toJSONSchema(this.agentSchema, { io: "input" }),
      ),
    });
    return this.inputDescription;
  }

  /** An agent's controls for a seat it leases, held until `ttlMs` passes. */
  setLeasedInput(
    controllerId: string,
    values: Record<string, unknown>,
    ttlMs: number,
  ): boolean {
    const parsed = this.agentSchema.safeParse(values);
    if (!parsed.success) return false;
    const now = this.now();
    const lease = this.leases.get(controllerId);
    if (!lease || lease.released || now >= lease.deadline)
      this.release(controllerId);
    const previous =
      this.seats.get(controllerId)?.state ??
      completeInputState(this.declaration, {});
    this.leases.set(controllerId, { deadline: now + ttlMs, released: false });
    this.setState(controllerId, {
      ...this.letGo(previous),
      ...agentValuesToInputState(previous, parsed.data),
    });
    return true;
  }

  /** A seat whose agent acts without holding input stops taking phone input. */
  claimLeasedInput(controllerId: string): void {
    if (!this.leases.has(controllerId)) this.releaseLeasedInput(controllerId);
  }

  releaseLeasedInput(controllerId: string): void {
    this.leases.set(controllerId, { deadline: 0, released: true });
    this.release(controllerId);
  }

  clearLeasedInputs(): void {
    for (const controllerId of this.leases.keys())
      this.releaseLeasedInput(controllerId);
  }

  /** The same presses with every control released or centred. */
  private letGo(state: AirJamInputState): AirJamInputState {
    const released = completeInputState(this.declaration, {});
    for (const { kind, name } of Object.values(this.declaration))
      if (kind === "button")
        released[name] = {
          down: false,
          presses: (state[name] as AirJamButtonState).presses,
        };
    return released;
  }

  private setState(controllerId: string, state: AirJamInputState): void {
    const seat = this.seats.get(controllerId);
    if (seat) {
      seat.state = state;
      return;
    }
    this.seats.set(controllerId, {
      state,
      sampler: new ControlSampler(this.declaration),
      values: this.neutral,
      sampled: null,
    });
  }
}
