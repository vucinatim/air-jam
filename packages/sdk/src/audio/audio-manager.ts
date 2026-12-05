import { Howl, Howler } from "howler";
import type { SoundConfig } from "../core/assets";
import type { SoundSignalPayload } from "../room-protocol";
import {
  DEFAULT_SURFACE_SETTINGS,
  effectiveAudioVolume,
  type AirJamAudioLevels,
} from "../settings/platform-settings";

const howler = Howler as typeof Howler & {
  _autoResume(): void;
  _mobileUnloaded?: boolean;
  _muted: boolean;
};

export type SoundCategory = NonNullable<SoundConfig["category"]>;

export type SoundManifest = Record<string, SoundConfig>;

export function detectSoundCategory(config: SoundConfig): SoundCategory {
  if (config.category) {
    return config.category;
  }

  if (config.loop && config.html5) {
    return "music";
  }

  return "sfx";
}

export interface PlayOptions {
  /** On a host, plays the sound on players' phones instead (one when `target` is set). */
  remote?: boolean;
  target?: string;
  volume?: number;
  loop?: boolean;
  sprite?: string;
  pitch?: number;
  fadeInMs?: number;
  onEnd?: (soundId: number) => void;
}

export interface AudioHandle<T extends string = string> {
  init(): Promise<boolean>;
  isReady(): boolean;
  play(id: T, options?: PlayOptions): number | null;
  stop(id?: T, soundId?: number): void;
  fadeOutAndStop(id: T, soundId: number, durationMs: number): void;
  mute(muted: boolean, id?: T, soundId?: number): void;
  isMuted(): boolean;
}

export class AudioManager<T extends string = string> implements AudioHandle<T> {
  private sounds: Map<string, Howl> = new Map();
  private mutedSounds = new Set<string>();
  private _muted = false;
  /** Plays a sound on players' phones; set only on a host while its room runs. */
  private sendToControllers:
    | ((sound: SoundSignalPayload, targetId?: string) => void)
    | null = null;
  private activeSoundIds: Map<
    number,
    { soundId: string; category: SoundCategory }
  > = new Map();
  private context: AudioContext | null = null;
  private onReadiness?: (ready: boolean) => void;
  private readonly reportReadiness = () => this.onReadiness?.(this.isReady());

  constructor(
    private readonly manifest: SoundManifest,
    private readonly readAudioLevels: () => AirJamAudioLevels | null = () =>
      DEFAULT_SURFACE_SETTINGS.audio,
  ) {}

  public unload() {
    this.context?.removeEventListener("statechange", this.reportReadiness);
    this.context = null;
    this.onReadiness = undefined;
    this.sounds.forEach((sound) => sound.unload());
    this.sounds.clear();
    this.mutedSounds.clear();
    this.activeSoundIds.clear();
  }

  public setControllerSounds(
    send: ((sound: SoundSignalPayload, targetId?: string) => void) | null,
  ) {
    this.sendToControllers = send;
  }

  public async init(): Promise<boolean> {
    if (!this.start()) return false;
    const context = Howler.ctx;
    if (!context || context.state === "closed") {
      return false;
    }

    if (context.state === "running") {
      return true;
    }

    // Explicit retry needs the browser's result. Howler's automatic resume
    // does not expose a failed request to its caller.
    try {
      await context.resume();
      return this.isReady();
    } catch {
      return false;
    }
  }

  public isReady(): boolean {
    return Howler.ctx !== null && Howler.ctx.state === "running";
  }

  public preloadWhenIdle(onReadiness: (ready: boolean) => void): () => void {
    this.onReadiness = onReadiness;
    if (this.sounds.size > 0) this.reportReadiness();
    const preload = () => this.start();

    if (typeof window.requestIdleCallback === "function") {
      const callback = window.requestIdleCallback(preload);
      return () => window.cancelIdleCallback(callback);
    }

    const timeout = window.setTimeout(preload, 0);
    return () => window.clearTimeout(timeout);
  }

  private start(): AirJamAudioLevels | null {
    const audioLevels = this.readAudioLevels();
    if (!audioLevels || this.sounds.size > 0) return audioLevels;

    const entries = Object.entries(this.manifest);
    if (entries.length === 0) {
      this.reportReadiness();
      return audioLevels;
    }

    // Keep Howler's sample-rate workaround on touch devices, including iPads in desktop mode.
    if (globalThis.navigator?.maxTouchPoints === 0) {
      howler._mobileUnloaded = true;
    }
    for (const [key, config] of entries) {
      const category = detectSoundCategory(config);

      const baseVolume = config.volume ?? 1;
      const effectiveVolume = effectiveAudioVolume(audioLevels, category);

      const sound = new Howl({
        src: config.src,
        volume: baseVolume * effectiveVolume,
        loop: config.loop ?? false,
        html5: config.html5 ?? false,
        mute: this.mutedSounds.has(key),
        sprite: config.sprite,
        preload: true,
      });

      this.sounds.set(key, sound);
    }
    this.mutedSounds.clear();
    this.context = Howler.ctx;
    this.context?.addEventListener("statechange", this.reportReadiness);
    this.reportReadiness();
    return audioLevels;
  }

  public applyAudioLevels() {
    const settings = this.readAudioLevels();
    if (!settings) return;
    this.activeSoundIds.forEach((info, howlSoundId) => {
      const sound = this.sounds.get(info.soundId);
      if (!sound) {
        return;
      }

      const config = this.manifest[info.soundId];
      const baseVolume = config?.volume ?? 1;
      const effectiveVolume = effectiveAudioVolume(settings, info.category);
      sound.volume(baseVolume * effectiveVolume, howlSoundId);
    });

    this.sounds.forEach((sound, soundId) => {
      const config = this.manifest[soundId];
      const category = detectSoundCategory(config);
      const baseVolume = config.volume ?? 1;
      const effectiveVolume = effectiveAudioVolume(settings, category);
      sound.volume(baseVolume * effectiveVolume);
    });
  }

