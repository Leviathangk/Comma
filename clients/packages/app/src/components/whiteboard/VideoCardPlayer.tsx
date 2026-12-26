/**
 * The hover player along the bottom of a video card (`whiteboard-contract.md`
 * v6 §8): play/pause, a scrub track, the time and mute, over a dark scrim.
 *
 * The panel places the outer box on the card's screen rect in its overlay
 * sync, so it follows zoom and pan without a React render. Playback moves the
 * progress and the time through `handleRef.setTime`; a paused card runs no
 * frame loop and no timer. The time hides on cards narrower than 260px
 * through a container query.
 */
import { useCommaMessages } from "@comma/i18n/react";
import {
  PauseIcon,
  PlayIcon,
  VolumeOffIcon,
  VolumeUpIcon,
} from "@comma/ui/components/icons";
import { cx } from "@comma/ui/components/utils";
import {
  memo,
  useLayoutEffect,
  useRef,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
} from "react";
import { formatVideoTime } from "./engine/schema";

/** Height of the player strip along the card's bottom edge. */
export const VIDEO_CARD_PLAYER_H = 40;
/** The card's smallest on-screen size that still shows the player. */
export const VIDEO_CARD_PLAYER_MIN_W = 180;
export const VIDEO_CARD_PLAYER_MIN_H = 100;

export interface VideoCardPlayerHandle {
  /** Moves progress and time without a React render (playback frames). */
  setTime: (ms: number) => void;
}

export interface VideoCardPlayerProps {
  handleRef?: RefObject<VideoCardPlayerHandle | null> | undefined;
  startMs: number;
  endMs: number;
  /** Settled position (source time in ms) while no frame loop runs. */
  currentTimeMs: number;
  isPlaying: boolean;
  muted: boolean;
  /** Any press on the player: the panel selects the card first. */
  onActivate: () => void;
  onTogglePlay: () => void;
  onToggleMute: () => void;
  /** Live seek while dragging (source time in ms). */
  onSeek: (ms: number) => void;
  /** Drag ended (up or cancel) at this source time. */
  onSeekEnd: (ms: number) => void;
  onScrubbingChange: (scrubbing: boolean) => void;
}

const stop = (e: SyntheticEvent) => e.stopPropagation();

function CardPlayerButton({
  label,
  pressed,
  testId,
  onActivate,
  onPress,
  children,
}: {
  label: string;
  pressed?: boolean | undefined;
  testId: string;
  onActivate: () => void;
  onPress: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      {...(pressed === undefined ? {} : { "aria-pressed": pressed })}
      data-testid={testId}
      className="flex size-[26px] shrink-0 items-center justify-center rounded-md text-white outline-none hover:bg-[rgba(255,255,255,0.14)] focus-visible:shadow-[inset_0_0_0_1.5px_rgba(255,255,255,0.72)]"
      onClick={(e) => {
        e.stopPropagation();
        onActivate();
        onPress();
      }}
    >
      {children}
    </button>
  );
}

