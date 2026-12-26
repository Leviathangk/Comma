import "@comma/ui/styles.css";
import "@comma/app/styles.css";
import { act, cleanup, fireEvent, render, screen } from "@comma/test-utils/render";
import { createScriptedCore } from "@comma/test-utils/scripted-core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ComputerUsePreviewCard } from "../ComputerUsePreviewCard";
import { openMeshScreenStream } from "../meshScreenStream";
import type { ScreenStreamSource } from "../ScreenStreamStage";
import type { useScreenCase } from "../useScreenCase";

// The card with a real picture and a real layout: when it shows, that one stream runs through both sizes, and that it
// stays within a narrow chat.

vi.mock("../meshScreenStream", () => ({ openMeshScreenStream: vi.fn() }));

let mockCased: ReturnType<typeof useScreenCase> = undefined;
vi.mock("../useScreenCase", () => ({
  useScreenCase: () => mockCased,
}));

type Peer = Parameters<typeof openMeshScreenStream>[0];
let peers: Peer[];
let closed: number;
// (a stream is kept a while after its card goes: each test has its own)
let sources = 0;

beforeEach(() => {
  peers = [];
  closed = 0;
  vi.mocked(openMeshScreenStream).mockImplementation((peer) => {
    peers.push(peer);
    return { send: () => undefined, close: () => void (closed += 1) };
  });
});
afterEach(() => {
  cleanup();
  mockCased = undefined;
  delete document.documentElement.dataset.commaReducedMotion;
});

function mount(
  width: number,
  appName = "Reminders",
  extraSource?: Partial<ScreenStreamSource>
) {
  const core = createScriptedCore();
  render(
    core.wrap(
      <div
        data-testid="chat"
        style={{ width, display: "flex", flexDirection: "column" }}
      >
        <div data-testid="above" style={{ height: 24 }} />
        <ComputerUsePreviewCard
          appName={appName}
          onExpand={() => undefined}
          onShowWindow={() => undefined}
          source={{
            key: `wsp\nmac${++sources}`,
            view: { open: () => new Promise(() => undefined), send: () => undefined },
            ...extraSource,
          }}
        />
      </div>
    )
  );
}

/** A screen of given dimensions (default 16:10) comes to the open stream. */
async function goLive(width = 640, height = 400) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "teal";
  context.fillRect(0, 0, width, height);
  const media = canvas.captureStream();
  const video = document.querySelector("video")!;
  const sized = new Promise((done) =>
    video.addEventListener("resize", done, { once: true })
  );
  await act(async () => {
    peers[0]!.onStream(media);
    peers[0]!.onState("live");
    context.fillRect(0, 0, width, height);
    await sized;
  });
}

/** Waits for the card's sizes to settle. */
async function settled(card: HTMLElement) {
  await act(async () => {
    await Promise.allSettled(
      card.getAnimations({ subtree: true }).map((animation) => animation.finished)
    );
  });
}

const box = (element: Element) => element.getBoundingClientRect();
const button = (name: string) => screen.getByRole("button", { name });

it("takes no room before its first picture, then shows it as a strip", async () => {
  mount(640);
  expect(box(screen.getByTestId("chat")).height).toBe(24);
  expect(screen.queryByRole("button", { name: "Expand preview" })).toBeNull();
  await goLive();
  const card = screen.getByTestId("computer-use-preview");
  await settled(card);
  expect(box(card).height).toBe(64);
  expect(box(card).width).toBe(384);
  // Top breathing room separates the card from the status bubble above it.
  expect(box(card).top - box(screen.getByTestId("above")).bottom).toBe(8);
  expect(screen.getByText("Reminders")).toBeVisible();
  expect(screen.getByText("Agent is using this computer")).toBeVisible();
  // What can be done with it is level with the strip's middle.
  const toggle = box(button("Expand preview"));
  expect(toggle.top + toggle.height / 2).toBeCloseTo(box(card).top + 32, 0);
  // The top of the picture, cut at the strip's lower edge, without pillars at its sides,
  // achieved via stage geometry while keeping <video> object-fit: contain throughout.
  const video = card.querySelector("video")!;
  const picture = card.querySelector(".comma-computer-use-preview-picture")!;
  const stage = card.querySelector(".comma-remote-screen-stage")!;
  expect(box(stage).width).toBeGreaterThanOrEqual(96);
  expect(box(stage).height).toBeGreaterThanOrEqual(box(picture).height);
  expect(box(stage).top).toBeCloseTo(box(picture).top, 0);
  expect(getComputedStyle(video).objectFit).toBe("contain");
});

