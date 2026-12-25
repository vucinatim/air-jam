import type { Session } from "@air-jam/engine/play";
import {
  Burst,
  Dashed,
  Hurt,
  Rang,
  Slipped,
  Smashed,
  Sown,
  Swung,
} from "../game/world";

/** A round bell's own voice: how high each part sings and how long, beside the note struck. */
const VOICE = [
  { ratio: 0.5, level: 0.5, ring: 1.25 },
  { ratio: 1, level: 0.75, ring: 1 },
  { ratio: 1.19, level: 0.5, ring: 0.8 },
  { ratio: 1.56, level: 0.28, ring: 0.6 },
  { ratio: 2, level: 0.55, ring: 0.55 },
  { ratio: 2.74, level: 0.3, ring: 0.34 },
  { ratio: 3.76, level: 0.22, ring: 0.22 },
  { ratio: 5.4, level: 0.16, ring: 0.12 },
] as const;
/** Each smash of a rally sings a step higher, in a scale where every step sounds right. */
const STEPS_UP = [0, 2, 5, 7, 9, 12, 14, 17, 19, 21, 24];
const FIELD_HALF = 9.6;

const createNoise = (context: AudioContext) => {
  const buffer = context.createBuffer(
    1,
    context.sampleRate * 2,
    context.sampleRate,
  );
  const samples = buffer.getChannelData(0);
  for (let index = 0; index < samples.length; index += 1)
    samples[index] = Math.random() * 2 - 1;
  return buffer;
};

/** The garden's walls and trees, answering softly. */
const createSpace = (context: AudioContext) => {
  const seconds = 1.9;
  const length = Math.round(context.sampleRate * seconds);
  const buffer = context.createBuffer(2, length, context.sampleRate);
  for (const channel of [0, 1]) {
    const samples = buffer.getChannelData(channel);
    let soft = 0;
    for (let index = 0; index < length; index += 1) {
      const along = index / length;
      soft += (Math.random() * 2 - 1 - soft) * (0.5 - along * 0.4);
      samples[index] = soft * (1 - along) ** 3.2;
    }
  }
  const space = context.createConvolver();
  space.buffer = buffer;
  return space;
};

