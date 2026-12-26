import type { RoomCloseReason } from "@air-jam/sdk/room-protocol";
import { createRoomKey } from "@air-jam/sdk/room-session";
import { availableParallelism } from "node:os";
import {
  ConnectionPacer,
  Device,
  Fleet,
  isOpen,
  ScenarioFailure,
} from "./rooms-check-fleet.js";
import {
  DEFAULT_ROOMS_CHECK_SCENARIOS,
  sharedNow,
  summarizeHistogram,
  summarizeLatency,
  type Admission,
  type LoadReady,
  type LoadResult,
  type RoomsCheckReport,
  type RoomsCheckScenario,
  type RoomsCheckScenarioResult,
} from "./rooms-check-protocol.js";

export {
  DEFAULT_ROOMS_CHECK_SCENARIOS,
  describeLinkProblem,
  ROOMS_CHECK_SCENARIOS,
  type ConnectionProblem,
  type LatencySummary,
  type LinkProblem,
  type RoomsCheckReport,
  type RoomsCheckScenario,
  type RoomsCheckScenarioResult,
} from "./rooms-check-protocol.js";

export interface RoomsCheckLoadOptions {
  readonly rooms?: number;
  readonly phonesPerRoom?: number;
  readonly durationMs?: number;
  /** Processes the rooms are spread over; each runs whole rooms on one clock. */
  readonly workers?: number;
}

export interface RoomsCheckOptions {
  /** The rooms origin, such as `wss://rooms.example.com` or `http://localhost:4000`. */
  readonly url: string;
  /** The page origin every connection names in its Origin header, for a gate that checks it. */
  readonly origin?: string;
  /**
   * A shell command printing one host credential, run for every host that
   * opens a room, since a hosted grant is spent once; a host resuming its
   * room runs none.
   */
  readonly hostCredentialCommand?: string;
  /** At most this many connection opens in any minute, across every device; unpaced when omitted. */
  readonly connectionsPerMinute?: number;
  readonly scenarios?: readonly RoomsCheckScenario[];
  /** A lock shorter than any server's liveness window, which must not cost the seat. */
  readonly briefFreezeMs?: number;
  /** How long a phone's network stalls while its player keeps pressing. */
  readonly stallMs?: number;
  /** How long the background-host room sits idle. */
  readonly idleMs?: number;
  readonly crowdDurationMs?: number;
  readonly load?: RoomsCheckLoadOptions;
  readonly onResult?: (result: RoomsCheckScenarioResult) => void;
}

const PRESS_COUNTER_SIZE = 128;
const OPEN_DEADLINE_MS = 15_000;
/** Long enough for any connection to get its grant, however slowly the check paces opens. */
const GRANT_DEADLINE_MS = 30 * 60_000;
/** A load worker's settle, comparison and report after its window ends. */
const SETTLE_DEADLINE_MS = 30_000;
/** How far ahead the shared load window opens, so every worker has it before it starts. */
const MEASURE_LEAD_MS = 2_000;
/** Bytes of TLS, WebSocket and TCP/IP framing around each message, as the hosting plan measured. */
const WIRE_FRAMING_BYTES = 78;
const HOUR_MS = 3_600_000;

interface Phone {
  readonly device: Device;
  readonly key: string;
  readonly seat: string;
  readonly instance: string;
}

interface OpenRoom {
  readonly host: Device;
  readonly hostKey: string;
  readonly code: string;
  readonly instance: string;
  readonly hostGraceMs: number;
  readonly openMs: number;
  readonly phones: Phone[];
  readonly joinMs: number[];
}

/** When the device's first connection began opening, after its process started and its grant came. */
const dialed = (device: Device) =>
  device.until(
    (event) => (event.type === "dialing" ? event.at : undefined),
    "dialing",
    GRANT_DEADLINE_MS,
  );

/** The room's first answer to the device: open, or closed for good. */
const firstAnswer = async (device: Device, what: string) => {
  const dialedAt = await dialed(device);
  const outcome = await device.until(
    (event) =>
      event.type === "status" &&
      (event.status.phase === "open" || event.status.phase === "closed")
        ? event
        : undefined,
    what,
    OPEN_DEADLINE_MS,
  );
  return { outcome, dialedAt };
};

/** The device's first open status, counted from when it dialed; a session the room ends for good fails it at once. */
const firstOpen = async (device: Device, what: string) => {
  const { outcome, dialedAt } = await firstAnswer(device, what);
  if (outcome.status.phase === "closed")
    throw new ScenarioFailure(
      `${device.name}: ${what} ended with the room closing it as ${outcome.status.reason}.`,
    );
  return { opened: outcome, openMs: outcome.at - dialedAt };
};

