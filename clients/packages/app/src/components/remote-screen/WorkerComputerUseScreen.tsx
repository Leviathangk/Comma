import {
  createContext,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { useActiveWorkspaceId } from "../activeWorkspace";
import {
  screenPageId,
  useOptionalChatSidebar,
  type ChatSidebarHost,
  type ChatSidebarScreenPage,
} from "../chat-sidebar/ChatSidebarContext";
import { useChatProductLease } from "../chat/ChatProvider";
import type { ActivityFocus } from "../chat/thread/activity/activityFocus";
import { useOptionalCommaClientSettings } from "../commaClientSettings";
import { usePresentedRecords } from "../chat/session-history/SessionHistory";
import { sessionHistoryEntries } from "../chat/session-history/model/sessionHistoryEntries";
import { useHistoryRecords } from "../chat/session-history/model/sessionHistoryLive";
import {
  useSessionHistory,
  type SessionHistoryInput,
} from "../chat/session-history/useSessionHistory";
import { openComputerUseSession } from "./computerUseSession";
import { ComputerUsePreviewCard } from "./ComputerUsePreviewCard";
import { openScreenWindow, useInScreenWindow } from "./screenWindows";
import { useDeviceScreenSource } from "./useDeviceScreenSource";
import { useScreenDevicesEnabled, useScreenListing } from "./useScreenListing";

type ScreenClaimEntry = { order: number; pageId: string };

type ScreenClaimRegistry = {
  claim(candidateKey: string, order: number, pageId: string): void;
  release(candidateKey: string): void;
  ownerOf(pageId: string): string | undefined;
  subscribe(listener: () => void): () => void;
};

function createScreenClaimRegistry(): ScreenClaimRegistry {
  const entries = new Map<string, ScreenClaimEntry>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    claim(candidateKey, order, pageId) {
      const prev = entries.get(candidateKey);
      if (prev && prev.order === order && prev.pageId === pageId) return;
      entries.set(candidateKey, { order, pageId });
      notify();
    },
    release(candidateKey) {
      if (!entries.delete(candidateKey)) return;
      notify();
    },
    ownerOf(pageId) {
      let winner: string | undefined;
      let bestOrder = Number.POSITIVE_INFINITY;
      for (const [key, entry] of entries) {
        if (entry.pageId === pageId && entry.order < bestOrder) {
          bestOrder = entry.order;
          winner = key;
        }
      }
      return winner;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const ScreenClaimContext = createContext<ScreenClaimRegistry | null>(null);

const noopSubscribe = () => () => undefined;

function useClaimScreen(
  candidateKey: string,
  order: number,
  pageId: string,
  active: boolean
): boolean {
  const registry = useContext(ScreenClaimContext);
  useLayoutEffect(() => {
    if (!registry) return undefined;
    if (!active) {
      registry.release(candidateKey);
      return undefined;
    }
    registry.claim(candidateKey, order, pageId);
    return () => {
      registry.release(candidateKey);
    };
  }, [registry, candidateKey, order, pageId, active]);

  const owner = useSyncExternalStore(
    registry ? registry.subscribe : noopSubscribe,
    () => (registry && active ? registry.ownerOf(pageId) : undefined),
    () => undefined
  );
  return active && owner === candidateKey;
}

/**
 * Unified single mount point for inline Computer Use previews in a chat: combines the active participant and any
 * working focus tasks, deduplicates by `conversationId`, and claims each resolved `screenPageId` in priority order so
 * two tasks driving the same device/app never render two live cards concurrently.
 */
export const FocusComputerUseScreens = memo(function FocusComputerUseScreens({
  activeParticipant,
  focus,
}: {
  activeParticipant?: SessionHistoryInput | undefined;
  focus?: ActivityFocus | undefined;
}) {
  const lease = useChatProductLease();
  const settings = useOptionalCommaClientSettings();
  const registry = useMemo(() => createScreenClaimRegistry(), []);
  const candidates = useMemo(() => {
    const out: SessionHistoryInput[] = [];
    const seen = new Set<string>();
    if (activeParticipant) {
      seen.add(activeParticipant.conversationId);
      out.push(activeParticipant);
    }
    if (focus) {
      for (const task of focus.tasks) {
        if (!task.worker || seen.has(task.conversationId)) continue;
        seen.add(task.conversationId);
        out.push({
          groupId: focus.groupId,
          conversationId: task.conversationId,
          participantId: task.worker.participantId,
        });
      }
    }
    return out;
  }, [activeParticipant, focus]);

  if (!lease || !settings?.computerUseScreenEnabled || candidates.length === 0)
    return null;

  return (
    <ScreenClaimContext.Provider value={registry}>
      {candidates.map((candidate, order) => (
        <WorkerComputerUseScreen
          candidateKey={candidate.conversationId}
          history={candidate}
          key={candidate.conversationId}
          order={order}
        />
      ))}
    </ScreenClaimContext.Provider>
  );
});

/**
 * While an Agent drives an app on a computer through computer use, shows that
 * app live in a card at the end of the chat, where this is mounted. It goes
 * when the Agent's session ends. While the screen has a tab in the open side
 * panel, shown or not, it lives there and there is no card. The panel closed,
 * the card shows it again.
 */
function WorkerComputerUseScreen({
  history,
  candidateKey,
  order,
}: {
  history: SessionHistoryInput;
  candidateKey: string;
  order: number;
}) {
  const sidebar = useOptionalChatSidebar();
  const workspace = useActiveWorkspaceId();
  const { snapshot } = useSessionHistory(history, "latest");
  const records = useHistoryRecords(snapshot);
  const items = usePresentedRecords(records);
  const session = useMemo(
    () => openComputerUseSession(sessionHistoryEntries(records, items)),
    [records, items]
  );
  const device = session?.device;
  const apps = session?.apps.join("\n") ?? "";
  const screenId = session?.screen;
  // Identity for preserving open state across sidebar/window round-trips and `apps` updates; excludes `apps`.
  const sessionKey = device !== undefined ? `${device}\n${screenId ?? ""}` : "";
  const [openState, setOpenState] = useState<{ key: string; open: boolean }>({
    key: "",
    open: false,
  });
  useEffect(() => {
    if (openState.key !== sessionKey) {
      setOpenState({ key: sessionKey, open: false });
    }
  }, [sessionKey, openState.key]);
  const open =
    sessionKey !== "" && openState.key === sessionKey ? openState.open : false;
  const onOpenChange = (next: boolean) => setOpenState({ key: sessionKey, open: next });

  if (!workspace || device === undefined) return null;

  const host = sidebar?.activeHost ?? {
    workspaceId: workspace,
    groupId: history.groupId,
    conversationId: history.conversationId,
  };
  const inPanel = (id: string) =>
    sidebar?.isOpen === true &&
    sidebar.activeSession?.screenPages?.some((openPage) => openPage.id === id) === true;
  // A leased Android device: shown as the computer lists it.
  if (screenId)
    return (
      <LeasedScreenCard
        candidateKey={candidateKey}
        device={device}
        host={host}
        inPanel={inPanel}
        key={sessionKey}
        onOpenChange={onOpenChange}
        onOpenScreen={
          sidebar ? (target) => sidebar.openScreen(host, target) : undefined
        }
        open={open}
        order={order}
        screenId={screenId}
        workspace={workspace}
      />
    );
  const target = {
    device,
    apps: apps ? apps.split("\n") : [],
    workspaceId: workspace,
  };
  const page = { ...target, id: screenPageId(target), host };
  return (
    <ScreenCard
      candidateKey={candidateKey}
      inPanel={inPanel(page.id)}
      key={sessionKey}
      onExpand={sidebar ? () => sidebar.openScreen(host, target) : undefined}
      onOpenChange={onOpenChange}
      open={open}
      order={order}
      page={page}
    />
  );
}

function LeasedScreenCard({
  workspace,
  device,
  screenId,
  host,
  inPanel,
  open,
  onOpenChange,
  onOpenScreen,
  candidateKey,
  order,
}: {
  workspace: string;
  device: string;
  screenId: string;
  host: ChatSidebarHost;
  inPanel(id: string): boolean;
  open: boolean;
  onOpenChange(open: boolean): void;
  onOpenScreen?:
    | ((target: Omit<ChatSidebarScreenPage, "id" | "host">) => void)
    | undefined;
  candidateKey: string;
  order: number;
}) {
  const { screens } = useScreenListing(workspace, device, useScreenDevicesEnabled());
  const screen = screens.find((one) => one.id === screenId);
  if (!screen) return null;
  const target = { device, apps: [], workspaceId: workspace, screen };
  const page = { ...target, id: screenPageId(target), host };
  return (
    <ScreenCard
      candidateKey={candidateKey}
      inPanel={inPanel(page.id)}
      onExpand={onOpenScreen ? () => onOpenScreen(target) : undefined}
      onOpenChange={onOpenChange}
      open={open}
      order={order}
      page={page}
    />
  );
}

function ScreenCard({
  page,
  inPanel,
  open,
  onOpenChange,
  onExpand,
  candidateKey,
  order,
}: {
  page: ChatSidebarScreenPage;
  inPanel: boolean;
  open: boolean;
  onOpenChange(open: boolean): void;
  onExpand?: (() => void) | undefined;
  candidateKey: string;
  order: number;
}) {
  const inWindow = useInScreenWindow(page.id);
  const claimed = useClaimScreen(candidateKey, order, page.id, !(inPanel || inWindow));
  if (inPanel || inWindow || !claimed) return null;
  return (
    <LiveScreenCard
      onExpand={onExpand}
      onOpenChange={onOpenChange}
      open={open}
      page={page}
    />
  );
}

function LiveScreenCard({
  page,
  open,
  onOpenChange,
  onExpand,
}: {
  page: ChatSidebarScreenPage;
  open: boolean;
  onOpenChange(open: boolean): void;
  onExpand?: (() => void) | undefined;
}) {
  const { workspaceId, device, apps, screen } = page;
  const source = useDeviceScreenSource(workspaceId, device, apps, screen);
  return (
    <ComputerUsePreviewCard
      appName={screen ? screen.title : apps.length ? apps.join(", ") : undefined}
      onExpand={onExpand}
      onOpenChange={onOpenChange}
      onShowWindow={(from) => void openScreenWindow(page, { from })}
      open={open}
      source={source}
    />
  );
}
