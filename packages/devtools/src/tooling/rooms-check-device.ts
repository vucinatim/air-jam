/**
 * One device of `airjam rooms check`: a host or a phone in its own process,
 * so the check can freeze it, kill it and start a replacement; or a load
 * worker running whole rooms, so latency is measured on one clock.
 */
import type { AirJamInput, AirJamInputState } from "@air-jam/sdk/core";
import {
  type RoomConnector,
  type StateDocument,
} from "@air-jam/sdk/room-protocol";
import {
  HostRoomSession,
  PhoneRoomSession,
  type RoomSessionStatus,
} from "@air-jam/sdk/room-session";
import { exec } from "node:child_process";
import { isDeepStrictEqual, promisify } from "node:util";
import { CheckNetwork, createCheckConnector } from "../rooms-check-link.js";
import {
  deviceCommandSchema,
  sharedNow,
  type Admission,
  type DeviceCommand,
  type DeviceEvent,
  type DeviceLink,
  type LoadMinute,
  type LoadReady,
  type RoomTraffic,
} from "../rooms-check-protocol.js";

const controls: AirJamInput = {
  move: { kind: "stick", name: "move", keepDirection: false },
  jump: { kind: "button", name: "jump", mode: "pressed" },
};

/** About the size of a party game's match facts, as Bumper Brawl replicates them. */
const MATCH_FACTS = Object.fromEntries(
  Array.from({ length: 8 }, (_, index) => [
    `p${index + 1}`,
    { name: `Player ${index + 1}`, team: index % 2, wins: 0, ready: true },
  ]),
);

const report = (event: DeviceEvent): void => {
  if (process.connected) process.send?.(event);
};

const grants = new Map<number, () => void>();
let nextDial = 0;

/** Waits for the check's grant to open one connection. */
const dial = () =>
  new Promise<void>((resolve) => {
    const id = nextDial;
    nextDial += 1;
    grants.set(id, resolve);
    report({ type: "dial", at: sharedNow(), id });
  });

const grant = (id: number) => {
  const resolve = grants.get(id);
  if (!resolve) throw new Error(`No connection waits for grant ${id}.`);
  grants.delete(id);
  resolve();
};

const network = new CheckNetwork();

const connectorFor = (link: DeviceLink, onDialing: () => void): RoomConnector =>
  createCheckConnector({
    url: link.url,
    origin: link.origin,
    network,
    dial,
    onDialing,
    onProblem: (problem) =>
      report({ type: "problem", at: sharedNow(), problem }),
  });

const reportDialing = () => report({ type: "dialing", at: sharedNow() });

const run = promisify(exec);

/** One fresh credential from the check's command; hosted grants are spent once. */
const fetchCredential = async (command: string): Promise<string> => {
  const { stdout } = await run(command);
  const credential = stdout.trim();
  if (credential === "")
    throw new Error("The host credential command printed nothing.");
  return credential;
};

const plainStatus = (status: RoomSessionStatus) => ({
  phase: status.phase,
  ...(status.phase === "closed" ? { reason: status.reason } : {}),
});

const presses = (state: AirJamInputState): number => {
  const jump = state.jump;
  return typeof jump === "object" && "presses" in jump ? jump.presses : 0;
};

/** A phone's thumb: the button goes down and up in turn, the stick circles. */
const createThumb = (
  phone: PhoneRoomSession,
  onPress: (count: number) => void,
) => {
  let count = 0;
  let down = false;
  let angle = 0;
  return () => {
    down = !down;
    if (down) {
      count += 1;
      onPress(count);
    }
    angle += 0.3;
    phone.sendInput({
      move: { x: Math.cos(angle) * 0.8, y: Math.sin(angle) * 0.8 },
      jump: { down, presses: count },
    });
  };
};

/** Publishes the match facts with a ticking counter and the time it was published. */
const createTicker = (
  host: HostRoomSession,
  onPublish: (document: MatchDocument) => void,
  withHands = false,
) => {
  let tick = 0;
  return () => {
    tick += 1;
    const document = { tick, publishedAt: sharedNow(), players: MATCH_FACTS };
    onPublish(document);
    if (withHands)
      host.publish(
        "game",
        { ...document, hands: handsAt(tick) },
        { private: "hands" },
      );
    else host.publish("game", document);
  };
};

/** Every hand changes with every tick, so patches carry them all. */
const handsAt = (tick: number) =>
  Object.fromEntries(
    Object.keys(MATCH_FACTS).map((seat) => [seat, `${seat} holds ${tick}`]),
  );