it("opens and closes on the one stream it has", async () => {
  mount(640);
  await goLive();
  const card = screen.getByTestId("computer-use-preview");
  const video = card.querySelector("video")!;
  const media = video.srcObject;
  fireEvent.click(card);
  await settled(card);
  expect(box(card).width).toBe(640);
  expect(screen.queryByText("Agent is using this computer")).toBeNull();
  expect(box(video).width).toBeGreaterThan(500);
  // The whole picture shows, in its own shape.
  expect(box(video).width / box(video).height).toBeCloseTo(1.6, 1);
  fireEvent.click(button("Collapse preview"));
  await settled(card);
  expect(box(card).height).toBe(64);
  expect(box(card).width).toBe(384);
  expect(screen.getByText("Agent is using this computer")).toBeVisible();
  expect(card.querySelector("video")).toBe(video);
  expect(video.srcObject).toBe(media);
  expect(video.paused).toBe(false);
  expect(peers).toHaveLength(1);
  expect(closed).toBe(0);
});

it("is at rest at once under reduced motion, the whole picture shown", async () => {
  document.documentElement.dataset.commaReducedMotion = "true";
  mount(640);
  await goLive();
  const card = screen.getByTestId("computer-use-preview");
  await act(async () => void fireEvent.click(card));
  expect(box(card).height).toBeGreaterThan(400);
  expect(getComputedStyle(card.querySelector("video")!).objectFit).toBe("contain");
});

it("stays within a narrow chat, its actions in reach", async () => {
  mount(280, "A computer app with a name that is longer than the chat is wide");
  await goLive();
  const chat = screen.getByTestId("chat");
  const card = screen.getByTestId("computer-use-preview");
  const inside = (names: string[]) => {
    expect(chat.scrollWidth).toBeLessThanOrEqual(280);
    expect(card.scrollWidth).toBeLessThanOrEqual(280);
    const edge = box(card);
    for (const name of names) {
      const at = box(button(name));
      expect(at.width).toBeGreaterThanOrEqual(24);
      expect(at.right).toBeLessThanOrEqual(edge.right);
      expect(at.bottom).toBeLessThanOrEqual(edge.bottom);
    }
  };
  await settled(card);
  inside(["Show window", "Expand preview"]);
  fireEvent.click(button("Expand preview"));
  await settled(card);
  inside(["Show window", "Open in side panel", "Collapse preview"]);
});

it("marks the pending wrapper inert and settles data-moving after rapid double toggle", async () => {
  mount(640);
  const pending = screen
    .getByTestId("computer-use-preview-pending")
    .closest(".comma-computer-use-preview")!;
  expect(pending).toHaveAttribute("inert");
  await goLive();
  expect(pending).not.toHaveAttribute("inert");
  const card = screen.getByTestId("computer-use-preview");
  fireEvent.click(button("Expand preview"));
  fireEvent.click(button("Collapse preview"));
  await settled(card);
  if (card.getAttribute("data-moving") !== "false") {
    await act(async () => {
      await new Promise<void>((resolve) => {
        const observer = new MutationObserver(() => {
          if (card.getAttribute("data-moving") === "false") {
            observer.disconnect();
            resolve();
          }
        });
        observer.observe(card, { attributes: true, attributeFilter: ["data-moving"] });
      });
    });
  }
  expect(card).toHaveAttribute("data-open", "false");
  expect(card).toHaveAttribute("data-moving", "false");
});

