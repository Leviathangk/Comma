/**
 * Watches the board's own Task for the replies to its in-Task edits (Quick
 * edit, Split layers), `whiteboard-contract.md` v4 §3, and gives the panel the
 * Task's channel to send them on.
 *
 * - One lease on the current Task's channel; no other Task is ever retained.
 * - A placeholder's watermark is its last message in the Task
 *   (`placeholder_node_id="…"`), so a reload or a retry finds it again.
 * - The first agent reply after the watermark that carries images fills the
 *   placeholder (`split_layers` waits for the turn to end so every layer
 *   lands); a turn that ends with no image, or fails, marks it failed.
 */

import { useEffect, useMemo, useRef } from "react";
import type { ChatMessage, ConversationChannelState } from "@comma/core/chat";
import { useChatRegistry } from "../chat/ChatProvider";
import type { ChatChannel } from "../chat/channel/ChatChannel";
import { measureImageBlobDimensions } from "./cropExport";
import type { WhiteboardNode } from "./engine/schema";
import { matchTaskEditReply, messageIndex } from "./taskEdits";
import type { WhiteboardClient } from "./whiteboardApi";

export interface WorkerImageOutput {
  filePath: string;
  mimeType: string;
  sourceMessageId: string;
  sourceAttachmentIndex: number;
  naturalWidth: number;
  naturalHeight: number;
  blob?: Blob | undefined;
}

type TaskSnapshot = Partial<ConversationChannelState> & {
  messages: readonly ChatMessage[];
};

/** Whether the Task's agent is still on its turn. */
export function isTaskTurnInProgress(snap: TaskSnapshot): boolean {
  return Boolean(
    snap.reply?.streaming ||
    snap.reply?.working ||
    snap.reply?.coming ||
    snap.reply?.thinking ||
    snap.assistantDraft?.status === "streaming" ||
    (snap.awaitingReply && !snap.awaitingTimedOut) ||
    snap.participantStatus?.state === "active"
  );
}