const field = <Value>(value: Value | undefined, what: string): Value => {
  if (value === undefined)
    throw new ScenarioFailure(`The room did not report its ${what}.`);
  return value;
};

const joinPhone = async (
  fleet: Fleet,
  name: string,
  room: { code: string },
  options: { key?: string; instance?: string; inputsPerSecond: number },
): Promise<Phone & { joinMs: number }> => {
  const device = fleet.device(name);
  const key = options.key ?? createRoomKey();
  device.send({
    type: "phone",
    link: fleet.link,
    key,
    code: room.code,
    instance: options.instance,
    inputsPerSecond: options.inputsPerSecond,
  });
  const { opened, openMs } = await firstOpen(device, "joining");
  return {
    device,
    key,
    seat: field(opened.seat, "seat"),
    instance: field(opened.instance, "instance"),
    joinMs: openMs,
  };
};

const openRoom = async (
  fleet: Fleet,
  options: {
    phones: number;
    /** Players the game takes; as many as there are phones, and at least two, when omitted. */
    seats?: number;
    hands?: boolean;
    inputsPerSecond?: number;
    statesPerSecond?: number;
    hostHeartbeat?: boolean;
  },
): Promise<OpenRoom> => {
  const host = fleet.device("host");
  const hostKey = createRoomKey();
  host.send({
    type: "host",
    link: fleet.link,
    credentialCommand: fleet.hostCredentialCommand,
    key: hostKey,
    seats: options.seats ?? Math.max(options.phones, 2),
    statesPerSecond: options.statesPerSecond ?? 0,
    heartbeat: options.hostHeartbeat ?? true,
    hands: options.hands,
  });
  const { opened, openMs } = await firstOpen(host, "opening the room");
  const code = field(opened.code, "code");
  const joined = await Promise.all(
    Array.from({ length: options.phones }, (_, index) =>
      joinPhone(
        fleet,
        `phone ${index + 1}`,
        { code },
        {
          inputsPerSecond: options.inputsPerSecond ?? 30,
        },
      ),
    ),
  );
  return {
    host,
    hostKey,
    code,
    instance: field(opened.instance, "instance"),
    hostGraceMs: field(opened.hostGraceMs, "host grace"),
    openMs,
    phones: joined,
    joinMs: joined.map((phone) => phone.joinMs),
  };
};

/** Fails unless the room closed the device for exactly this reason. */
const requireRefusal = async (
  device: Device,
  reason: RoomCloseReason,
  letIn: string,
) => {
  const { status } = (await firstAnswer(device, "an answer")).outcome;
  if (status.phase === "open") throw new ScenarioFailure(letIn);
  if (status.reason !== reason)
    throw new ScenarioFailure(
      `${device.name} was closed as ${status.reason}, not ${reason}.`,
    );
};

const wait = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

const sameCount = (left: number, right: number) =>
  left % PRESS_COUNTER_SIZE === right % PRESS_COUNTER_SIZE;

/** How long presses and state may still arrive after a scenario's window closes. */
const DRAIN_DEADLINE_MS = 15_000;

/** Waits until `settled` holds or the drain deadline passes, and returns its last answer. */
const drain = async <Outcome>(
  read: () => Outcome,
  settled: (outcome: Outcome) => boolean,
) => {
  const deadline = Date.now() + DRAIN_DEADLINE_MS;
  let outcome = read();
  while (!settled(outcome) && Date.now() < deadline) {
    await wait(50);
    outcome = read();
  }
  return outcome;
};

/**
 * Tap-to-host times for presses made between `from` and `to`. A host counts
 * presses from the first state it saw, so counts are matched within the
 * counter's wrap, in order; a press still travelling when the window closes
 * counts by its latency, and only one that never arrives is lost.
 */
const measureInput = async (
  host: Device,
  phones: readonly Phone[],
  from: number,
  to: number,
) => {
  const match = () => {
    const latencies: number[] = [];
    let pressed = 0;
    let lost = 0;
    for (const phone of phones) {
      const received = host
        .since("received", from)
        .filter((event) => event.seat === phone.seat);
      let next = 0;
      for (const press of phone.device.since("pressed", from, to)) {
        pressed += 1;
        const index = received.findIndex(
          (event, position) =>
            position >= next &&
            event.at >= press.at &&
            sameCount(event.presses, press.presses),
        );
        const arrival = received[index];
        if (!arrival) {
          lost += 1;
          continue;
        }
        latencies.push(arrival.at - press.at);
        next = index + 1;
      }
    }
    return { pressed, lost, latencies };
  };
  const { pressed, lost, latencies } = await drain(
    match,
    (outcome) => outcome.lost === 0,
  );
  return { pressed, lost, latency: summarizeLatency(latencies) };
};