interface MatchDocument extends StateDocument {
  readonly tick: number;
  readonly publishedAt: number;
  readonly players: typeof MATCH_FACTS;
  readonly hands?: Record<string, string>;
}

/** Whether a phone's copy carries the match facts the host publishes with every tick. */
const carriesMatchFacts = (
  document: StateDocument,
): document is MatchDocument =>
  typeof document.tick === "number" &&
  isDeepStrictEqual(document.players, MATCH_FACTS);

const every = (perSecond: number, work: () => void) => {
  if (perSecond <= 0) return () => {};
  const timer = setInterval(work, 1000 / perSecond);
  return () => clearInterval(timer);
};

let tap: (() => void) | null = null;
let lock: ((locked: boolean) => void) | null = null;

const runHost = async (command: Extract<DeviceCommand, { type: "host" }>) => {
  const credentialCommand = command.credentialCommand;
  const host = new HostRoomSession({
    connector: connectorFor(command.link, reportDialing),
    key: command.key,
    code: command.code,
    instance: command.instance,
    credential: credentialCommand
      ? () => fetchCredential(credentialCommand)
      : undefined,
    seats: command.seats,
    input: controls,
    heartbeat: command.heartbeat ? undefined : null,
    deviceWakeEvents: null,
  });
  lock = (locked) => {
    host.configure({ locked });
    report({ type: "lock", at: sharedNow() });
  };
  const seen = new Map<string, number>();
  const reportStatus = (status: RoomSessionStatus) =>
    report({
      type: "status",
      at: sharedNow(),
      status: plainStatus(status),
      code: host.code,
      instance: host.instance,
      hostGraceMs: host.limits.hostGraceMs,
    });
  reportStatus(host.status);
  host.on("status", reportStatus);
  host.on("seats", (seats) =>
    report({
      type: "seats",
      at: sharedNow(),
      seats: seats.map(({ id, connected }) => ({ id, connected })),
    }),
  );
  host.on("input", ({ seat, state }) => {
    const count = presses(state);
    // The first count a host sees is the wrapped counter itself, so earlier
    // presses cannot be told apart; the frame carrying it did arrive.
    const before = seen.get(seat) ?? count - 1;
    seen.set(seat, count);
    for (let reached = before + 1; reached <= count; reached += 1)
      report({ type: "received", at: sharedNow(), seat, presses: reached });
  });
  let stopTicking = () => {};
  host.on("status", (status) => {
    stopTicking();
    if (status.phase === "open")
      stopTicking = every(
        command.statesPerSecond,
        createTicker(
          host,
          ({ tick }) => report({ type: "published", at: sharedNow(), tick }),
          command.hands,
        ),
      );
  });
};

const runPhone = (command: Extract<DeviceCommand, { type: "phone" }>) => {
  const phone = new PhoneRoomSession({
    connector: connectorFor(command.link, reportDialing),
    key: command.key,
    code: command.code,
    instance: command.instance,
    input: controls,
    deviceWakeEvents: null,
  });
  const reportStatus = (status: RoomSessionStatus) =>
    report({
      type: "status",
      at: sharedNow(),
      status: plainStatus(status),
      code: phone.code,
      instance: phone.instance,
      seat: phone.seat ?? undefined,
    });
  reportStatus(phone.status);
  phone.on("status", reportStatus);
  phone.on("host", (present) =>
    report({ type: "host", at: sharedNow(), present }),
  );
  phone.on("state", ({ document }) => {
    if (carriesMatchFacts(document))
      report({
        type: "state",
        at: sharedNow(),
        tick: document.tick,
        hands: document.hands,
      });
  });
  const step = createThumb(phone, (count) =>
    report({ type: "pressed", at: sharedNow(), presses: count }),
  );
  tap = () => {
    step();
    step();
  };
  every(command.inputsPerSecond, step);
};

const metered =
  (connector: RoomConnector, traffic: RoomTraffic): RoomConnector =>
  (address, handlers) => {
    const size = (data: string | Uint8Array) =>
      typeof data === "string" ? Buffer.byteLength(data) : data.byteLength;
    const link = connector(address, {
      ...handlers,
      message: (data) => {
        traffic.messagesOut += 1;
        traffic.bytesOut += size(data);
        handlers.message(data);
      },
    });
    return {
      send: (data) => {
        traffic.messagesIn += 1;
        traffic.bytesIn += size(data);
        link.send(data);
      },
      buffered: () => link.buffered(),
      close: () => link.close(),
    };
  };

