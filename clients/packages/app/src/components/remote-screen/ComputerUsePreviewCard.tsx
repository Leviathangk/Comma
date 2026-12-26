import { useCommaMessages } from "@comma/i18n/react";
import { uiClock } from "@comma/ui/clock";
import { Button } from "@comma/ui/components/Button";
import {
  ArrowUpRightIcon,
  Expand45Icon,
  MacbookIcon,
  Minimize45Icon,
  PanelRightIcon,
  PhoneDynamicIslandIcon,
} from "@comma/ui/components/icons";
import { Tooltip } from "@comma/ui/components/tooltip";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { ScreenStreamState } from "./meshScreenStream";
import { useScreenStreamTarget } from "./remoteScreenStream";
import { useScreenQuality } from "./screenQuality";
import { ScreenStreamStage, type ScreenStreamSource } from "./ScreenStreamStage";
import { useScreenStreamShows } from "./useScreenStreamShows";

// The most room the open card gives its picture: a device's picture is asked at the side that fits it from the start,
// so opening the card opens no new view of the device.
const OPEN_ROOM = { width: 768, height: 440 } as const;

/**
 * The screen an Agent drives, live, as a row of the chat it works in. It rests as a strip: the top of the picture, the
 * app's name and what can be done with it. Opened, the picture takes the chat's width under the same bar. It is one
 * stage in one place either way, so the stream runs on as the card opens and closes. It only looks.
 */
