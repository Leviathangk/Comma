/**
 * The in-Task conversational edit protocol (`whiteboard-contract.md` v4 §3):
 * Quick edit and Split layers are sent into the board's own Task as a message
 * that names its placeholder, and the agent's reply after that message fills
 * the placeholder.
 */

import type { ChatAttachment, ChatMessage } from "@comma/core/chat";

export type WhiteboardConversationalAction = "quick_edit" | "split_layers";

const SPLIT_LAYERS_TEXT =
  "Split the foreground subject and background of this image into separate transparent PNG layers and attach each output image.";

const IMAGE_EXT_REGEX = /\.(png|jpe?g|webp|gif|avif)$/i;

function escapeAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/** The words a Quick edit or Split layers sends into the Task. */
export function buildWhiteboardEditMessage(input: {
  action: WhiteboardConversationalAction;
  prompt?: string | undefined;
  boardId: string;
  placeholderNodeId: string;
  sourceNodeId: string;
  sourceFilePath: string;
  sourceTitle: string;
  kind?: "image" | "video" | undefined;
}): string {
  const head =
    input.action === "split_layers" ? SPLIT_LAYERS_TEXT : (input.prompt ?? "").trim();
  const pairs: [string, string][] = [
    ["board_id", input.boardId],
    ["placeholder_node_id", input.placeholderNodeId],
    ["source_node_id", input.sourceNodeId],
    ["action", input.action],
    ["source_file_path", input.sourceFilePath],
    ["source_title", input.sourceTitle],
  ];
  if (input.kind === "video") pairs.push(["kind", "video"]);
  const attrs = pairs
    .map(([key, value]) => `${key}="${escapeAttribute(value ?? "")}"`)
    .join(" ");
  return [
    head,
    "",
    "<user-reminder>",
    `<whiteboard_edit_context ${attrs}/>`,
    "</user-reminder>",
  ].join("\n");
}

export function isImageAttachment(att: ChatAttachment): boolean {
  const loose = att as { mediaType?: string; mimeType?: string; fileName?: string };
  const mime = loose.mediaType ?? loose.mimeType ?? "";
  if (mime.toLowerCase().startsWith("image/")) return true;
  return IMAGE_EXT_REGEX.test(loose.fileName ?? "");
}

export interface TaskReplyImage {
  message: ChatMessage;
  attachmentIndex: number;
  mimeType: string;
}

export type TaskEditReply =
  /** No message of this placeholder is in the Task (yet). */
  | { kind: "no_dispatch" }
  /** The message is sent; no reply of the agent after it so far. */
  | { kind: "waiting" }
  /** The first unclaimed reply after the message that carries images. */
  | { kind: "images"; messageId: string; images: TaskReplyImage[] }
  /** The agent replied after the message, with no image. */
  | { kind: "replied" };

/**
 * What the Task says to a placeholder's edit: its last message naming
 * `placeholderNodeId` is the watermark; the first agent reply after it with
 * images (and not `claimed` by an earlier placeholder) answers it.
 */
export function matchTaskEditReply(
  messages: readonly ChatMessage[],
  placeholderNodeId: string,
  claimed: ReadonlySet<string>
): TaskEditReply {
  const marker = `placeholder_node_id="${escapeAttribute(placeholderNodeId)}"`;
  let dispatch = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]!;
    if (message.role !== "assistant" && message.text.includes(marker)) {
      dispatch = i;
      break;
    }
  }
  if (dispatch < 0) return { kind: "no_dispatch" };
  // The replies run from the message to the person's next message after them:
  // edits sent back to back share the replies that follow, in order.
  let replied = false;
  for (let i = dispatch + 1; i < messages.length; i += 1) {
    const message = messages[i]!;
    if (message.role !== "assistant") {
      if (replied) break;
      continue;
    }
    replied = true;
    if (claimed.has(message.messageId)) continue;
    const images: TaskReplyImage[] = [];
    (message.attachments ?? []).forEach((att, index) => {
      if (!isImageAttachment(att)) return;
      const loose = att as { mediaType?: string; mimeType?: string };
      images.push({
        message,
        attachmentIndex: att.attachmentIndex ?? index,
        mimeType: loose.mediaType ?? loose.mimeType ?? "image/png",
      });
    });
    if (images.length > 0)
      return { kind: "images", messageId: message.messageId, images };
  }
  return replied ? { kind: "replied" } : { kind: "waiting" };
}

/** The index of a message in the Task, or -1. */
export function messageIndex(
  messages: readonly ChatMessage[],
  messageId: string
): number {
  return messages.findIndex((message) => message.messageId === messageId);
}
