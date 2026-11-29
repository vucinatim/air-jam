import { type AudioHandle, type PlayOptions } from "@air-jam/sdk";
import { type HostSfxId } from "../assets";

type HostAudioDriver = Pick<
  AudioHandle<HostSfxId>,
  "init" | "isMuted" | "play" | "stop"
>;

export interface HostAudioFacade {
  init(): Promise<boolean>;
  isMuted(): boolean;
  play(id: HostSfxId, options?: PlayOptions): number | null;
  stop(id?: HostSfxId, soundId?: number): void;
}

export function createHostAudioFacade(audio: HostAudioDriver): HostAudioFacade {
  return {
    init: () => audio.init(),
    isMuted: () => audio.isMuted(),
    play: (id, options) => audio.play(id, options),
    stop: (id, soundId) => audio.stop(id, soundId),
  };
}