export function ComputerUsePreviewCard({
  appName,
  source,
  open: controlledOpen,
  onOpenChange,
  onExpand,
  onShowWindow,
}: {
  /** The streamed app's name, when the Agent named one. */
  appName: string | undefined;
  source: ScreenStreamSource;
  /** Controlled expanded state; when omitted, the card manages its own open state. */
  open?: boolean | undefined;
  /** Called when the user toggles the card between collapsed and expanded. */
  onOpenChange?: ((open: boolean) => void) | undefined;
  /** Opens the screen in the side panel; absent where there is none. */
  onExpand?: (() => void) | undefined;
  /** Shows the screen in a window of its own, sized by this card's picture; absent where it can have none. */
  onShowWindow?: ((from: Element) => void) | undefined;
}) {
  const messages = useCommaMessages();
  const [target] = useScreenStreamTarget(source.key);
  // The side panel's quality: the same stream when it moves between them.
  const [quality] = useScreenQuality();
  const { locked, title, notice, stage } = useScreenStreamShows({
    target,
    appName,
    dropControl: () => undefined,
  });
  const [state, setState] = useState<ScreenStreamState>("connecting");
  // It shows once its first picture plays, or says why none will, and stays through a reconnect.
  const [ready, setReady] = useState(false);
  const [internalOpen, setInternalOpen] = useState(false);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : internalOpen;
  // Between the two sizes. Only then is a size eased: a chat that is resized takes its picture along at once.
  const [moving, setMoving] = useState(false);
  // The picture's shape, once it has one: the open card takes it.
  const [ratio, setRatio] = useState(16 / 10);
  const card = useRef<HTMLElement>(null);
  // It has come to rest once its size's transitions end, or at once where there are none (reduced motion or jsdom).
  useEffect(() => {
    const element = card.current;
    if (!moving || !element) return undefined;
    const view = element.ownerDocument.defaultView;
    const reduced =
      element.ownerDocument.documentElement.dataset.commaReducedMotion === "true" ||
      view?.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
    if (reduced || typeof element.getAnimations !== "function") {
      setMoving(false);
      return undefined;
    }
    let current = true;
    const settle = () => {
      if (!current) return;
      const animations = element.getAnimations().filter((one) => {
        const property = (one as CSSTransition).transitionProperty;
        return property === "width" || property === "height";
      });
      if (animations.length === 0) {
        setMoving(false);
        return;
      }
      void Promise.allSettled(animations.map((one) => one.finished)).then(() => {
        if (current) setMoving(false);
      });
    };
    const cancel = uiClock.frame(settle, view);
    return () => {
      current = false;
      cancel();
    };
  }, [moving, open]);
  const toggle = () => {
    const next = !open;
    setMoving(true);
    if (!isControlled) setInternalOpen(next);
    onOpenChange?.(next);
  };
  const showWindow = () => {
    if (card.current) onShowWindow?.(card.current);
  };
  const isPhone = Boolean(source.capabilities);
  const DeviceIcon = isPhone ? PhoneDynamicIslandIcon : MacbookIcon;
  const toggleLabel = open
    ? messages.remote_screen_preview_collapse()
    : messages.remote_screen_preview_expand();
  const expandedTitle = notice ?? title;
  const subtitle =
    state === "failed"
      ? messages.remote_screen_failed()
      : (notice ??
        (isPhone
          ? messages.remote_screen_preview_controlling_phone()
          : messages.remote_screen_preview_controlling_computer()));

  return (
    <div className="comma-computer-use-preview" data-pending={!ready} inert={!ready}>
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- the whole strip opens for a pointer; the button in it does the same for a keyboard and a screen reader. */}
      <section
        aria-label={title}
        className="comma-computer-use-preview-card"
        data-moving={moving}
        data-open={open}
        data-testid={ready ? "computer-use-preview" : "computer-use-preview-pending"}
        onClick={(event) => {
          if (
            !open &&
            event.target instanceof Element &&
            !event.target.closest("button")
          )
            toggle();
        }}
        ref={card}
        style={{ "--comma-computer-use-preview-ratio": ratio } as CSSProperties}
      >
        <div
          className="comma-computer-use-preview-picture"
          data-locked={locked}
          data-state={state}
          inert={!open}
        >
          <ScreenStreamStage
            {...stage}
            control={false}
            onShape={setRatio}
            onState={(next) => {
              setState(next);
              if (next !== "connecting") setReady(true);
            }}
            quality={quality}
            room={OPEN_ROOM}
            source={source}
            state={state}
            target={target}
          />
        </div>
        <header className="comma-computer-use-preview-bar">
          <div className="comma-computer-use-preview-name">
            <div className="comma-computer-use-preview-heading">
              <DeviceIcon aria-hidden />
              <strong title={open ? expandedTitle : title}>
                {open ? expandedTitle : title}
              </strong>
            </div>
            {!open ? (
              <span className="comma-computer-use-preview-subtitle" title={subtitle}>
                {subtitle}
              </span>
            ) : null}
          </div>
          <div className="comma-computer-use-preview-actions">
            {!onShowWindow ? null : open ? (
              <Button hierarchy="tertiary-gray" onPress={showWindow} size="small">
                {messages.window_show()}
              </Button>
            ) : (
              <Tooltip content={messages.window_show()} placement="top">
                <Button
                  aria-label={messages.window_show()}
                  hierarchy="tertiary-gray"
                  iconLeading={<ArrowUpRightIcon aria-hidden />}
                  iconOnly
                  onPress={showWindow}
                  size="small"
                />
              </Tooltip>
            )}
            {open && onExpand ? (
              <Tooltip content={messages.remote_screen_expand()} placement="top">
                <Button
                  aria-label={messages.remote_screen_expand()}
                  hierarchy="tertiary-gray"
                  iconLeading={<PanelRightIcon aria-hidden />}
                  iconOnly
                  onPress={onExpand}
                  size="small"
                />
              </Tooltip>
            ) : null}
            <Tooltip content={toggleLabel} key="toggle" placement="top">
              <Button
                aria-label={toggleLabel}
                hierarchy="tertiary-gray"
                iconLeading={
                  open ? <Minimize45Icon aria-hidden /> : <Expand45Icon aria-hidden />
                }
                iconOnly
                onPress={toggle}
                size="small"
              />
            </Tooltip>
          </div>
        </header>
      </section>
    </div>
  );
}