it("top-center covers portrait video via stage geometry and morphs continuously without object-fit jump", async () => {
  mount(640, "Pixel 9");
  await goLive(480, 800);
  const card = screen.getByTestId("computer-use-preview");
  await settled(card);
  const picture = card.querySelector(".comma-computer-use-preview-picture")!;
  const stage = card.querySelector(".comma-remote-screen-stage")!;
  const video = card.querySelector("video")!;

  // Collapsed: 480x800 (ratio 0.6) in 96x56 thumbnail -> stage fills 96px width, height 96/0.6 = 160px, top-aligned.
  const picCollapsed = box(picture);
  const stageCollapsed = box(stage);
  expect(stageCollapsed.width).toBeCloseTo(96, 0);
  expect(stageCollapsed.height).toBeCloseTo(160, 0);
  expect(stageCollapsed.top).toBeCloseTo(picCollapsed.top, 0);
  expect(stageCollapsed.left).toBeCloseTo(picCollapsed.left, 0);
  expect(getComputedStyle(video).objectFit).toBe("contain");

  // Expand: stage animates smoothly (no instant jump on the start frame) and settles to fill the expanded picture.
  fireEvent.click(button("Expand preview"));
  const stageStart = box(stage);
  expect(getComputedStyle(video).objectFit).toBe("contain");
  // At transition start, stage width is still near collapsed 96px rather than snapping to 624px immediately.
  expect(stageStart.width).toBeLessThan(200);
  await settled(card);
  const picExpanded = box(picture);
  const stageExpanded = box(stage);
  expect(stageExpanded.width).toBeCloseTo(picExpanded.width, 0);
  expect(stageExpanded.height).toBeCloseTo(picExpanded.height, 0);
  expect(getComputedStyle(video).objectFit).toBe("contain");

  // Collapse back: stage returns smoothly to 96x160 top-aligned.
  fireEvent.click(button("Collapse preview"));
  const stageCollapseStart = box(stage);
  expect(stageCollapseStart.width).toBeGreaterThan(300);
  await settled(card);
  expect(box(stage).width).toBeCloseTo(96, 0);
  expect(box(stage).height).toBeCloseTo(160, 0);
});

it("morphs a plain phone device body (9:20) continuously without first-frame jump on expand or collapse", async () => {
  mount(640, "Pixel 9", {
    capabilities: {
      input: "touch",
      buttons: [],
      poses: [],
      shapes: [
        {
          frame: { width: 450, height: 1000 },
          screen: { x: 0, y: 0, width: 450, height: 1000 },
          corners: [0.1, 0.1, 0.1, 0.1],
        },
      ],
    },
  });
  await goLive(450, 1000);
  const card = screen.getByTestId("computer-use-preview");
  await settled(card);
  const picture = card.querySelector(".comma-computer-use-preview-picture")!;
  const device = card.querySelector(".comma-remote-screen-device")!;
  const deviceScreen = card.querySelector(".comma-remote-screen-device-screen")!;
  expect(device).toHaveAttribute("data-body", "true");
  expect(device).toHaveAttribute("data-case", "false");

  // Collapsed: device screen fills 96px width, top-aligned at picture edge.
  const collapsedScreen = box(deviceScreen);
  expect(collapsedScreen.width).toBeCloseTo(96, 0);
  expect(collapsedScreen.top).toBeCloseTo(box(picture).top, 0);

  // Expand: first frame must stay continuous (no sudden shrink below 88px from bezel/padding jump).
  fireEvent.click(button("Expand preview"));
  const expandFirstFrame = box(deviceScreen);
  expect(expandFirstFrame.width).toBeGreaterThanOrEqual(88);
  expect(expandFirstFrame.width).toBeLessThan(150);
  // Mid-frame: monotonic progression between collapsed and expanded.
  const expandAnims = card.getAnimations({ subtree: true });
  for (const a of expandAnims) {
    a.pause();
    a.currentTime = 50;
  }
  const expandMidFrame = box(deviceScreen);
  for (const a of expandAnims) a.play();
  await settled(card);
  const expandedScreen = box(deviceScreen);
  expect(expandedScreen.width).toBeGreaterThan(150);
  expect(expandedScreen.width).toBeLessThan(240);
  expect(expandMidFrame.width).toBeGreaterThan(expandFirstFrame.width);
  expect(expandMidFrame.width).toBeLessThan(expandedScreen.width);

  // Collapse: first frame must NOT jump to full stage width (> 300px), staying continuous near expandedScreen.
  fireEvent.click(button("Collapse preview"));
  const collapseFirstFrame = box(deviceScreen);
  expect(collapseFirstFrame.width).toBeLessThan(260);
  expect(collapseFirstFrame.width).toBeGreaterThan(140);
  const collapseAnims = card.getAnimations({ subtree: true });
  for (const a of collapseAnims) {
    a.pause();
    a.currentTime = 50;
  }
  const collapseMidFrame = box(deviceScreen);
  for (const a of collapseAnims) a.play();
  await settled(card);
  const collapsedAgain = box(deviceScreen);
  expect(collapsedAgain.width).toBeCloseTo(96, 0);
  expect(collapseMidFrame.width).toBeLessThan(collapseFirstFrame.width);
  expect(collapseMidFrame.width).toBeGreaterThan(collapsedAgain.width);
});

