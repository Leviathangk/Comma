import { advance, flush } from "@comma/test-utils/fake-clock";
import { act, fireEvent, render, screen, within } from "@comma/test-utils/render";
import { createScriptedCore, resolvedWorkspace } from "@comma/test-utils/scripted-core";
import { defaultCommaClientSettings } from "@comma/native-bridge";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { testProductLease } from "../../../test/productInboxProjectionHarness";
import {
  ChatSidebarProvider,
  screenPageId,
  useChatSidebar,
  useRegisterChatSidebarHost,
  type ChatSidebarContextValue,
} from "../../chat-sidebar/ChatSidebarContext";
import { ChatProvider } from "../../chat/ChatProvider";
import type { SessionHistoryRecord } from "../../chat/session-history/useSessionHistory";
import { StaticCommaClientSettingsProvider } from "../../commaClientSettings";
import { ComputerUsePreviewCard } from "../ComputerUsePreviewCard";
import {
  closeScreenWindow,
  closeScreenWindows,
  openScreenWindow,
  screenWindowKey,
  SCREEN_WINDOW_NAME_PREFIX,
} from "../screenWindows";
import { FocusComputerUseScreens } from "../WorkerComputerUseScreen";

// jsdom decodes no video, so every stream here ends in its failure: the card shows then as it does with a picture.
// What needs a picture or a layout is in ComputerUsePreviewCard.chromium.test.tsx.

const epoch = 1_788_564_963_000;
const host = { workspaceId: "wsp", groupId: "grp", conversationId: "cnv" };
const history = { groupId: "grp", conversationId: "cnv", participantId: "worker" };
const target = { workspaceId: "wsp", device: "dev_mac", apps: ["Reminders"] };

/** The Agent looked at Reminders on the Mac through computer use, and is still at it. */
const records: SessionHistoryRecord[] = [
  {
    id: "call:request",
    kind: "assistant",
    content: {
      tool_calls: [
        {
          id: "call",
          name: "env.computer_use",
          args: {
            device_id: target.device,
            action: "get_app_state",
            args: { app: "Reminders" },
          },
        },
      ],
    },
    timestamp_ms: epoch,
    execution: {
      id: "call:model",
      lane: "model",
      started_at_ms: epoch - 500,
      observed_at_ms: epoch,
      completed_at_ms: epoch,
      duration_ms: 500,
    },
  },
  {
    id: "call:result",
    kind: "tool",
    content: {
      type: "tool_call_completed",
      tool_call_id: "call",
      status: "completed",
    },
    timestamp_ms: epoch + 1000,
    execution: {
      id: "call",
      lane: "tool",
      started_at_ms: epoch + 100,
      observed_at_ms: epoch + 1000,
      completed_at_ms: epoch + 1000,
      duration_ms: 900,
    },
  },
];

let sidebar: ChatSidebarContextValue;
function Sidebar() {
  useRegisterChatSidebarHost(host);
  sidebar = useChatSidebar();
  return null;
}

/** The chat the Agent works in, as far as the card looks: its session, its side panel and the setting. */
async function chat({ enabled = true } = {}) {
  const core = createScriptedCore({
    values: (topic) =>
      topic.topic === "workspace"
        ? resolvedWorkspace("wsp")
        : topic.topic === "history"
          ? { status: "ready", streamStatus: "live", records, hasOlder: false }
          : undefined,
  });
  const view = render(
    core.wrap(
      <StaticCommaClientSettingsProvider
        settings={{ ...defaultCommaClientSettings, computerUseScreenEnabled: enabled }}
      >
        <ChatProvider productLease={testProductLease}>
          <ChatSidebarProvider>
            <Sidebar />
            <div data-testid="chat">
              <FocusComputerUseScreens activeParticipant={history} />
            </div>
          </ChatSidebarProvider>
        </ChatProvider>
      </StaticCommaClientSettingsProvider>
    )
  );
  await flush(8);
  return view;
}

const card = () => screen.getByTestId("computer-use-preview");
const button = (name: string) => within(card()).queryByRole("button", { name });

let opened: MockInstance<typeof window.open>;
beforeEach(() => {
  // (a browser that refuses the window: only what was asked for matters here)
  opened = vi.spyOn(window, "open").mockReturnValue(null);
});
afterEach(() => {
  closeScreenWindows();
  opened.mockRestore();
});

