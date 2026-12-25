import { useEffect, useState, type JSX } from "react";
import { createPortal } from "react-dom";
import { RoomNoticeLayer } from "../components/room-notice-layer";
import { RoomQrCode } from "../components/room-qr-code";
import type { RoomNotice } from "../core/room-situation";
import { useAirJamController } from "../hooks/use-air-jam-controller";
import { useAirJamHost } from "../hooks/use-air-jam-host";
import { useRoomNotice } from "../hooks/use-room-notice";
import {
  readEmbeddedControllerChildSession,
  readEmbeddedHostChildSession,
} from "./embedded-runtime-adapters";

const reload = () => window.location.reload();

/** Over the whole page, above anything the game draws. */
const OverPage = ({ children }: { children: JSX.Element }) =>
  createPortal(
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 2147482000,
        pointerEvents: "none",
        fontFamily:
          'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
      }}
    >
      {children}
    </div>,
    document.body,
  );

/** An embedding shell speaks for the room itself; only a match that waits is the game's to tell. */
const spokenHere = (notice: RoomNotice | null, embedded: boolean) =>
  embedded && notice?.situation.kind !== "waiting" ? null : notice;

/** A match behind the words is worth looking at: its names and scores stay in view. */
const layoutOf = (notice: RoomNotice | null) =>
  notice?.situation.kind === "waiting"
    ? "card"
    : notice?.situation.kind === "reconnecting"
      ? "float"
      : "cover";

/** Whatever somebody does at this screen itself, a key or a touch. */
const onAnyPress = (act: () => void) => {
  window.addEventListener("keydown", act);
  window.addEventListener("pointerdown", act);
  return () => {
    window.removeEventListener("keydown", act);
    window.removeEventListener("pointerdown", act);
  };
};

/** On its own page a game's room can be refused for a reason only its developer can mend, so the notice says it. */
const withReason = (notice: RoomNotice, reason: string): RoomNotice =>
  notice.situation.kind === "unreachable" ||
  (notice.situation.kind === "ended" &&
    notice.situation.reason === "unauthorised")
    ? { ...notice, detail: reason }
    : notice;

/** Says what works at this very screen: a frame gets no keys until somebody clicks into it, and there may be no code to scan. */
const wayOnHere = (notice: RoomNotice, hasCode: boolean): RoomNotice => {
  const framed = window.parent !== window;
  switch (notice.situation.kind) {
    case "waiting":
      return framed
        ? { ...notice, detail: "Tap Continue on a phone, or click here." }
        : notice;
    case "renewed":
      return hasCode
        ? notice
        : {
            ...notice,
            detail: framed ? "Click to go on." : "Press any key to go on.",
          };
    default:
      return notice;
  }
};

/** The room's own words over a game's screen. */
export const ScreenNotice = (): JSX.Element => {
  const [embedded] = useState(() => readEmbeddedHostChildSession() !== null);
  const situation = spokenHere(useRoomNotice(), embedded);
  const { joinUrl, joinUrlStatus, roomId, lastError, resumeRuntime } =
    useAirJamHost();
  const said =
    situation && lastError ? withReason(situation, lastError) : situation;
  const notice = said && wayOnHere(said, joinUrlStatus !== "unavailable");
  const renewed = notice?.situation.kind === "renewed";
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    if (!renewed) return setDismissed(false);
    return onAnyPress(() => setDismissed(true));
  }, [renewed]);
  const waiting = notice?.situation.kind === "waiting";
  useEffect(
    () => (waiting ? onAnyPress(resumeRuntime) : undefined),
    [waiting, resumeRuntime],
  );
  return (
    <OverPage>
      <RoomNoticeLayer
        notice={renewed && dismissed ? null : notice}
        layout={layoutOf(notice)}
        onAction={reload}
      >
        {renewed && joinUrl ? (
          <>
            <RoomQrCode
              value={joinUrl}
              size={640}
              padding={1}
              foregroundColor="#05070a"
              alt={`QR code to join room ${roomId}`}
              style={{
                width: "min(60vw, 40vh)",
                height: "auto",
                aspectRatio: "1 / 1",
                marginTop: 28,
                borderRadius: 24,
                background: "#fff",
                padding: 14,
              }}
            />
            <p
              style={{
                margin: "20px 0 0",
                fontSize: "clamp(2rem, 5vw, 4.5rem)",
                lineHeight: 1,
                fontWeight: 700,
                letterSpacing: "0.12em",
                color: "#00d3f3",
              }}
            >
              {roomId}
            </p>
          </>
        ) : null}
      </RoomNoticeLayer>
    </OverPage>
  );
};

/** The room's own words over a game's controller. */
export const PhoneNotice = (): JSX.Element => {
  const [embedded] = useState(
    () => readEmbeddedControllerChildSession() !== null,
  );
  const notice = spokenHere(useRoomNotice(), embedded);
  const { sendSystemCommand } = useAirJamController();
  return (
    <OverPage>
      <RoomNoticeLayer
        notice={notice && standalonePhoneWords(notice)}
        onAction={
          notice?.situation.kind === "waiting"
            ? () => sendSystemCommand("resume")
            : // The page's address names the room, so loading it again joins afresh.
              reload
        }
      />
    </OverPage>
  );
};

/** A game's own page has nowhere to type a code; the screen's QR code is the way in. */
const standalonePhoneWords = (notice: RoomNotice): RoomNotice =>
  notice.asksForCode
    ? { ...notice, detail: scanInstead(notice.situation) }
    : notice;

const scanInstead = (situation: RoomNotice["situation"]): string => {
  switch (situation.kind) {
    case "screen-away":
      return "Still waiting for it. If it’s back with a new code, scan that one.";
    case "place-freed":
      return "Same code on the big screen? Join again. If it’s a new one, scan it.";
    default:
      return situation.kind === "ended" && situation.reason === "closed"
        ? "If it’s on again, scan the new code it shows."
        : "Scan the code on the big screen again.";
  }
};