it("morphs a cased iPhone device (data-case=true) continuously without first-frame jump on expand or collapse", async () => {
  mockCased = {
    layout: {
      key: "iphone",
      panel: 0,
      turn: 0,
      frame: { width: 500, height: 1040 },
      screen: { x: 25, y: 20, width: 450, height: 1000 },
      corners: [40, 40, 40, 40],
      shapes: [],
      buttons: [],
    },
    pictures: { frame: "", mask: "", buttons: {} },
  } as unknown as ReturnType<typeof useScreenCase>;
  mount(640, "iPhone 16 Pro", {
    capabilities: { input: "touch", buttons: [], poses: [] },
  });
  await goLive(450, 1000);
  const card = screen.getByTestId("computer-use-preview");
  await settled(card);
  const picture = card.querySelector(".comma-computer-use-preview-picture")!;
  const device = card.querySelector(".comma-remote-screen-device")!;
  const deviceScreen = card.querySelector(".comma-remote-screen-device-screen")!;
  expect(device).toHaveAttribute("data-case", "true");

  // Collapsed: fills 96px thumbnail top-aligned.
  const collapsedScreen = box(deviceScreen);
  expect(collapsedScreen.width).toBeCloseTo(96, 0);
  expect(collapsedScreen.top).toBeCloseTo(box(picture).top, 0);

  // Expand: first frame stays continuous (does not drop below 88px).
  fireEvent.click(button("Expand preview"));
  const expandFirstFrame = box(deviceScreen);
  expect(expandFirstFrame.width).toBeGreaterThanOrEqual(88);
  expect(expandFirstFrame.width).toBeLessThan(150);
  const expandAnims = card.getAnimations({ subtree: true });
  for (const a of expandAnims) {
    a.pause();
    a.currentTime = 50;
  }
  const expandMidFrame = box(deviceScreen);
  for (const a of expandAnims) a.play();
  await settled(card);
  const expandedScreen = box(deviceScreen);
  expect(expandedScreen.width).toBeGreaterThan(150);
  expect(expandedScreen.width).toBeLessThan(240);
  expect(expandMidFrame.width).toBeGreaterThan(expandFirstFrame.width);
  expect(expandMidFrame.width).toBeLessThan(expandedScreen.width);

  // Collapse: first frame stays continuous (does not jump above 260px).
  fireEvent.click(button("Collapse preview"));
  const collapseFirstFrame = box(deviceScreen);
  expect(collapseFirstFrame.width).toBeLessThan(260);
  expect(collapseFirstFrame.width).toBeGreaterThan(140);
  const collapseAnims = card.getAnimations({ subtree: true });
  for (const a of collapseAnims) {
    a.pause();
    a.currentTime = 50;
  }
  const collapseMidFrame = box(deviceScreen);
  for (const a of collapseAnims) a.play();
  await settled(card);
  const collapsedAgain = box(deviceScreen);
  expect(collapsedAgain.width).toBeCloseTo(96, 0);
  expect(collapseMidFrame.width).toBeLessThan(collapseFirstFrame.width);
  expect(collapseMidFrame.width).toBeGreaterThan(collapsedAgain.width);
});