/** The first value `read` gives within the deadline, or null. */
const until = <Value>(read: () => Value | null, deadlineMs: number) =>
  new Promise<Value | null>((resolve) => {
    const deadline = Date.now() + deadlineMs;
    const check = () => {
      const value = read();
      if (value !== null) resolve(value);
      else if (Date.now() > deadline) resolve(null);
      else setTimeout(check, 20);
    };
    check();
  });

const wait = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

/** Long enough for any connection to get its grant, however slowly the check paces opens. */
const GRANT_DEADLINE_MS = 30 * 60_000;
const OPEN_DEADLINE_MS = 30_000;
/** How long presses and state may still arrive after the window; within the parent's settle deadline. */
const DRAIN_DEADLINE_MS = 15_000;
const MINUTE_MS = 60_000;

type MeasureCommand = Extract<DeviceCommand, { type: "measure" }>;

interface Minute {
  readonly input: Map<number, number>;
  readonly state: Map<number, number>;
  pressesSent: number;
  pressesLost: number;
}

const emptyMinute = (): Minute => ({
  input: new Map(),
  state: new Map(),
  pressesSent: 0,
  pressesLost: 0,
});

const count = (histogram: Map<number, number>, latencyMs: number) => {
  const bin = Math.round(latencyMs);
  histogram.set(bin, (histogram.get(bin) ?? 0) + 1);
};

/**
 * Samples presses and publishes inside the shared window by the minute they
 * were sent and the whole millisecond they took, however late they arrive.
 */
class MinuteRecorder {
  private readonly minutes = new Map<number, Minute>();
  private readonly lastMinute: number;

  constructor(private readonly window: MeasureCommand) {
    this.lastMinute = Math.max(
      0,
      Math.ceil((window.until - window.from) / MINUTE_MS) - 1,
    );
  }

  private minute(at: number): Minute {
    const index = Math.min(
      this.lastMinute,
      Math.max(0, Math.floor((at - this.window.from) / MINUTE_MS)),
    );
    const existing = this.minutes.get(index);
    if (existing) return existing;
    const created = emptyMinute();
    this.minutes.set(index, created);
    return created;
  }

  pressed(at: number): void {
    this.minute(at).pressesSent += 1;
  }

  arrived(pressedAt: number, at: number): void {
    count(this.minute(pressedAt).input, at - pressedAt);
  }

  lost(pressedAt: number): void {
    this.minute(pressedAt).pressesLost += 1;
  }

  state(publishedAt: number, at: number): void {
    count(this.minute(publishedAt).state, at - publishedAt);
  }

  /** Whether a press or publish at this time belongs to the window. */
  covers(at: number): boolean {
    return at >= this.window.from && at < this.window.until;
  }

  toJSON(): LoadMinute[] {
    const last = Math.max(-1, ...this.minutes.keys());
    return Array.from({ length: last + 1 }, (_, index) => {
      const minute = this.minutes.get(index) ?? emptyMinute();
      return {
        input: [...minute.input],
        state: [...minute.state],
        pressesSent: minute.pressesSent,
        pressesLost: minute.pressesLost,
      };
    });
  }
}

/** Waits until the shared clock reaches `at`; a timer may fire a little early. */
const reach = async (at: number) => {
  while (sharedNow() < at) await wait(at - sharedNow());
};

let measure: (command: MeasureCommand) => void = () => {
  throw new Error("No load waits for its window.");
};

/**
 * Opens whole rooms, says how each host was answered, then waits for the
 * check to start one window across every worker, so the measured time is
 * time with every admitted room and phone active together.
 */