  public play(id: T, options?: PlayOptions): number | null {
    const {
      remote = false,
      target,
      volume,
      loop,
      sprite,
      pitch,
      fadeInMs,
      onEnd,
    } = options || {};

    if (remote) {
      this.playRemote(id, target, volume, loop);
      return null;
    }

    return this.playLocal(id, volume, loop, sprite, pitch, fadeInMs, onEnd);
  }

  private playLocal(
    id: string,
    volume?: number,
    loop?: boolean,
    sprite?: string,
    pitch?: number,
    fadeInMs?: number,
    onEnd?: (soundId: number) => void,
  ): number | null {
    const audioLevels = this.start();
    if (!audioLevels) return null;

    const sound = this.sounds.get(id);
    if (!sound) {
      console.warn(`Sound "${id}" not found`);
      return null;
    }

    // Howler waits for loading before resuming on play. Request its resume
    // while the first gesture is still active, then let it queue the sound.
    if (!this.isReady() && sound.state() !== "loaded") {
      howler._autoResume();
    }

    const config = this.manifest[id];
    const category = detectSoundCategory(config);
    const baseVolume = config.volume ?? 1;
    const effectiveVolume = effectiveAudioVolume(audioLevels, category);
    const finalVolume =
      volume !== undefined
        ? volume * effectiveVolume
        : baseVolume * effectiveVolume;

    const soundId = sound.play(sprite);
    this.activeSoundIds.set(soundId, { soundId: id, category });

    sound.once(
      "end",
      () => {
        this.activeSoundIds.delete(soundId);
        onEnd?.(soundId);
      },
      soundId,
    );

    if (fadeInMs && fadeInMs > 0) {
      sound.volume(0, soundId);
      sound.fade(0, finalVolume, fadeInMs, soundId);
    } else {
      sound.volume(finalVolume, soundId);
    }

    if (loop !== undefined) sound.loop(loop, soundId);
    if (pitch !== undefined) sound.rate(pitch, soundId);

    return soundId;
  }

  private playRemote(
    id: string,
    target?: string,
    volume?: number,
    loop?: boolean,
  ) {
    this.sendToControllers?.(
      {
        soundId: id,
        ...(volume === undefined ? {} : { volume }),
        ...(loop === undefined ? {} : { loop }),
      },
      target,
    );
  }

  public playSpatial(
    id: T,
    pos: { x: number; y: number; z: number },
    sprite?: string,
  ): number | null {
    const soundId = this.playLocal(id, undefined, undefined, sprite);
    if (soundId !== null) {
      const sound = this.sounds.get(id);
      if (sound) {
        sound.pos(pos.x, pos.y, pos.z, soundId);
        sound.pannerAttr(
          {
            panningModel: "HRTF",
            refDistance: 1,
            maxDistance: 1000,
            rolloffFactor: 1,
            distanceModel: "inverse",
          },
          soundId,
        );
      }
    }
    return soundId;
  }

  public stop(id?: T, soundId?: number) {
    if (id) {
      const sound = this.sounds.get(id);
      sound?.stop(soundId);
      if (soundId !== undefined) {
        this.activeSoundIds.delete(soundId);
      } else {
        this.activeSoundIds.forEach((info, howlSoundId) => {
          if (info.soundId === id) {
            this.activeSoundIds.delete(howlSoundId);
          }
        });
      }
      return;
    }

    Howler.stop();
    this.activeSoundIds.clear();
  }

  public fadeOutAndStop(id: T, soundId: number, durationMs: number) {
    const sound = this.sounds.get(id);
    if (!sound) {
      this.activeSoundIds.delete(soundId);
      return;
    }

    const audioLevels = this.readAudioLevels();
    if (!audioLevels || durationMs <= 0) {
      sound.stop(soundId);
      this.activeSoundIds.delete(soundId);
      return;
    }

    const config = this.manifest[id];
    const fromVolume =
      (config.volume ?? 1) *
      effectiveAudioVolume(audioLevels, detectSoundCategory(config));

    sound.fade(fromVolume, 0, durationMs, soundId);
    globalThis.setTimeout(() => {
      sound.stop(soundId);
      this.activeSoundIds.delete(soundId);
    }, durationMs);
  }

  public volume(vol: number, id?: T, soundId?: number) {
    if (id) {
      const sound = this.sounds.get(id);
      if (!sound) {
        return;
      }
      if (soundId !== undefined) {
        sound.volume(vol, soundId);
      } else {
        sound.volume(vol);
      }
      return;
    }

    Howler.volume(vol);
  }

  public mute(muted: boolean, id?: T, soundId?: number) {
    if (id) {
      const sound = this.sounds.get(id);
      if (sound) {
        sound.mute(muted, soundId);
      } else if (soundId === undefined && Object.hasOwn(this.manifest, id)) {
        if (muted) this.mutedSounds.add(id);
        else this.mutedSounds.delete(id);
      }
      return;
    }

    this._muted = muted;
    if (Howler.ctx || !Howler.usingWebAudio) {
      Howler.mute(muted);
    } else {
      // Howler.mute() creates a context if there isn't one yet.
      howler._muted = muted;
    }
  }

  public isMuted(): boolean {
    return this._muted;
  }

  public setListenerPos(x: number, y: number, z: number) {
    Howler.pos(x, y, z);
  }

  public setListenerOrientation(
    x: number,
    y: number,
    z: number,
    xUp: number,
    yUp: number,
    zUp: number,
  ) {
    Howler.orientation(x, y, z, xUp, yUp, zUp);
  }
}
