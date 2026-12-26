import { useEffect, useState, type JSX, type ReactNode } from "react";
import type { RoomNotice } from "../core/room-situation";

type NoticeLayout = "cover" | "float" | "card";
type Said = Pick<RoomNotice, "title" | "detail" | "waiting" | "action">;

export interface RoomNoticeLayerProps {
  /** What to say; null fades the last notice away. */
  notice: Said | null;
  /**
   * `cover` stands in front of a surface that is no use right now; `float`
   * sits over the bottom edge of one that still is, and `card` in the middle
   * of one that stands still.
   */
  layout?: NoticeLayout;
  onAction?: () => void;
  /** A quieter way out beside the action. */
  secondary?: { label: string; onPress: () => void };
  /** Between the words and the action, such as a code to scan. */
  children?: ReactNode;
}

const LEAVE_MS = 180;

// Drawn with its own rules rather than a game's stylesheet: every game shows
// it, whatever that game styles with.
const styles = `
.airjam-notice{position:absolute;inset:0;z-index:2147482000;display:flex;align-items:center;justify-content:center;box-sizing:border-box;padding:max(24px,env(safe-area-inset-top)) 24px max(24px,env(safe-area-inset-bottom));color:#fff;opacity:0;transition:opacity ${LEAVE_MS}ms ease-out;-webkit-user-select:none;user-select:none;pointer-events:none}
.airjam-notice *{box-sizing:border-box}
.airjam-notice[data-shown=true]{opacity:1;transition-duration:260ms}
.airjam-notice[data-layout=cover]{background:rgb(5 5 8/.88);-webkit-backdrop-filter:blur(20px);backdrop-filter:blur(20px)}
.airjam-notice[data-layout=cover][data-shown=true]{pointer-events:auto}
.airjam-notice[data-layout=float]{align-items:flex-end;padding-bottom:max(32px,env(safe-area-inset-bottom))}
.airjam-notice[data-layout=card]{background:rgb(5 5 8/.4)}
.airjam-notice-body{display:flex;flex-direction:column;align-items:center;max-width:min(54rem,100%);text-align:center;transform:translateY(8px);transition:transform 260ms cubic-bezier(.23,1,.32,1)}
.airjam-notice[data-shown=true] .airjam-notice-body{transform:none}
.airjam-notice:not([data-layout=cover]) .airjam-notice-body{padding:18px 28px;border-radius:20px;background:rgb(18 18 23/.94);box-shadow:0 0 0 1px rgb(255 255 255/.09),0 20px 60px rgb(0 0 0/.5)}
.airjam-notice-dot{width:10px;height:10px;margin-bottom:22px;border-radius:50%;background:#00d3f3;box-shadow:0 0 18px rgb(0 211 243/.55);animation:airjam-notice-breathe 2.2s ease-in-out infinite}
.airjam-notice:not([data-layout=cover]) .airjam-notice-dot{display:none}
.airjam-notice-title{margin:0;font-size:clamp(1.375rem,3vw,4rem);line-height:1.2;font-weight:600;letter-spacing:-.015em;text-wrap:balance}
.airjam-notice-detail{max-width:100%;margin:.6em 0 0;overflow-wrap:anywhere;font-size:clamp(1.0625rem,1.6vw,2.125rem);line-height:1.5;color:rgb(255 255 255/.68);text-wrap:balance}
.airjam-notice[data-layout=card] .airjam-notice-body{background:#121217;padding:clamp(24px,3vw,56px) clamp(32px,4vw,80px)}
.airjam-notice[data-layout=float] .airjam-notice-title{font-size:clamp(1.125rem,1.7vw,2.25rem)}
.airjam-notice[data-layout=float] .airjam-notice-detail{margin-top:.3em;font-size:clamp(.9375rem,1.25vw,1.625rem)}
.airjam-notice-action{min-height:52px;margin-top:30px;padding:0 30px;border:0;border-radius:16px;background:#fff;color:#0a0a0c;font:600 1.0625rem/1 inherit;font-family:inherit;cursor:pointer;touch-action:manipulation;transition:transform 120ms ease-out,background 120ms ease-out}
.airjam-notice-action:hover{background:#e9e9ee}
.airjam-notice-quiet{margin-top:8px;background:transparent;color:rgb(255 255 255/.72)}
.airjam-notice-quiet:hover{background:rgb(255 255 255/.08);color:#fff}
.airjam-notice-action:active{transform:scale(.97)}
.airjam-notice-action:focus-visible{outline:3px solid #00d3f3;outline-offset:3px}
@keyframes airjam-notice-breathe{50%{opacity:.35;transform:scale(.8)}}
@media (prefers-reduced-motion:reduce){.airjam-notice-body{transform:none;transition:none}.airjam-notice-dot{animation:none}}
`;

/**
 * Says a room notice over whatever the nearest positioned ancestor shows. It
 * fades in, keeps its words while it fades out, and never moves what is under it.
 */
export const RoomNoticeLayer = ({
  notice,
  layout = "cover",
  onAction,
  secondary,
  children,
}: RoomNoticeLayerProps): JSX.Element | null => {
  const [drawn, setDrawn] = useState<{
    notice: Said;
    layout: NoticeLayout;
    children: ReactNode;
  } | null>(null);
  const [shown, setShown] = useState(false);
  const present = notice !== null;
  if (notice && (drawn?.notice !== notice || drawn.layout !== layout))
    setDrawn({ notice, layout, children });
  useEffect(() => {
    if (present) {
      // Painted once transparent, so the first notice fades in too.
      let frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => setShown(true));
      });
      return () => cancelAnimationFrame(frame);
    }
    setShown(false);
    const gone = setTimeout(() => setDrawn(null), LEAVE_MS);
    return () => clearTimeout(gone);
  }, [present]);

  if (!drawn) return null;
  const said = notice ?? drawn.notice;
  return (
    <div
      className="airjam-notice"
      data-layout={drawn.layout}
      data-shown={shown && present}
      data-testid="airjam-room-notice"
      role="status"
      aria-live="polite"
    >
      <style>{styles}</style>
      <div className="airjam-notice-body">
        {said.waiting && <span className="airjam-notice-dot" aria-hidden />}
        <p className="airjam-notice-title">{said.title}</p>
        <p className="airjam-notice-detail">{said.detail}</p>
        {present ? children : drawn.children}
        {said.action && onAction && (
          <button
            type="button"
            className="airjam-notice-action"
            onClick={onAction}
          >
            {said.action}
          </button>
        )}
        {secondary && (
          <button
            type="button"
            className="airjam-notice-action airjam-notice-quiet"
            onClick={secondary.onPress}
          >
            {secondary.label}
          </button>
        )}
      </div>
    </div>
  );
};