const runLoad = async (command: Extract<DeviceCommand, { type: "load" }>) => {
  const traffic: RoomTraffic = {
    messagesIn: 0,
    bytesIn: 0,
    messagesOut: 0,
    bytesOut: 0,
  };
  const ready: LoadReady = {
    admissions: [],
    phonesJoined: 0,
    roomOpenMs: [],
    phoneJoinMs: [],
  };
  const stops: Array<() => void> = [];
  /** Each room's phones and the last document its host published inside the window, compared once the rooms go quiet. */
  const replicas: Array<{
    phones: PhoneRoomSession[];
    published: MatchDocument | null;
  }> = [];
  const sessions: Array<{ close(): void }> = [];
  const pending: Array<Map<number, number>> = [];
  let recorder: MinuteRecorder | null = null;
  let measuring = false;
  let interruptions = 0;
  /** Whether each admitted session is open now. */
  const admittedOpen: Array<() => boolean> = [];

  /** One session's metered connector, its first answer and how long that took from dialing. */
  const sessionLink = () => {
    const times: { dialed: number | null; answered: number | null } = {
      dialed: null,
      answered: null,
    };
    let answer: Admission | null = null;
    let reason: string | null = null;
    let admitted = false;
    let open = false;
    return {
      connector: metered(
        createCheckConnector({
          url: command.link.url,
          origin: command.link.origin,
          network,
          dial,
          onDialing: () => {
            times.dialed ??= sharedNow();
          },
          onProblem: (problem) => {
            if (problem.kind === "closed") reason = problem.reason;
            report({ type: "problem", at: sharedNow(), problem });
          },
        }),
        traffic,
      ),
      onStatus: (status: RoomSessionStatus) => {
        const wasOpen = open;
        open = status.phase === "open";
        if (measuring && admitted && wasOpen && !open) interruptions += 1;
        if (answer !== null) return;
        if (status.phase === "open") answer = { outcome: "opened" };
        else if (status.phase === "waiting")
          answer = { outcome: "queued", position: status.position };
        else if (status.phase === "closed")
          answer = { outcome: "refused", reason: status.reason };
        // A connection the room closed with a reason was answered; one the
        // network dropped retries and is not.
        else if (status.phase === "reconnecting" && reason !== null)
          answer = { outcome: "refused", reason };
        if (answer !== null) times.answered = sharedNow();
      },
      /** Counts this session's drops from here on, and checks it is open when the window starts. */
      admit: () => {
        admitted = true;
        admittedOpen.push(() => open);
      },
      answer: async (): Promise<{ answer: Admission; afterMs: number }> => {
        const dialedAt = await until(() => times.dialed, GRANT_DEADLINE_MS);
        const answeredAt =
          dialedAt === null
            ? null
            : await until(() => times.answered, OPEN_DEADLINE_MS);
        if (dialedAt === null || answeredAt === null || answer === null)
          return { answer: { outcome: "unanswered" }, afterMs: 0 };
        return { answer, afterMs: answeredAt - dialedAt };
      },
    };
  };

  const openLoadRoom = async (room: number) => {
    const credentialCommand = command.credentialCommand;
    // The first is fetched before dialing, so the room's open time leaves the
    // grant out; a grant opens one connection, so each reconnect fetches anew.
    let prefetched = credentialCommand
      ? await fetchCredential(credentialCommand)
      : undefined;
    const hostLink = sessionLink();
    const host = new HostRoomSession({
      connector: hostLink.connector,
      key: `load-host-${room}-${crypto.randomUUID()}`,
      credential:
        credentialCommand === undefined
          ? undefined
          : () => {
              const credential = prefetched;
              prefetched = undefined;
              return credential === undefined
                ? fetchCredential(credentialCommand)
                : Promise.resolve(credential);
            },
      seats: command.phonesPerRoom,
      input: controls,
      deviceWakeEvents: null,
    });
    host.on("status", hostLink.onStatus);
    sessions.push(host);
    const { answer, afterMs } = await hostLink.answer();
    ready.admissions.push(answer);
    const code = host.code;
    if (answer.outcome !== "opened" || code === undefined) return;
    hostLink.admit();
    ready.roomOpenMs.push(afterMs);
    const replica: (typeof replicas)[number] = { phones: [], published: null };
    replicas.push(replica);
    const sentBySeat = new Map<string, Map<number, number>>();
    const seen = new Map<string, number>();
    host.on("input", ({ seat, state }) => {
      const count = presses(state);
      const before = seen.get(seat) ?? count - 1;
      seen.set(seat, count);
      const sent = sentBySeat.get(seat);
      for (let reached = before + 1; reached <= count; reached += 1) {
        const at = sent?.get(reached);
        if (at === undefined) continue;
        sent?.delete(reached);
        recorder?.arrived(at, sharedNow());
      }
    });
    await Promise.all(
      Array.from({ length: command.phonesPerRoom }, async (_, index) => {
        const phoneLink = sessionLink();
        const phone = new PhoneRoomSession({
          connector: phoneLink.connector,
          key: `load-phone-${room}-${index}-${crypto.randomUUID()}`,
          code,
          input: controls,
          deviceWakeEvents: null,
        });
        phone.on("status", phoneLink.onStatus);
        sessions.push(phone);
        phone.on("state", ({ document }) => {
          if (
            typeof document.publishedAt === "number" &&
            recorder?.covers(document.publishedAt)
          )
            recorder.state(document.publishedAt, sharedNow());
        });
        const joined = await phoneLink.answer();
        const seat = phone.seat;
        if (joined.answer.outcome !== "opened" || seat === null) return;
        phoneLink.admit();
        ready.phonesJoined += 1;
        replica.phones.push(phone);
        ready.phoneJoinMs.push(joined.afterMs);
        const sent = new Map<number, number>();
        sentBySeat.set(seat, sent);
        pending.push(sent);
        const step = createThumb(phone, (count) => {
          const at = sharedNow();
          if (!recorder?.covers(at)) return;
          recorder.pressed(at);
          sent.set(count, at);
        });
        await wait(Math.random() * (1000 / command.inputsPerSecond));
        stops.push(every(command.inputsPerSecond, step));
      }),
    );
    stops.push(
      every(
        command.statesPerSecond,
        createTicker(host, (document) => {
          // The final state to confirm is the last one published inside the
          // window, even when the ticker stops late; a room that published
          // none there has nothing to confirm and fails.
          if (recorder?.covers(document.publishedAt))
            replica.published = document;
        }),
      ),
    );
  };

  // Rooms open one after another, so each host's credential is fresh when
  // its connection is granted.
  for (let room = 0; room < command.rooms; room += 1) await openLoadRoom(room);

  const window = await new Promise<MeasureCommand>((resolve) => {
    measure = resolve;
    report({ type: "ready", at: sharedNow(), ready });
  });
  recorder = new MinuteRecorder(window);
  // A worker told after the window opened measured only from then.
  const measuredFrom = Math.max(window.from, sharedNow());
  await reach(window.from);
  const cpuAtStart = process.cpuUsage();
  const trafficAtStart = { ...traffic };
  measuring = true;
  interruptions += admittedOpen.filter((isOpen) => !isOpen()).length;
  await reach(window.until);
  measuring = false;
  const measuredTo = window.until;
  const cpu = process.cpuUsage(cpuAtStart);
  const measured: RoomTraffic = {
    messagesIn: traffic.messagesIn - trafficAtStart.messagesIn,
    bytesIn: traffic.bytesIn - trafficAtStart.bytesIn,
    messagesOut: traffic.messagesOut - trafficAtStart.messagesOut,
    bytesOut: traffic.bytesOut - trafficAtStart.bytesOut,
  };
  for (const stop of stops) stop();
  const caughtUp = (
    phone: PhoneRoomSession,
    published: (typeof replicas)[number]["published"],
  ) => {
    const copy = phone.channel("game");
    return (
      !!copy &&
      carriesMatchFacts(copy) &&
      published !== null &&
      copy.tick >= published.tick
    );
  };
  const behind = () =>
    pending.some((sent) => sent.size > 0) ||
    replicas.some(({ phones, published }) =>
      phones.some((phone) => !caughtUp(phone, published)),
    );
  // A press still on its way when the window closes arrives late, which its
  // latency shows; only one that never comes is lost.
  await until(() => (behind() ? null : true), DRAIN_DEADLINE_MS);
  for (const sent of pending)
    for (const pressedAt of sent.values()) recorder.lost(pressedAt);
  let phonesWithoutState = 0;
  for (const { phones, published } of replicas)
    for (const phone of phones)
      if (!caughtUp(phone, published)) phonesWithoutState += 1;
  for (const session of sessions) session.close();
  report({
    type: "load",
    at: sharedNow(),
    result: {
      measuredFrom,
      measuredTo,
      interruptions,
      minutes: recorder.toJSON(),
      phonesWithoutState,
      traffic: measured,
      cpuMs: (cpu.user + cpu.system) / 1000,
    },
  });
};

const reportFailure = (error: unknown) =>
  report({
    type: "failed",
    at: sharedNow(),
    message: (error instanceof Error ? error.message : String(error)).trim(),
  });

process.on("message", (message: unknown) => {
  const command = deviceCommandSchema.parse(message);
  switch (command.type) {
    case "host":
      return void runHost(command).catch(reportFailure);
    case "phone":
      return runPhone(command);
    case "press":
      return tap?.();
    case "lock":
      return lock?.(command.locked);
    case "network":
      return command.stalled ? network.stall() : network.resume();
    case "dial":
      return grant(command.id);
    case "load":
      return void runLoad(command).catch(reportFailure);
    case "measure":
      return measure(command);
  }
});
process.on("disconnect", () => process.exit(0));