/** Every sound is made here as it happens; nothing is loaded. */
export const createSound = (session: Session) => {
  let context: AudioContext | null = null;
  let out: GainNode;
  let echo: GainNode;
  let noise: AudioBuffer;
  let muted = false;

  const wake = () => {
    if (context) return void context.resume();
    context = new AudioContext({ latencyHint: "interactive" });
    noise = createNoise(context);
    const squeeze = context.createDynamicsCompressor();
    squeeze.threshold.value = -16;
    squeeze.ratio.value = 5;
    squeeze.attack.value = 0.002;
    squeeze.release.value = 0.16;
    out = context.createGain();
    out.gain.value = muted ? 0 : 0.8;
    out.connect(squeeze).connect(context.destination);
    echo = context.createGain();
    echo.gain.value = 0.5;
    echo.connect(createSpace(context)).connect(out);

    const wind = context.createBufferSource();
    wind.buffer = noise;
    wind.loop = true;
    const low = context.createBiquadFilter();
    low.type = "lowpass";
    low.frequency.value = 420;
    const breath = context.createGain();
    breath.gain.value = 0.016;
    const sway = context.createOscillator();
    sway.frequency.value = 0.09;
    const swayDepth = context.createGain();
    swayDepth.gain.value = 0.009;
    sway.connect(swayDepth).connect(breath.gain);
    sway.start();
    wind.connect(low).connect(breath).connect(out);
    wind.start();
  };
  window.addEventListener("pointerdown", wake);
  window.addEventListener("keydown", wake);

  /** One sound's way out: where it is on the field and how much the garden answers. */
  const place = (x: number, level: number, answer: number) => {
    const pan = context!.createStereoPanner();
    pan.pan.value = Math.max(-0.7, Math.min(0.7, (x / FIELD_HALF) * 0.7));
    const gain = context!.createGain();
    gain.gain.value = level;
    gain.connect(pan).connect(out);
    if (answer > 0) {
      const send = context!.createGain();
      send.gain.value = answer;
      pan.connect(send).connect(echo);
    }
    return gain;
  };

  const tone = (
    to: AudioNode,
    options: {
      from: number;
      until?: number;
      glide?: number;
      level: number;
      ring: number;
      shape?: OscillatorType;
    },
  ) => {
    const { from, until = from, glide = 0.08, level, ring } = options;
    const now = context!.currentTime;
    const wave = context!.createOscillator();
    wave.type = options.shape ?? "sine";
    wave.frequency.setValueAtTime(from, now);
    if (until !== from)
      wave.frequency.exponentialRampToValueAtTime(until, now + glide);
    const gain = context!.createGain();
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(level, now + 0.0015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + ring);
    wave.connect(gain).connect(to);
    wave.start(now);
    wave.stop(now + ring);
  };

  const hiss = (
    to: AudioNode,
    options: {
      type: BiquadFilterType;
      from: number;
      until?: number;
      width?: number;
      level: number;
      rise?: number;
      ring: number;
    },
  ) => {
    const { from, until = from, level, rise = 0.002, ring } = options;
    const now = context!.currentTime;
    const source = context!.createBufferSource();
    source.buffer = noise;
    const filter = context!.createBiquadFilter();
    filter.type = options.type;
    filter.Q.value = options.width ?? 0.8;
    filter.frequency.setValueAtTime(from, now);
    filter.frequency.exponentialRampToValueAtTime(until, now + ring);
    const gain = context!.createGain();
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(level, now + rise);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + ring);
    source.connect(filter).connect(gain).connect(to);
    source.start(now, Math.random());
    source.stop(now + ring);
  };

  const ring = (x: number, strength: number, up: number) => {
    const to = place(x, 0.12 + strength * 0.3, 0.5);
    const note = 262 * 2 ** (up / 12) * (1 + (Math.random() - 0.5) * 0.006);
    for (const { ratio, level, ring } of VOICE)
      tone(to, {
        from: note * ratio,
        // A hard blow wakes the high voices, a soft one only the hum.
        level: level * (ratio > 2 ? strength : 0.5 + strength * 0.5),
        ring: ring * (0.7 + strength * 1.9),
      });
  };
  const thud = (x: number, strength: number) => {
    const to = place(x, 0.35 + strength * 0.5, 0.16);
    tone(to, { from: 190, until: 46, glide: 0.09, level: 0.95, ring: 0.24 });
    hiss(to, {
      type: "lowpass",
      from: 2600,
      until: 240,
      level: 0.55,
      ring: 0.09,
    });
    tone(to, {
      from: 720,
      until: 430,
      level: 0.2,
      ring: 0.045,
      shape: "triangle",
    });
  };

  const when = (play: () => void) => {
    if (context?.state === "running" && !muted) play();
  };
  session.on(Swung, ({ at }) =>
    when(() =>
      hiss(place(at.x, 0.2, 0.05), {
        type: "bandpass",
        from: 420,
        until: 1500,
        width: 1.5,
        level: 0.9,
        rise: 0.05,
        ring: 0.17,
      }),
    ),
  );
  session.on(Dashed, ({ at }) =>
    when(() => {
      const to = place(at.x, 0.3, 0.08);
      hiss(to, {
        type: "bandpass",
        from: 1700,
        until: 420,
        width: 0.9,
        level: 0.9,
        rise: 0.012,
        ring: 0.24,
      });
      hiss(to, { type: "highpass", from: 5200, level: 0.2, ring: 0.16 });
    }),
  );
  session.on(Sown, ({ at }) =>
    when(() =>
      tone(place(at.x, 0.17, 0.25), {
        from: 940,
        until: 1250,
        glide: 0.05,
        level: 0.8,
        ring: 0.19,
        shape: "triangle",
      }),
    ),
  );
  session.on(Burst, ({ at }) =>
    when(() =>
      tone(place(at.x, 0.13, 0.2), {
        from: 1250,
        until: 520,
        level: 0.8,
        ring: 0.11,
        shape: "triangle",
      }),
    ),
  );
  session.on(Slipped, ({ at }) =>
    when(() =>
      hiss(place(at.x, 0.2, 0.3), {
        type: "bandpass",
        from: 900,
        until: 4200,
        width: 2.5,
        level: 0.8,
        rise: 0.04,
        ring: 0.3,
      }),
    ),
  );
  session.on(Hurt, ({ at, with: tool, left }) =>
    when(() => {
      thud(at.x, tool === "seed" ? 0.2 : tool === "bell" ? 1 : 0.6);
      if (left > 0) return;
      const drum = place(at.x * 0.3, 0.9, 0.5);
      tone(drum, { from: 120, until: 42, glide: 0.2, level: 1, ring: 1.1 });
    }),
  );
  session.on(Smashed, ({ at, speed, rally }) =>
    when(() => {
      thud(at.x, 0.8);
      ring(
        at.x,
        Math.min(1, speed / 30),
        STEPS_UP[Math.min(rally, STEPS_UP.length) - 1],
      );
    }),
  );
  session.on(Rang, ({ at, speed, against }) =>
    when(() => {
      const strength = Math.min(1, speed / 26);
      if (against === "ground") {
        thud(at.x, 1);
        ring(at.x, 0.8, -5);
      } else {
        if (speed > 3) thud(at.x, strength * 0.35);
        ring(at.x, strength * 0.42, against === "edge" ? -5 : 0);
      }
    }),
  );

  return {
    step: (x: number) =>
      when(() =>
        hiss(place(x, 0.045, 0), {
          type: "bandpass",
          from: 2300 + Math.random() * 900,
          until: 1200,
          width: 0.7,
          level: 0.9,
          rise: 0.012,
          ring: 0.075,
        }),
      ),
    mute(quiet: boolean) {
      muted = quiet;
      if (context)
        out.gain.setTargetAtTime(quiet ? 0 : 0.8, context.currentTime, 0.03);
    },
  };
};

export type Sound = ReturnType<typeof createSound>;