describe("the computer use preview", () => {
  it("rests as a strip in the chat itself", async () => {
    await chat();
    expect(screen.getByTestId("chat")).toContainElement(card());
    const bar = card().querySelector("header")!;
    expect(within(bar).getByText("Reminders")).toBeVisible();
    // jsdom fails to decode video, so the collapsed subtitle reports the failure while keeping the app name on top.
    expect(within(bar).getByText("Could not show this screen")).toBeVisible();
    expect(button("Expand preview")).toBeVisible();
    expect(button("Show window")).toBeVisible();
    expect(button("Collapse preview")).toBeNull();
    expect(button("Open in side panel")).toBeNull();
  });

  it("is off with its setting", async () => {
    await chat({ enabled: false });
    expect(screen.getByTestId("chat")).toBeEmptyDOMElement();
  });

  it("opens from anywhere on the strip and from its button, and closes from its button alone", async () => {
    await chat();
    fireEvent.click(card());
    expect(button("Collapse preview")).toBeVisible();
    // Open, the card is no button.
    fireEvent.click(card());
    expect(button("Collapse preview")).toBeVisible();

    fireEvent.click(button("Collapse preview")!);
    expect(button("Expand preview")).toBeVisible();
    fireEvent.click(button("Expand preview")!);
    expect(button("Collapse preview")).toBeVisible();
  });

  it("keeps one picture in place as it opens and closes", async () => {
    await chat();
    const video = card().querySelector("video");
    expect(video).not.toBeNull();
    fireEvent.click(button("Expand preview")!);
    expect(card().querySelectorAll("video")).toHaveLength(1);
    expect(card().querySelector("video")).toBe(video);
    fireEvent.click(button("Collapse preview")!);
    expect(card().querySelector("video")).toBe(video);
  });

  it("shows the screen in its own window, without opening", async () => {
    await chat();
    fireEvent.click(button("Show window")!);
    expect(button("Expand preview")).toBeVisible();
    fireEvent.click(button("Expand preview")!);
    fireEvent.click(button("Show window")!);
    const key = screenWindowKey(screenPageId(target));
    expect(opened).toHaveBeenCalledTimes(2);
    for (const [, name] of opened.mock.calls) {
      expect(name).toMatch(new RegExp(`^${SCREEN_WINDOW_NAME_PREFIX}`));
      expect(name).toMatch(new RegExp(`:${key}$`));
    }
  });

  it("goes while the side panel has the screen, and comes back once the panel closes", async () => {
    await chat();
    fireEvent.click(button("Expand preview")!);
    fireEvent.click(button("Open in side panel")!);
    await flush();
    expect(sidebar.isOpen).toBe(true);
    expect(sidebar.activeSession?.screenPages?.map((page) => page.id)).toEqual([
      screenPageId(target),
    ]);
    expect(screen.getByTestId("chat")).toBeEmptyDOMElement();

    act(() => sidebar.toggle(host));
    expect(sidebar.isOpen).toBe(false);
    await flush(8);
    expect(button("Collapse preview")).toBeVisible();
  });

  it("has only the ways out it is given", async () => {
    const core = createScriptedCore();
    render(
      core.wrap(
        <ComputerUsePreviewCard
          appName="Reminders"
          source={{
            key: "wsp\nalone",
            view: { open: () => new Promise(() => undefined), send: () => undefined },
          }}
        />
      )
    );
    await flush(8);
    fireEvent.click(button("Expand preview")!);
    expect(button("Show window")).toBeNull();
    expect(button("Open in side panel")).toBeNull();
    expect(button("Collapse preview")).toBeVisible();
  });

  it("hides while the screen is open in its own window, and comes back when the window closes", async () => {
    await chat();
    const fakeDocument = document.implementation.createHTMLDocument("screen");
    Object.defineProperty(fakeDocument, "defaultView", { value: window });
    const listeners = new Map<string, () => void>();
    let isClosed = false;
    const fakeWindow = {
      get closed() {
        return isClosed;
      },
      document: fakeDocument,
      focus: vi.fn(),
      close: vi.fn(() => {
        isClosed = true;
        listeners.get("pagehide")?.();
      }),
      addEventListener: vi.fn((event: string, cb: () => void) => {
        listeners.set(event, cb);
      }),
    } as unknown as Window;
    opened.mockReturnValue(fakeWindow);

    const page = { ...target, id: screenPageId(target), host };
    act(() => {
      expect(openScreenWindow(page)).toBe(true);
    });
    expect(screen.getByTestId("chat")).toBeEmptyDOMElement();

    act(() => {
      closeScreenWindow(page.id);
    });
    await flush(8);
    expect(button("Expand preview")).toBeVisible();
  });

  it("lets a leased device card open in the side panel and hides until the panel closes", async () => {
    const leasedRecords: SessionHistoryRecord[] = [
      {
        ...records[0]!,
        content: {
          tool_calls: [
            {
              id: "call",
              name: "env.android",
              args: {
                device_id: "dev_mac",
                action: "start",
                target: "android:emu-1",
              },
            },
          ],
        },
      },
      records[1]!,
    ];
    const leasedScreen = {
      id: "android:emu-1",
      title: "Pixel 9",
      width: 1080,
      height: 2400,
      capabilities: { panels: [], buttons: [], input: "touch", poses: [] },
    };
    const core = createScriptedCore({
      values: (topic) =>
        topic.topic === "workspace"
          ? resolvedWorkspace("wsp")
          : topic.topic === "history"
            ? {
                status: "ready",
                streamStatus: "live",
                records: leasedRecords,
                hasOlder: false,
              }
            : undefined,
      calls: (name) =>
        name === "devices.listScreens"
          ? {
              screens: [leasedScreen],
              avds: [],
              simulators: [],
            }
          : null,
    });
    render(
      core.wrap(
        <StaticCommaClientSettingsProvider
          settings={{
            ...defaultCommaClientSettings,
            computerUseScreenEnabled: true,
          }}
        >
          <ChatProvider productLease={testProductLease}>
            <ChatSidebarProvider>
              <Sidebar />
              <div data-testid="chat">
                <FocusComputerUseScreens activeParticipant={history} />
              </div>
            </ChatSidebarProvider>
          </ChatProvider>
        </StaticCommaClientSettingsProvider>
      )
    );
    await flush(8);
    expect(within(card()).getByText("Pixel 9")).toBeVisible();
    fireEvent.click(button("Expand preview")!);
    expect(button("Open in side panel")).toBeVisible();
    fireEvent.click(button("Open in side panel")!);
    await flush();
    expect(sidebar.isOpen).toBe(true);
    expect(screen.getByTestId("chat")).toBeEmptyDOMElement();

    act(() => sidebar.toggle(host));
    await flush(8);
    // Closing the sidebar restores the card in its previous expanded state.
    expect(button("Collapse preview")).toBeVisible();
  });

  it("deduplicates FocusComputerUseScreens by conversationId and screenPageId, handing off when the owner ends", async () => {
    const core = createScriptedCore({
      values: (topic) => {
        if (topic.topic === "workspace") return resolvedWorkspace("wsp");
        if (topic.topic === "history") {
          return {
            status: "ready",
            streamStatus: "live",
            records,
            hasOlder: false,
          };
        }
        return undefined;
      },
    });
    const focus = {
      mode: "working" as const,
      groupId: "grp",
      tasks: [
        {
          groupId: "grp",
          conversationId: "cnv",
          title: "Active chat",
          worker: {
            participantId: "worker",
            avatarId: "a1",
            name: "Worker",
            active: true,
          },
        },
        {
          groupId: "grp",
          conversationId: "cnv-other",
          title: "Other task on same screen",
          worker: {
            participantId: "worker-2",
            avatarId: "a2",
            name: "Worker 2",
            active: true,
          },
        },
        {
          groupId: "grp",
          conversationId: "cnv-other",
          title: "Other task dup",
          worker: {
            participantId: "worker-2",
            avatarId: "a2",
            name: "Worker 2",
            active: true,
          },
        },
      ],
    };
    const renderTree = (includeActive: boolean) =>
      core.wrap(
        <StaticCommaClientSettingsProvider
          settings={{ ...defaultCommaClientSettings, computerUseScreenEnabled: true }}
        >
          <ChatProvider productLease={testProductLease}>
            <ChatSidebarProvider>
              <Sidebar />
              <FocusComputerUseScreens
                activeParticipant={includeActive ? history : undefined}
                focus={
                  includeActive ? focus : { ...focus, tasks: focus.tasks.slice(1) }
                }
              />
            </ChatSidebarProvider>
          </ChatProvider>
        </StaticCommaClientSettingsProvider>
      );
    const { rerender } = render(renderTree(true));
    await flush(8);
    // Both "cnv" and "cnv-other" drive the same screenPageId (dev_mac / Reminders): only one card renders.
    expect(screen.getAllByTestId("computer-use-preview")).toHaveLength(1);

    // When the first candidate ("cnv") ends, "cnv-other" automatically takes over and renders the card.
    rerender(renderTree(false));
    await flush(8);
    expect(screen.getAllByTestId("computer-use-preview")).toHaveLength(1);
    expect(within(card()).getByText("Reminders")).toBeVisible();
  });

  it("preserves open state across sidebar/window round-trips and apps updates, and resets on session end", async () => {
    const startRecord = (
      id: string,
      action: string,
      apps?: string[]
    ): SessionHistoryRecord[] => [
      {
        id: `${id}:request`,
        kind: "assistant",
        content: {
          tool_calls: [
            {
              id,
              name: "env.computer_use",
              args: {
                device_id: target.device,
                action,
                ...(apps ? { args: { apps } } : {}),
              },
            },
          ],
        },
        timestamp_ms: epoch,
      },
      {
        id: `${id}:result`,
        kind: "tool",
        content: { tool_call_id: id, status: "completed", result: {} },
        timestamp_ms: epoch + 1,
      },
    ];
    let currentRecords: SessionHistoryRecord[] = startRecord("c1", "start", []);
    const core = createScriptedCore({
      values: (topic) => {
        if (topic.topic === "workspace") return resolvedWorkspace("wsp");
        if (topic.topic === "history") {
          return {
            status: "ready",
            streamStatus: "live",
            records: currentRecords,
            hasOlder: false,
          };
        }
        return undefined;
      },
    });
    const fakeDocument = document.implementation.createHTMLDocument("Screen");
    Object.defineProperty(fakeDocument, "defaultView", { value: window });
    let closedFlag = false;
    const listeners = new Map<string, () => void>();
    const popup = {
      get closed() {
        return closedFlag;
      },
      document: fakeDocument,
      focus: vi.fn(),
      close: vi.fn(() => {
        closedFlag = true;
        listeners.get("pagehide")?.();
      }),
      resizeTo: vi.fn(),
      addEventListener: vi.fn((event: string, fn: () => void) => {
        listeners.set(event, fn);
      }),
      removeEventListener: vi.fn((event: string) => {
        listeners.delete(event);
      }),
    } as unknown as Window;
    const openSpy = vi.spyOn(window, "open").mockReturnValue(popup);

    render(
      core.wrap(
        <StaticCommaClientSettingsProvider
          settings={{ ...defaultCommaClientSettings, computerUseScreenEnabled: true }}
        >
          <ChatProvider productLease={testProductLease}>
            <ChatSidebarProvider>
              <Sidebar />
              <div data-testid="chat">
                <FocusComputerUseScreens activeParticipant={history} />
              </div>
            </ChatSidebarProvider>
          </ChatProvider>
        </StaticCommaClientSettingsProvider>
      )
    );
    await flush(8);
    // Expand while apps is empty
    fireEvent.click(button("Expand preview")!);
    expect(button("Collapse preview")).toBeVisible();

    // Update apps from [] -> ["Safari"] while expanded: stays expanded
    currentRecords = [...currentRecords, ...startRecord("c2", "start", ["Safari"])];
    act(() =>
      core.emit("history", {
        status: "ready",
        streamStatus: "live",
        records: currentRecords,
        hasOlder: false,
      })
    );
    await flush(8);
    expect(within(card()).getByText("Safari")).toBeVisible();
    expect(button("Collapse preview")).toBeVisible();

    // Pop out to own window and close window: stays expanded
    const safariTarget = { workspaceId: "wsp", device: "dev_mac", apps: ["Safari"] };
    const safariPage = { ...safariTarget, id: screenPageId(safariTarget), host };
    act(() => {
      expect(openScreenWindow(safariPage)).toBe(true);
    });
    expect(screen.getByTestId("chat")).toBeEmptyDOMElement();
    act(() => closeScreenWindow(safariPage.id));
    await flush(8);
    expect(button("Collapse preview")).toBeVisible();

    // End session and start a new session on the same device: resets to collapsed
    currentRecords = [...currentRecords, ...startRecord("c3", "end")];
    act(() =>
      core.emit("history", {
        status: "ready",
        streamStatus: "live",
        records: currentRecords,
        hasOlder: false,
      })
    );
    await flush(8);
    expect(screen.getByTestId("chat")).toBeEmptyDOMElement();

    currentRecords = [...currentRecords, ...startRecord("c4", "start", ["Safari"])];
    act(() =>
      core.emit("history", {
        status: "ready",
        streamStatus: "live",
        records: currentRecords,
        hasOlder: false,
      })
    );
    await flush(8);
    expect(button("Expand preview")).toBeVisible();
    openSpy.mockRestore();
  });

  it("marks the pending wrapper inert and settles moving after rapid double toggles", async () => {
    const core = createScriptedCore();
    const { container } = render(
      core.wrap(
        <ComputerUsePreviewCard
          appName="Reminders"
          source={{
            key: "wsp\npending-test",
            view: { open: () => new Promise(() => undefined), send: () => undefined },
          }}
        />
      )
    );
    const pendingWrapper = container.querySelector(".comma-computer-use-preview")!;
    expect(pendingWrapper).toHaveAttribute("data-pending", "true");
    expect(pendingWrapper).toHaveAttribute("inert");

    await flush(8);
    expect(pendingWrapper).toHaveAttribute("data-pending", "false");
    expect(pendingWrapper).not.toHaveAttribute("inert");

    // Rapid double toggle settles data-moving to false rather than sticking at true.
    fireEvent.click(button("Expand preview")!);
    fireEvent.click(button("Collapse preview")!);
    await advance(32);
    expect(card()).toHaveAttribute("data-open", "false");
    expect(card()).toHaveAttribute("data-moving", "false");
  });
});
