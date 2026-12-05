import { Howl, Howler } from "howler";
import type { SoundConfig } from "../core/assets";
import type { SoundSignalPayload } from "../room-protocol";
import {
  DEFAULT_SURFACE_SETTINGS,
  effectiveAudioVolume,
  type AirJamAudioLevels,
} from "../settings/platform-settings";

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
  private categories: Map<string, SoundCategory> = new Map();
  private manifest: SoundManifest = {};
  private _muted = false;
  /** Plays a sound on players' phones; set only on a host while its room runs. */
  private sendToControllers:
    | ((sound: SoundSignalPayload, targetId?: string) => void)
    | null = null;
  private activeSoundIds: Map<
    number,
    { soundId: string; category: SoundCategory }
  > = new Map();
  private audioSettings: AirJamAudioLevels = DEFAULT_SURFACE_SETTINGS.audio;
  private started = false;

  constructor(manifest?: SoundManifest) {
    if (manifest) {
      this.load(manifest);
    }
  }

  public destroy() {
    this.sounds.forEach((sound) => sound.unload());
    this.sounds.clear();
    this.categories.clear();
    this.activeSoundIds.clear();
    this.manifest = {};
  }

  public getCategory(soundId: string): SoundCategory {
    return this.categories.get(soundId) ?? "sfx";
  }

  public setControllerSounds(
    send: ((sound: SoundSignalPayload, targetId?: string) => void) | null,
  ) {
    this.sendToControllers = send;
  }

  public async init(): Promise<boolean> {
    if (!this.started) {
      this.started = true;
      this.createSounds();
    }

    if (!Howler.ctx) {
      return false;
    }

    if (Howler.ctx.state === "suspended") {
      try {
        await Howler.ctx.resume();
      } catch {
        return false;
      }
    }

    return Howler.ctx.state === "running";
  }

  public isReady(): boolean {
    return Howler.ctx !== null && Howler.ctx.state === "running";
  }

  /** Registers sounds; they load once audio starts, which creates the page's shared audio context. */
  public load(manifest: SoundManifest) {
    this.manifest = { ...this.manifest, ...manifest };

    Object.entries(manifest).forEach(([key, config]) => {
      if (!this.sounds.has(key))
        this.categories.set(key, detectSoundCategory(config));
    });

    if (this.started) this.createSounds();
  }

  private createSounds() {
    Object.entries(this.manifest).forEach(([key, config]) => {
      if (this.sounds.has(key)) return;

      const baseVolume = config.volume ?? 1;
      const effectiveVolume = effectiveAudioVolume(
        this.audioSettings,
        this.getCategory(key),
      );

      const sound = new Howl({
        src: config.src,
        volume: baseVolume * effectiveVolume,
        loop: config.loop ?? false,
        html5: config.html5 ?? false,
        sprite: config.sprite,
        preload: true,
      });

      this.sounds.set(key, sound);
    });
  }

  public applyAudioLevels(settings: AirJamAudioLevels) {
    this.audioSettings = settings;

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
      const category = this.categories.get(soundId) ?? "sfx";
      const config = this.manifest[soundId];
      const baseVolume = config?.volume ?? 1;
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

    void this.init();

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
    if (!this.isReady()) {
      return null;
    }

    const sound = this.sounds.get(id);
    if (!sound) {
      console.warn(`Sound "${id}" not found`);
      return null;
    }

    const category = this.getCategory(id);
    const config = this.manifest[id];
    const baseVolume = config?.volume ?? 1;
    const effectiveVolume = effectiveAudioVolume(this.audioSettings, category);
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
    void this.init();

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

    if (durationMs <= 0) {
      sound.stop(soundId);
      this.activeSoundIds.delete(soundId);
      return;
    }

    const config = this.manifest[id];
    const category = this.getCategory(id);
    const fromVolume =
      (config?.volume ?? 1) *
      effectiveAudioVolume(this.audioSettings, category);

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
      sound?.mute(muted, soundId);
      return;
    }

    this._muted = muted;
    Howler.mute(muted);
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