/** Latency of every state the host published inside the window, however late it arrived. */
const measureState = (
  host: Device,
  phones: readonly Phone[],
  from: number,
  to: number,
) => {
  const published = new Map(
    host.since("published", from, to).map((event) => [event.tick, event.at]),
  );
  return summarizeLatency(
    phones.flatMap((phone) =>
      phone.device.since("state", from).flatMap((event) => {
        const at = published.get(event.tick);
        return at === undefined ? [] : [event.at - at];
      }),
    ),
  );
};

/**
 * Fails unless every phone saw the match facts of the last tick the host
 * published before `to`, as each player's screen must; state still
 * travelling when the window closes may arrive.
 */
const requireState = async (
  host: Device,
  phones: readonly Phone[],
  from: number,
  to: number,
) => {
  const settled = host
    .since("published", from)
    .filter((event) => event.at <= to)
    .at(-1);
  if (!settled) throw new ScenarioFailure("The host published no state.");
  const behind = await drain(
    () =>
      phones.filter(
        (phone) =>
          !phone.device
            .since("state", from)
            .some((event) => event.tick >= settled.tick),
      ).length,
    (count) => count === 0,
  );
  if (behind > 0)
    throw new ScenarioFailure(
      `${behind} of ${phones.length} phones never saw the host's state.`,
    );
};

const firstInputAfter = (host: Device, seat: string | null, after: number) =>
  host.until(
    (event) =>
      event.type === "received" && (seat === null || event.seat === seat)
        ? event.at
        : undefined,
    "an input arriving",
    OPEN_DEADLINE_MS,
    after,
  );

/** Resolves once the phone holds state the host published after `from`, so the room has read everything sent before it. */
const stateAfter = async (host: Device, phone: Device, from: number) => {
  const tick = await host.until(
    (event) => (event.type === "published" ? event.tick : undefined),
    "publishing",
    OPEN_DEADLINE_MS,
    from,
  );
  return phone.until(
    (event) =>
      event.type === "state" && event.tick >= tick ? event : undefined,
    "seeing the host's state",
    OPEN_DEADLINE_MS,
    from,
  );
};

/** Locks the room or opens it again, and waits until the room has read it. */
const setLock = async (host: Device, witness: Device, locked: boolean) => {
  const askedAt = sharedNow();
  host.send({ type: "lock", locked });
  const at = await host.until(
    (event) => (event.type === "lock" ? event.at : undefined),
    "asking for the lock",
    OPEN_DEADLINE_MS,
    askedAt,
  );
  await stateAfter(host, witness, at);
};

const seatDropped = (host: Device, seat: string, from: number) =>
  host
    .since("seats", from)
    .some((event) =>
      event.seats.some((view) => view.id === seat && !view.connected),
    );

type ScenarioContext = {
  readonly fleet: Fleet;
  readonly options: Required<
    Pick<
      RoomsCheckOptions,
      "briefFreezeMs" | "stallMs" | "idleMs" | "crowdDurationMs"
    >
  > & {
    readonly load: Required<RoomsCheckLoadOptions>;
  };
};

type Scenario = (context: ScenarioContext) => Promise<Record<string, unknown>>;