export function useWhiteboardTaskWatcher(params: {
  workspaceId: string;
  groupId: string;
  taskConversationId: string;
  /** Running in-Task edits (`quick_edit`, `split_layers`) of the board. */
  pendingNodes: readonly WhiteboardNode[];
  /** Task messages already on the board: never claimed again. */
  usedMessageIds: ReadonlySet<string>;
  /** Placeholders whose message is being prepared or sent: no failure before it shows. */
  isDispatching: (nodeId: string) => boolean;
  onDispatchSeen: (nodeId: string) => void;
  boardClient: WhiteboardClient;
  noImageErrorMessage: string;
  taskFailedErrorMessage: string;
  loadErrorMessage: string;
  onTaskCompleted: (update: {
    nodeId: string;
    taskId: string;
    outputs: WorkerImageOutput[];
  }) => void;
  onTaskFailed: (update: { nodeId: string; taskId: string; error: string }) => void;
}): { getChannel: () => ChatChannel | null; recheck: () => void } {
  const registry = useChatRegistry();
  const channelRef = useRef<ChatChannel | null>(null);
  const settledRef = useRef(new Set<string>());
  const claimedRef = useRef(new Set<string>());
  const paramsRef = useRef(params);
  paramsRef.current = params;
  const checkRef = useRef<() => void>(() => {});

  const { workspaceId, groupId, taskConversationId, boardClient } = params;

  useEffect(() => {
    if (!workspaceId || !groupId || !taskConversationId) return undefined;
    let lease: ReturnType<typeof registry.retain>;
    try {
      lease = registry.retain(workspaceId, groupId, taskConversationId);
    } catch {
      return undefined;
    }
    let disposed = false;
    channelRef.current = lease.channel as ChatChannel;

    const fail = (node: WhiteboardNode, taskId: string, error: string) => {
      settledRef.current.add(taskId);
      paramsRef.current.onTaskFailed({ nodeId: node.id, taskId, error });
    };

    const check = () => {
      if (disposed) return;
      const p = paramsRef.current;
      const snap = lease.channel.getSnapshot() as TaskSnapshot;
      const messages = snap.messages ?? [];
      const inProgress = isTaskTurnInProgress(snap);
      const claimed = new Set([...p.usedMessageIds, ...claimedRef.current]);
      const dispatchAt = (nodeId: string) =>
        messages.findLastIndex(
          (m) =>
            m.role !== "assistant" && m.text.includes(`placeholder_node_id="${nodeId}"`)
        );
      // Earlier dispatches claim earlier replies.
      const pending = p.pendingNodes
        .filter((n) => n.pending_task?.status === "running")
        .filter((n) => !settledRef.current.has(n.pending_task!.task_id))
        .toSorted((a, b) => dispatchAt(a.id) - dispatchAt(b.id));
      for (const node of pending) {
        const taskId = node.pending_task!.task_id;
        const match = matchTaskEditReply(messages, node.id, claimed);
        if (match.kind === "no_dispatch") {
          // An edit left from before a reload whose message is not in the Task.
          if (!p.isDispatching(node.id) && snap.status === "ready") {
            fail(node, taskId, p.taskFailedErrorMessage);
          }
          continue;
        }
        p.onDispatchSeen(node.id);
        if (match.kind === "images") {
          if (node.pending_task!.action === "split_layers" && inProgress) continue;
          claimed.add(match.messageId);
          claimedRef.current.add(match.messageId);
          settledRef.current.add(taskId);
          void (async () => {
            try {
              const outputs: WorkerImageOutput[] = [];
              for (const item of match.images) {
                const pinned = await boardClient.pinMessageAttachment(
                  groupId,
                  taskConversationId,
                  item.message.messageId,
                  item.attachmentIndex
                );
                if (disposed) return;
                const blob = await boardClient.fetchGroupFileBlob(groupId, pinned.path);
                const dims = blob
                  ? await measureImageBlobDimensions(blob)
                  : { width: 1024, height: 1024 };
                if (disposed) return;
                outputs.push({
                  filePath: pinned.path,
                  mimeType: item.mimeType,
                  sourceMessageId: item.message.messageId,
                  sourceAttachmentIndex: item.attachmentIndex,
                  naturalWidth: dims.width,
                  naturalHeight: dims.height,
                  blob: blob ?? undefined,
                });
              }
              paramsRef.current.onTaskCompleted({ nodeId: node.id, taskId, outputs });
            } catch {
              if (disposed) return;
              paramsRef.current.onTaskFailed({
                nodeId: node.id,
                taskId,
                error: paramsRef.current.loadErrorMessage,
              });
            }
          })();
          continue;
        }
        if (inProgress) continue;
        if (snap.status === "error") {
          fail(node, taskId, p.taskFailedErrorMessage);
          continue;
        }
        const failedTurn = snap.taskTurnFailed;
        if (failedTurn) {
          if (messageIndex(messages, failedTurn.messageId) > dispatchAt(node.id)) {
            fail(node, taskId, p.taskFailedErrorMessage);
            continue;
          }
        }
        if (match.kind === "replied") fail(node, taskId, p.noImageErrorMessage);
      }
    };
    checkRef.current = check;
    const unsubscribe = lease.channel.subscribe(check);
    check();
    return () => {
      disposed = true;
      checkRef.current = () => {};
      unsubscribe();
      lease.release();
      if (channelRef.current === lease.channel) channelRef.current = null;
    };
  }, [boardClient, groupId, registry, taskConversationId, workspaceId]);

  const pendingKey = params.pendingNodes
    .map(
      (n) => `${n.id}:${n.pending_task?.task_id ?? ""}:${n.pending_task?.status ?? ""}`
    )
    .join("|");
  useEffect(() => {
    checkRef.current();
  }, [pendingKey]);

  return useMemo(
    () => ({
      getChannel: () => channelRef.current,
      recheck: () => checkRef.current(),
    }),
    []
  );
}