export const VideoCardPlayer = memo(function VideoCardPlayer({
  handleRef,
  startMs,
  endMs,
  currentTimeMs,
  isPlaying,
  muted,
  onActivate,
  onTogglePlay,
  onToggleMute,
  onSeek,
  onSeekEnd,
  onScrubbingChange,
}: VideoCardPlayerProps) {
  const messages = useCommaMessages();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const currentRef = useRef<HTMLSpanElement | null>(null);
  const dragRef = useRef<{ pointerId: number; ms: number } | null>(null);
  const span = Math.max(0, endMs - startMs);

  const applyTime = (ms: number) => {
    const root = rootRef.current;
    if (!root) return;
    const clamped = Math.max(
      startMs,
      Math.min(endMs, Number.isFinite(ms) ? ms : startMs)
    );
    const frac = span > 0 ? (clamped - startMs) / span : 0;
    root.style.setProperty("--wb-card-progress", String(frac));
    if (currentRef.current) {
      currentRef.current.textContent = formatVideoTime(clamped - startMs);
    }
  };
  const applyTimeRef = useRef(applyTime);
  applyTimeRef.current = applyTime;

  useLayoutEffect(() => {
    if (!handleRef) return undefined;
    handleRef.current = {
      setTime: (ms) => {
        if (dragRef.current) return;
        applyTimeRef.current(ms);
      },
    };
    return () => {
      handleRef.current = null;
    };
  }, [handleRef]);

  // Settled time from props (a drag owns the position while it runs)
  useLayoutEffect(() => {
    if (!dragRef.current) applyTime(currentTimeMs);
  });

  const msAt = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || span <= 0) return startMs;
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return Math.round(startMs + frac * span);
  };

  const beginDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.button !== 0 || span <= 0 || dragRef.current) return;
    onActivate();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const ms = msAt(e.clientX);
    dragRef.current = { pointerId: e.pointerId, ms };
    rootRef.current?.setAttribute("data-scrubbing", "");
    onScrubbingChange(true);
    applyTime(ms);
    onSeek(ms);
  };
  const moveDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const ms = msAt(e.clientX);
    if (ms === drag.ms) return;
    drag.ms = ms;
    applyTime(ms);
    onSeek(ms);
  };
  const endDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    rootRef.current?.removeAttribute("data-scrubbing");
    onScrubbingChange(false);
    onSeekEnd(drag.ms);
  };

  return (
    <div
      ref={rootRef}
      data-testid="whiteboard-video-card-player"
      className="group/player @container pointer-events-auto absolute inset-x-0 bottom-0 flex items-center gap-1.5 px-2"
      style={{
        height: VIDEO_CARD_PLAYER_H,
        background:
          "linear-gradient(to top, rgba(17,19,24,0.72), rgba(17,19,24,0.28) 65%, transparent)",
      }}
      onPointerDown={(e) => {
        e.stopPropagation();
        onActivate();
      }}
      onPointerUp={stop}
      onPointerMove={stop}
    >
      <CardPlayerButton
        label={
          isPlaying
            ? messages.whiteboard_video_pause()
            : messages.whiteboard_video_play()
        }
        testId="whiteboard-video-card-play"
        onActivate={onActivate}
        onPress={onTogglePlay}
      >
        {isPlaying ? <PauseIcon className="size-4" /> : <PlayIcon className="size-4" />}
      </CardPlayerButton>
      <div
        ref={trackRef}
        data-testid="whiteboard-video-card-track"
        className="relative flex h-5 min-w-0 flex-1 touch-none items-center"
        style={{ cursor: span > 0 ? "pointer" : "default" }}
        onPointerDown={beginDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
      >
        <span className="relative h-[3px] w-full overflow-hidden rounded-full bg-[rgba(255,255,255,0.3)] transition-[height] duration-100 group-hover/player:h-1 group-data-[scrubbing]/player:h-1">
          <span
            className="absolute inset-y-0 left-0 bg-white"
            style={{ width: "calc(var(--wb-card-progress, 0) * 100%)" }}
          />
        </span>
        <span
          className="pointer-events-none absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white opacity-0 shadow-sm group-hover/player:opacity-100 group-data-[scrubbing]/player:opacity-100"
          style={{ left: "calc(var(--wb-card-progress, 0) * 100%)" }}
        />
      </div>
      <span
        className={cx(
          "shrink-0 text-[11px] font-medium whitespace-nowrap tabular-nums",
          "@max-[259px]:hidden"
        )}
        data-testid="whiteboard-video-card-time"
      >
        <span ref={currentRef} className="text-[rgba(255,255,255,0.92)]">
          {formatVideoTime(0)}
        </span>
        <span className="text-[rgba(255,255,255,0.68)]">
          {` / ${formatVideoTime(span)}`}
        </span>
      </span>
      <CardPlayerButton
        label={
          muted ? messages.whiteboard_video_unmute() : messages.whiteboard_video_mute()
        }
        pressed={muted}
        testId="whiteboard-video-card-mute"
        onActivate={onActivate}
        onPress={onToggleMute}
      >
        {muted ? (
          <VolumeOffIcon className="size-4" />
        ) : (
          <VolumeUpIcon className="size-4" />
        )}
      </CardPlayerButton>
    </div>
  );
});