const scenarios: Record<RoomsCheckScenario, Scenario> = {
  /** The smallest room: a host and one phone, input one way and state the other. */
  join: async ({ fleet }) => {
    const room = await openRoom(fleet, { phones: 1, statesPerSecond: 20 });
    const from = sharedNow();
    await wait(2_000);
    const to = sharedNow();
    const input = await measureInput(room.host, room.phones, from, to);
    if (input.pressed === 0 || input.lost > 0)
      throw new ScenarioFailure(
        `${input.lost} of ${input.pressed} presses never reached the host.`,
      );
    await requireState(room.host, room.phones, from, to);
    return {
      roomOpenMs: room.openMs,
      phoneJoinMs: room.joinMs[0],
      input: input.latency,
      state: measureState(room.host, room.phones, from, to),
    };
  },

  /** A phone locked for a moment keeps its seat and its link. */
  "phone-brief-freeze": async ({ fleet, options }) => {
    const room = await openRoom(fleet, { phones: 1 });
    const [phone] = room.phones;
    if (!phone) throw new ScenarioFailure("No phone joined.");
    const frozenAt = sharedNow();
    phone.device.freeze();
    await wait(options.briefFreezeMs);
    const thawedAt = sharedNow();
    phone.device.thaw();
    const arrived = await firstInputAfter(room.host, phone.seat, thawedAt);
    if (seatDropped(room.host, phone.seat, frozenAt))
      throw new ScenarioFailure(
        `The host saw the seat drop during a ${options.briefFreezeMs} ms lock.`,
      );
    return {
      freezeMs: options.briefFreezeMs,
      thawToInputMs: arrived - thawedAt,
    };
  },

  /** A phone locked past the server's liveness window gets its seat back on waking. */
  "phone-long-freeze": async ({ fleet }) => {
    const room = await openRoom(fleet, { phones: 1 });
    const [phone] = room.phones;
    if (!phone) throw new ScenarioFailure("No phone joined.");
    const frozenAt = sharedNow();
    phone.device.freeze();
    const droppedAt = await room.host.until(
      (event) =>
        event.type === "seats" &&
        event.seats.some((view) => view.id === phone.seat && !view.connected)
          ? event.at
          : undefined,
      "the server noticing the silent phone",
      120_000,
      frozenAt,
    );
    const thawedAt = sharedNow();
    phone.device.thaw();
    const reopened = await phone.device.until(
      (event) => (isOpen(event) ? event : undefined),
      "rejoining",
      OPEN_DEADLINE_MS,
      thawedAt,
    );
    if (reopened.seat !== phone.seat)
      throw new ScenarioFailure(
        `The phone came back as ${reopened.seat}, not ${phone.seat}.`,
      );
    const arrived = await firstInputAfter(room.host, phone.seat, thawedAt);
    return {
      silenceNoticedMs: droppedAt - frozenAt,
      thawToRejoinMs: reopened.at - thawedAt,
      thawToInputMs: arrived - thawedAt,
    };
  },

  /** Wi-Fi to cellular: a new link with the key takes the seat at once; the dead one stays out. */
  "network-switch": async ({ fleet }) => {
    const room = await openRoom(fleet, { phones: 1 });
    const [wifi] = room.phones;
    if (!wifi) throw new ScenarioFailure("No phone joined.");
    wifi.device.freeze();
    const cellular = await joinPhone(fleet, "phone on cellular", room, {
      key: wifi.key,
      instance: wifi.instance,
      inputsPerSecond: 30,
    });
    if (cellular.seat !== wifi.seat)
      throw new ScenarioFailure(
        `The new link took ${cellular.seat}, not ${wifi.seat}.`,
      );
    const takenAt = sharedNow();
    wifi.device.thaw();
    await wifi.device.until(
      (event) =>
        event.type === "status" &&
        event.status.phase === "closed" &&
        event.status.reason === "replaced"
          ? true
          : undefined,
      "the old link stopping as replaced",
      OPEN_DEADLINE_MS,
      takenAt,
    );
    await wait(2_000);
    if (seatDropped(room.host, wifi.seat, takenAt))
      throw new ScenarioFailure("The seat changed hands back and forth.");
    await firstInputAfter(room.host, wifi.seat, sharedNow() - 1_000);
    return { takeoverMs: cellular.joinMs };
  },

  /**
   * A phone's network stalls while its player keeps pressing; when it
   * returns, the backlog arrives in one burst. The phone keeps its link and
   * seat, and its input flows again.
   */
  "network-stall": async ({ fleet, options }) => {
    const room = await openRoom(fleet, { phones: 1, inputsPerSecond: 60 });
    const [phone] = room.phones;
    if (!phone) throw new ScenarioFailure("No phone joined.");
    const stalledAt = sharedNow();
    phone.device.send({ type: "network", stalled: true });
    await wait(options.stallMs);
    const resumedAt = sharedNow();
    phone.device.send({ type: "network", stalled: false });
    const arrived = await firstInputAfter(room.host, phone.seat, resumedAt);
    await wait(3_000);
    const lostLink = phone.device
      .since("status", stalledAt)
      .find((event) => event.status.phase !== "open");
    if (lostLink)
      throw new ScenarioFailure(
        `The phone went ${lostLink.status.phase}${lostLink.status.reason ? ` (${lostLink.status.reason})` : ""} after a ${options.stallMs} ms stall.`,
      );
    if (seatDropped(room.host, phone.seat, stalledAt))
      throw new ScenarioFailure("The host saw the seat drop during the stall.");
    const input = await measureInput(
      room.host,
      [phone],
      resumedAt + 1_500,
      sharedNow(),
    );
    if (input.pressed === 0 || input.lost > 0)
      throw new ScenarioFailure(
        `${input.lost} of ${input.pressed} presses after the stall never reached the host.`,
      );
    return {
      stallMs: options.stallMs,
      resumeToInputMs: arrived - resumedAt,
      inputAfter: input.latency,
    };
  },

  /** Two tabs join with one key at once: one seat, and the older tab stops. */
  "duplicate-join": async ({ fleet }) => {
    const room = await openRoom(fleet, { phones: 0 });
    const key = createRoomKey();
    const tabs = ["tab 1", "tab 2"].map((name) => {
      const device = fleet.device(name);
      device.send({
        type: "phone",
        link: fleet.link,
        key,
        code: room.code,
        inputsPerSecond: 0,
      });
      return device;
    });
    await Promise.all(tabs.map(dialed));
    const outcomes = await Promise.all(
      tabs.map((tab) =>
        tab
          .until(
            (event) =>
              event.type === "status" && event.status.phase === "closed"
                ? (event.status.reason ?? "closed")
                : undefined,
            "one tab replacing the other",
            3_000,
          )
          .catch(() => "open"),
      ),
    );
    const seats = room.host.since("seats").at(-1)?.seats ?? [];
    if (
      outcomes.filter((outcome) => outcome === "open").length !== 1 ||
      !outcomes.includes("replaced")
    )
      throw new ScenarioFailure(`The tabs ended ${outcomes.join(" and ")}.`);
    if (seats.length !== 1 || !seats[0]?.connected)
      throw new ScenarioFailure(`The host saw ${seats.length} seats.`);
    return { seats: seats.length };
  },

  /** Every phone knows its room's code and instance; without the host's key they must not make it the screen. */
  "wrong-host-key": async ({ fleet }) => {
    const room = await openRoom(fleet, { phones: 1 });
    const claim = (name: string, key: string) => {
      const device = fleet.device(name);
      device.send({
        type: "host",
        link: fleet.link,
        key,
        code: room.code,
        instance: room.instance,
        seats: 2,
        statesPerSecond: 0,
        heartbeat: true,
      });
      return device;
    };
    const triedAt = sharedNow();
    await requireRefusal(
      claim("host with a wrong key", createRoomKey()),
      "unauthorised",
      "A host with a wrong key took the room.",
    );
    await firstInputAfter(room.host, null, sharedNow());
    if (
      room.host
        .since("status", triedAt)
        .some((event) => event.status.phase !== "open")
    )
      throw new ScenarioFailure("The wrong key cost the real host its link.");
    // The same claim with the right key must succeed, or something else than the key was refused.
    await firstOpen(
      claim("host with the right key", room.hostKey),
      "taking back the room with the right key",
    );
    return {};
  },

  /** A locked room refuses new players and still takes back its own. */
  "locked-room": async ({ fleet }) => {
    const room = await openRoom(fleet, {
      phones: 2,
      seats: 4,
      statesPerSecond: 20,
    });
    const [witness, leaver] = room.phones;
    if (!witness || !leaver) throw new ScenarioFailure("No phones joined.");
    const join = (name: string) => {
      const device = fleet.device(name);
      device.send({
        type: "phone",
        link: fleet.link,
        key: createRoomKey(),
        code: room.code,
        inputsPerSecond: 0,
      });
      return device;
    };
    await setLock(room.host, witness.device, true);
    await requireRefusal(
      join("new phone"),
      "locked",
      "A new phone joined a locked room.",
    );
    leaver.device.kill();
    const returned = await joinPhone(fleet, "returning phone", room, {
      key: leaver.key,
      instance: leaver.instance,
      inputsPerSecond: 0,
    });
    if (returned.seat !== leaver.seat)
      throw new ScenarioFailure(
        `The returning phone took ${returned.seat}, not ${leaver.seat}.`,
      );
    await setLock(room.host, witness.device, false);
    await firstOpen(join("phone after the lock"), "joining the opened room");
    return {};
  },

  /** Each phone sees its own private entry and nobody else's, in patches and in what a late phone is served. */
  "private-state": async ({ fleet }) => {
    const room = await openRoom(fleet, {
      phones: 2,
      seats: 3,
      statesPerSecond: 20,
      hands: true,
    });
    const requireOwnHand = (
      { device, seat }: Phone,
      last: { tick: number; hands?: Record<string, string> },
    ) => {
      const others = device
        .since("state")
        .flatMap(({ hands }) => Object.keys(hands ?? {}))
        .find((owner) => owner !== seat);
      if (others !== undefined)
        throw new ScenarioFailure(
          `${device.name} in seat ${seat} was sent the private entry of ${others}.`,
        );
      if (last.hands?.[seat] !== `${seat} holds ${last.tick}`)
        throw new ScenarioFailure(
          `${device.name} did not get its own private entry.`,
        );
    };
    const seen = (phone: Phone) =>
      phone.device.until(
        (event) => (event.type === "state" ? event : undefined),
        "seeing the published state",
        OPEN_DEADLINE_MS,
      );
    await Promise.all(room.phones.map(seen));
    // While the host is frozen nothing new is published, so only the welcome can bring state.
    room.host.freeze();
    const late = await joinPhone(fleet, "late phone", room, {
      inputsPerSecond: 0,
    });
    requireOwnHand(late, await seen(late));
    room.host.thaw();
    const from = sharedNow();
    await Promise.all(
      [...room.phones, late].map(async (phone) =>
        requireOwnHand(phone, await stateAfter(room.host, phone.device, from)),
      ),
    );
    return {};
  },

  /** A host that reloads within its grace gets its room, seats and input back. */
  "host-reload": async ({ fleet }) => {
    const room = await openRoom(fleet, { phones: 2 });
    const killedAt = sharedNow();
    room.host.kill();
    await Promise.all(
      room.phones.map((phone) =>
        phone.device.until(
          (event) =>
            event.type === "host" && !event.present ? true : undefined,
          "seeing the screen go away",
          OPEN_DEADLINE_MS,
          killedAt,
        ),
      ),
    );
    const reloaded = fleet.device("reloaded host");
    reloaded.send({
      type: "host",
      link: fleet.link,
      credentialCommand: fleet.hostCredentialCommand,
      key: room.hostKey,
      code: room.code,
      instance: room.instance,
      seats: 2,
      statesPerSecond: 0,
      heartbeat: true,
    });
    const { opened } = await firstOpen(reloaded, "reclaiming the room");
    if (opened.code !== room.code)
      throw new ScenarioFailure(`The host came back to ${opened.code}.`);
    const seats = await reloaded.until(
      (event) => (event.type === "seats" ? event.seats : undefined),
      "seeing the seats",
      OPEN_DEADLINE_MS,
    );
    if (seats.length !== 2)
      throw new ScenarioFailure(
        `The reloaded host found ${seats.length} seats.`,
      );
    const arrived = await firstInputAfter(reloaded, null, opened.at);
    return {
      killToReclaimMs: opened.at - killedAt,
      killToInputMs: arrived - killedAt,
    };
  },

  /** A host gone past its grace ends the room, and its phones stop for good. */
  "host-gone": async ({ fleet }) => {
    const room = await openRoom(fleet, { phones: 1 });
    const [phone] = room.phones;
    if (!phone) throw new ScenarioFailure("No phone joined.");
    const killedAt = sharedNow();
    room.host.kill();
    const closedAt = await phone.device.until(
      (event) =>
        event.type === "status" &&
        event.status.phase === "closed" &&
        event.status.reason === "closed"
          ? event.at
          : undefined,
      "the room closing",
      room.hostGraceMs + OPEN_DEADLINE_MS,
      killedAt,
    );
    return {
      hostGraceMs: room.hostGraceMs,
      killToClosedMs: closedAt - killedAt,
    };
  },

  /** A hidden host tab sends no pings of its own; the server's keep it, idle or not. */
  "background-host": async ({ fleet, options }) => {
    const room = await openRoom(fleet, {
      phones: 1,
      inputsPerSecond: 0,
      hostHeartbeat: false,
    });
    const [phone] = room.phones;
    if (!phone) throw new ScenarioFailure("No phone joined.");
    const idleFrom = sharedNow();
    await wait(options.idleMs);
    const tappedAt = sharedNow();
    phone.device.send({ type: "press" });
    const arrived = await firstInputAfter(room.host, phone.seat, tappedAt);
    const away = phone.device
      .since("host", idleFrom)
      .some((event) => !event.present);
    if (away) throw new ScenarioFailure("The idle host was dropped.");
    return { idleMs: options.idleMs, tapToHostMs: arrived - tappedAt };
  },

  /** Sixteen phones at 30 Hz and a host publishing at 20 Hz. */
  crowd: async ({ fleet, options }) => {
    const room = await openRoom(fleet, { phones: 16, statesPerSecond: 20 });
    const from = sharedNow();
    await wait(options.crowdDurationMs);
    const to = sharedNow();
    const input = await measureInput(room.host, room.phones, from, to);
    if (input.lost > 0)
      throw new ScenarioFailure(
        `${input.lost} of ${input.pressed} presses never reached the host.`,
      );
    await requireState(room.host, room.phones, from, to);
    return {
      phoneJoinMs: summarizeLatency(room.joinMs),
      input: input.latency,
      state: measureState(room.host, room.phones, from, to),
    };
  },

  /**
   * Many rooms at once: the numbers a hosting decision needs. Every worker
   * opens its rooms first; the measured window starts once all have, so it
   * is time with every admitted room and phone active together. Hosts the
   * server queues or turns away are counted, not failed: a deliberate answer
   * above the cap is the behaviour under check. Silence fails, and so does an
   * admitted room or phone that is not open throughout the whole window.
   */
  load: async ({ fleet, options }) => {
    const { rooms, phonesPerRoom, durationMs, workers } = options.load;
    const shares = Array.from(
      { length: workers },
      (_, index) =>
        Math.floor(rooms / workers) + (index < rooms % workers ? 1 : 0),
    ).filter((share) => share > 0);
    const loadWorkers = shares.map((share, index) => {
      const worker = fleet.device(`load worker ${index + 1}`);
      worker.send({
        type: "load",
        link: fleet.link,
        credentialCommand: fleet.hostCredentialCommand,
        rooms: share,
        phonesPerRoom,
        inputsPerSecond: 30,
        statesPerSecond: 20,
      });
      return worker;
    });
    const ready = await Promise.all(
      loadWorkers.map((worker) =>
        worker.until(
          (event) => (event.type === "ready" ? event.ready : undefined),
          "opening its rooms",
          GRANT_DEADLINE_MS,
        ),
      ),
    );
    const from = sharedNow() + MEASURE_LEAD_MS;
    for (const worker of loadWorkers)
      worker.send({ type: "measure", from, until: from + durationMs });
    const results = await Promise.all(
      loadWorkers.map((worker) =>
        worker.until(
          (event) => (event.type === "load" ? event.result : undefined),
          "measuring its rooms",
          durationMs + SETTLE_DEADLINE_MS,
        ),
      ),
    );
    return summarizeLoad(ready, results, { rooms, phonesPerRoom, durationMs });
  },
};

