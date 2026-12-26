import { z } from "zod";

/** Asked for the address a page has on the internet, which is all it learns. */
const ADDRESS_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.cloudflare.com:3478" },
];

const signalSchema = z.union([
  z.object({
    description: z.object({
      type: z.enum(["offer", "answer"]),
      sdp: z.string(),
    }),
  }),
  z.object({
    candidate: z.object({
      candidate: z.string(),
      sdpMid: z.string().nullish(),
      sdpMLineIndex: z.number().nullish(),
      usernameFragment: z.string().nullish(),
    }),
  }),
]);
type Signal = z.infer<typeof signalSchema>;

export interface Introduction {
  readonly line: RTCPeerConnection;
  /** Takes the other side's words, in the order they were said. */
  hear(words: string): Promise<void>;
  /** Makes the first step. The other side answers by itself. */
  offer(): Promise<void>;
}

/** One side of finding a direct line to another page, with somebody in between who passes words on. */
export const introduceTo = (tell: (words: string) => void): Introduction => {
  const line = new RTCPeerConnection({ iceServers: ADDRESS_SERVERS });
  const say = (signal: Signal) => tell(JSON.stringify(signal));
  const sayDescription = async () => {
    await line.setLocalDescription();
    const { type, sdp } = line.localDescription!;
    if (type === "offer" || type === "answer")
      say({ description: { type, sdp } });
  };
  line.onicecandidate = ({ candidate }) => {
    if (candidate)
      say({ candidate: candidate.toJSON() as { candidate: string } });
  };
  let before = Promise.resolve();
  return {
    line,
    offer: sayDescription,
    async hear(words) {
      const signal = signalSchema.parse(JSON.parse(words));
      const take = async () => {
        if (line.signalingState === "closed") return;
        if ("candidate" in signal)
          return line.addIceCandidate(signal.candidate);
        await line.setRemoteDescription(signal.description);
        if (signal.description.type === "offer") await sayDescription();
      };
      before = before.then(take);
      return before;
    },
  };
};
