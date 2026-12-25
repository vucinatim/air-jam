import { emitAirJamDiagnostic } from "../diagnostics";
import { utf8ByteLength, type RoomLimits } from "../room-protocol";

/**
 * Whether the room takes a text frame this large. The room closes a device
 * that sends a larger one for good, so a session leaves it unsent instead.
 */
export const fitsFrame = (
  text: string,
  limits: RoomLimits,
  what: string,
): boolean => {
  const bytes = utf8ByteLength(text);
  if (bytes <= limits.frameBytes) return true;
  emitAirJamDiagnostic({
    code: "AJ_FRAME_TOO_LARGE",
    severity: "error",
    message: `A ${what} of ${bytes} bytes was not sent: a room takes at most ${limits.frameBytes}.`,
    details: { bytes, frameBytes: limits.frameBytes },
  });
  return false;
};