const sum = <Item>(items: readonly Item[], value: (item: Item) => number) =>
  items.reduce((total, item) => total + value(item), 0);

const summarizeLoad = (
  ready: readonly LoadReady[],
  results: readonly LoadResult[],
  {
    rooms,
    phonesPerRoom,
    durationMs,
  }: { rooms: number; phonesPerRoom: number; durationMs: number },
) => {
  const admissions = ready.flatMap((worker) => worker.admissions);
  const answered = (outcome: Admission["outcome"]) =>
    admissions.filter((admission) => admission.outcome === outcome).length;
  const refused: Record<string, number> = {};
  for (const admission of admissions)
    if (admission.outcome === "refused") {
      const reason = admission.reason ?? "no reason";
      refused[reason] = (refused[reason] ?? 0) + 1;
    }
  const roomsOpened = answered("opened");
  const unanswered = answered("unanswered");
  const phonesJoined = sum(ready, (worker) => worker.phonesJoined);
  const minuteCount = Math.max(
    0,
    ...results.map(({ minutes }) => minutes.length),
  );
  const minutes = Array.from({ length: minuteCount }, (_, index) => {
    const parts = results.flatMap(({ minutes }) => minutes[index] ?? []);
    return {
      input: parts.flatMap((part) => part.input),
      state: parts.flatMap((part) => part.state),
      pressesSent: sum(parts, (part) => part.pressesSent),
      pressesLost: sum(parts, (part) => part.pressesLost),
    };
  });
  const pressesSent = sum(minutes, (minute) => minute.pressesSent);
  const pressesLost = sum(minutes, (minute) => minute.pressesLost);
  const phonesWithoutState = sum(
    results,
    (result) => result.phonesWithoutState,
  );
  // Every worker measured inside this window: the time all were active together.
  const heldFrom = Math.max(...results.map((result) => result.measuredFrom));
  const heldTo = Math.min(...results.map((result) => result.measuredTo));
  const heldMs = Math.max(0, heldTo - heldFrom);
  const interruptions = sum(results, (result) => result.interruptions);
  const traffic = {
    messagesIn: sum(results, (result) => result.traffic.messagesIn),
    messagesOut: sum(results, (result) => result.traffic.messagesOut),
    bytesOut: sum(results, (result) => result.traffic.bytesOut),
  };
  const roomHours = (roomsOpened * heldMs) / HOUR_MS;
  const perRoomHour = (value: number) =>
    roomHours === 0 ? null : Math.round(value / roomHours);
  const summary = {
    attempted: { rooms, phonesPerRoom },
    admission: {
      opened: roomsOpened,
      queued: answered("queued"),
      refused,
      unanswered,
    },
    rooms: roomsOpened,
    phones: phonesJoined,
    window: {
      requestedMs: durationMs,
      heldMs,
      interruptions,
    },
    roomOpen: summarizeLatency(ready.flatMap((worker) => worker.roomOpenMs)),
    phoneJoin: summarizeLatency(ready.flatMap((worker) => worker.phoneJoinMs)),
    input: summarizeHistogram(minutes.flatMap((minute) => minute.input)),
    pressesSent,
    pressesLost,
    state: summarizeHistogram(minutes.flatMap((minute) => minute.state)),
    byMinute: minutes.map((minute) => ({
      input: summarizeHistogram(minute.input),
      state: summarizeHistogram(minute.state),
      pressesSent: minute.pressesSent,
      pressesLost: minute.pressesLost,
    })),
    perRoomHour: {
      messagesIn: perRoomHour(traffic.messagesIn),
      messagesOut: perRoomHour(traffic.messagesOut),
      payloadBytesOut: perRoomHour(traffic.bytesOut),
      wireBytesOutWithTls: perRoomHour(
        traffic.bytesOut + WIRE_FRAMING_BYTES * traffic.messagesOut,
      ),
    },
    /** The load workers' CPU over the window, to tell the rooms' latency from the client's. */
    clientCpuMs: Math.round(sum(results, (result) => result.cpuMs)),
    phonesWithoutState,
  };
  if (
    roomsOpened === 0 ||
    unanswered > 0 ||
    phonesJoined < roomsOpened * phonesPerRoom ||
    heldMs < durationMs ||
    interruptions > 0 ||
    pressesLost > 0 ||
    phonesWithoutState > 0
  )
    throw new ScenarioFailure(
      `${roomsOpened} of ${rooms} rooms opened and ${unanswered} hosts had no answer, ${phonesJoined} of ${roomsOpened * phonesPerRoom} phones joined, ${heldMs} of ${durationMs} ms held together with ${interruptions} interruptions, ${pressesLost} presses lost, ${phonesWithoutState} phones without the host's state.`,
      summary,
    );
  return summary;
};

/**
 * Runs the hosting plan's edge cases against a rooms address, with the host
 * and each phone as separate processes that are frozen, killed and replaced
 * as locked phones, closed tabs and network switches would be, and the load
 * scenario when asked for. The target is only a URL, so any room server can
 * be checked the same way.
 */
export const runRoomsCheck = async (
  options: RoomsCheckOptions,
): Promise<RoomsCheckReport> => {
  const pacer =
    options.connectionsPerMinute === undefined
      ? null
      : new ConnectionPacer(options.connectionsPerMinute);
  const target = {
    link: { url: options.url, origin: options.origin },
    hostCredentialCommand: options.hostCredentialCommand,
  };
  const resolved: ScenarioContext["options"] = {
    briefFreezeMs: options.briefFreezeMs ?? 5_000,
    stallMs: options.stallMs ?? 10_000,
    idleMs: options.idleMs ?? 60_000,
    crowdDurationMs: options.crowdDurationMs ?? 10_000,
    load: {
      rooms: options.load?.rooms ?? 100,
      phonesPerRoom: options.load?.phonesPerRoom ?? 4,
      durationMs: options.load?.durationMs ?? 60_000,
      workers:
        options.load?.workers ??
        Math.max(1, Math.min(8, Math.floor(availableParallelism() / 2))),
    },
  };
  const results: RoomsCheckScenarioResult[] = [];
  for (const scenario of options.scenarios ?? DEFAULT_ROOMS_CHECK_SCENARIOS) {
    const fleet = new Fleet(target, pacer);
    const startedAt = sharedNow();
    let result: RoomsCheckScenarioResult;
    try {
      const measurements = await scenarios[scenario]({
        fleet,
        options: resolved,
      });
      result = {
        scenario,
        passed: true,
        durationMs: Math.round(sharedNow() - startedAt),
        measurements: roundAll(measurements),
        connectionProblems: fleet.problems(startedAt),
      };
    } catch (error) {
      if (!(error instanceof ScenarioFailure)) throw error;
      result = {
        scenario,
        passed: false,
        failure: error.message,
        durationMs: Math.round(sharedNow() - startedAt),
        measurements: roundAll(error.measurements),
        connectionProblems: fleet.problems(startedAt),
      };
    } finally {
      fleet.close();
    }
    results.push(result);
    options.onResult?.(result);
  }
  return {
    url: options.url,
    passed: results.every((result) => result.passed),
    scenarios: results,
  };
};

const roundAll = (
  measurements: Record<string, unknown>,
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(measurements).map(([key, value]) => [
      key,
      typeof value === "number" ? Math.round(value * 100) / 100 : value,
    ]),
  );
