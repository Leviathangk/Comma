/**
 * Core-backed client and offline-resilient local cache for Comma Whiteboards.
 * All Comma API requests go through `@comma/core` (`whiteboard.*` calls).
 * Strictly conforms to `whiteboard-contract.md` (SSOT v4): one board per Task.
 */

import type { CallFn } from "@comma/core-client";
import { mergeBoards, validateBoard, type WhiteboardDocument } from "./engine/schema";

export interface WhiteboardFetchResult {
  board: WhiteboardDocument;
  revision: string;
}

export type WhiteboardGetResult =
  | { kind: "ok"; board: WhiteboardDocument; revision: string }
  | { kind: "not_found" }
  | { kind: "error"; status?: number | undefined; message: string };

export type WhiteboardPutResult =
  | {
      kind: "ok";
      board: WhiteboardDocument;
      revision: string;
      merged?: boolean | undefined;
    }
  | { kind: "error"; status?: number | undefined; message: string };

/** The direct, Task-scoped image operations (`POST .../image-ops`). */
export type WhiteboardImageOpAction = "remove_bg" | "upscale";

export interface WhiteboardImageOpRequest {
  client_request_id: string;
  task_conversation_id: string;
  action: WhiteboardImageOpAction;
  source_node_id: string;
  source_file_path: string;
  source_title: string;
}

export interface WhiteboardImageOpResponse {
  file_path: string;
  mime_type: string;
  name: string;
  size?: number | undefined;
  action?: WhiteboardImageOpAction | undefined;
  source_node_id?: string | undefined;
  task_conversation_id?: string | undefined;
}

export interface PinnedGroupFile {
  path: string;
  name: string;
  size: number;
}

export interface WhiteboardClient {
  getWhiteboard(groupId: string, boardId: string): Promise<WhiteboardGetResult>;
  putWhiteboard(
    groupId: string,
    board: WhiteboardDocument,
    revision: string,
    baseBoard?: WhiteboardDocument | null
  ): Promise<WhiteboardPutResult>;
  pinMessageAttachment(
    groupId: string,
    conversationId: string,
    messageId: string,
    attachmentIndex: number
  ): Promise<PinnedGroupFile>;
  uploadGroupFile(
    groupId: string,
    blob: Blob,
    fileName: string
  ): Promise<PinnedGroupFile>;
  /** Streaming PUT upload for larger media (videos up to 512 MiB: .mp4/.webm/.mov/.m4v). */
  uploadGroupFileStream?(
    groupId: string,
    blob: Blob,
    fileName: string
  ): Promise<PinnedGroupFile>;
  /** Transcodes Apple images (HEIC/HEIF/TIFF) via host `sips` when available. */
  transcodeImage?(input: {
    bytes: Uint8Array;
    name: string;
    mediaType: string;
  }): Promise<{ bytes: Uint8Array; name: string; mediaType: string }>;
  /** Exports a trimmed/muted/speed-adjusted video clip to MP4 via backend ffmpeg. */
  exportVideo?(
    workspaceId: string,
    boardId: string,
    request: {
      task_conversation_id: string;
      source_file_path: string;
      source_title?: string;
      trim_start_ms: number;
      trim_end_ms: number;
      muted: boolean;
      playback_rate: number;
      format?: "mp4";
    }
  ): Promise<{
    file_path: string;
    mime_type: string;
    name: string;
    size: number;
    duration_ms: number;
  }>;
  /** Backend fallback to normalize Apple HEIC/HEIF/TIFF when no local host transcoder exists. */
  normalizeMedia?(
    workspaceId: string,
    boardId: string,
    taskConversationId: string,
    blob: Blob,
    fileName: string
  ): Promise<{
    file_path: string;
    mime_type: string;
    name: string;
    size: number;
    natural_w: number;
    natural_h: number;
  }>;
  fetchGroupFileBlob(groupId: string, filePath: string): Promise<Blob | null>;
  /** Runs Remove BG or Upscale on a node's image inside the board's Task; `signal` cancels it. */
  runImageOp(
    workspaceId: string,
    boardId: string,
    request: WhiteboardImageOpRequest,
    signal?: AbortSignal
  ): Promise<WhiteboardImageOpResponse>;
}

const STORAGE_BOARD_PREFIX = "comma.whiteboard.v1.board.";

function storageAvailable(): boolean {
  try {
    return typeof localStorage !== "undefined";
  } catch {
    return false;
  }
}

export function readCachedBoard(
  groupId: string,
  boardId: string
): WhiteboardFetchResult | null {
  if (!storageAvailable()) return null;
  try {
    const raw = localStorage.getItem(`${STORAGE_BOARD_PREFIX}${groupId}.${boardId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { board?: unknown; revision?: unknown };
    const validated = validateBoard(parsed.board);
    if (!validated.ok) return null;
    return {
      board: validated.board,
      revision: typeof parsed.revision === "string" ? parsed.revision : "",
    };
  } catch {
    return null;
  }
}

export function writeCachedBoard(
  groupId: string,
  board: WhiteboardDocument,
  revision: string
): void {
  if (!storageAvailable()) return;
  try {
    localStorage.setItem(
      `${STORAGE_BOARD_PREFIX}${groupId}.${board.id}`,
      JSON.stringify({ board, revision })
    );
  } catch {
    /* Ignore quota errors. */
  }
}

export function createCoreWhiteboardClient(callCore: CallFn): WhiteboardClient {
  return {
    async getWhiteboard(groupId, boardId) {
      try {
        const res = await callCore("whiteboard.get", { groupId, boardId });
        if (res.kind === "not_found") return { kind: "not_found" };
        if (res.kind === "error") {
          return {
            kind: "error",
            status: res.status,
            message: res.message,
          };
        }
        const validated = validateBoard(res.board);
        if (!validated.ok) {
          return {
            kind: "error",
            message: validated.error,
          };
        }
        writeCachedBoard(groupId, validated.board, res.revision);
        return { kind: "ok", board: validated.board, revision: res.revision };
      } catch (error) {
        return {
          kind: "error",
          message: error instanceof Error ? error.message : "Network error",
        };
      }
    },

    async putWhiteboard(groupId, board, revision, baseBoard = null) {
      const trimmedRev = revision.trim();
      if (!trimmedRev) {
        return {
          kind: "error",
          status: 428,
          message: "Missing If-Match revision",
        };
      }

      try {
        const first = await callCore("whiteboard.put", {
          groupId,
          boardId: board.id,
          board,
          ifMatch: trimmedRev,
        });
        if (first.kind === "conflict") {
          // ETag CAS conflict: perform node-level 3-way merge and retry once.
          const remoteValidated = validateBoard(first.board);
          if (remoteValidated.ok && first.revision) {
            const merged = mergeBoards(baseBoard, board, remoteValidated.board);
            const retried = await callCore("whiteboard.put", {
              groupId,
              boardId: merged.id,
              board: merged,
              ifMatch: first.revision,
            });
            if (retried.kind === "ok") {
              const finalValidated = validateBoard(retried.board);
              const saved = finalValidated.ok ? finalValidated.board : merged;
              writeCachedBoard(groupId, saved, retried.revision);
              return {
                kind: "ok",
                board: saved,
                revision: retried.revision,
                merged: true,
              };
            }
            const status = retried.kind === "error" ? retried.status : 412;
            return {
              kind: "error",
              status,
              message: `Conflict retry failed (${status ?? "unknown"})`,
            };
          }
          return {
            kind: "error",
            status: 412,
            message: "Conflict retry failed (412)",
          };
        }

        if (first.kind === "ok") {
          const validated = validateBoard(first.board);
          const saved = validated.ok ? validated.board : board;
          writeCachedBoard(groupId, saved, first.revision);
          return {
            kind: "ok",
            board: saved,
            revision: first.revision,
            merged: false,
          };
        }

        return {
          kind: "error",
          status: first.status,
          message: first.message,
        };
      } catch (error) {
        return {
          kind: "error",
          message: error instanceof Error ? error.message : "Network error",
        };
      }
    },

    async pinMessageAttachment(groupId, conversationId, messageId, attachmentIndex) {
      return callCore("whiteboard.pinAttachment", {
        groupId,
        conversationId,
        messageId,
        attachmentIndex,
      });
    },

    async uploadGroupFile(groupId, blob, fileName) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      return callCore("whiteboard.uploadFile", {
        groupId,
        fileName,
        bytes,
        ...(blob.type ? { mimeType: blob.type } : {}),
      });
    },

    async uploadGroupFileStream(groupId, blob, fileName) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      return callCore("whiteboard.uploadFileStream", {
        groupId,
        fileName,
        bytes,
        ...(blob.type ? { mimeType: blob.type } : {}),
      });
    },

    async transcodeImage(input) {
      return callCore("whiteboard.transcodeImage", input);
    },

    async exportVideo(workspaceId, boardId, request) {
      return callCore("whiteboard.exportVideo", {
        workspaceId,
        boardId,
        ...request,
      });
    },

    async normalizeMedia(workspaceId, boardId, taskConversationId, blob, fileName) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      return callCore("whiteboard.normalizeMedia", {
        workspaceId,
        boardId,
        taskConversationId,
        fileName,
        bytes,
        mimeType: blob.type || "image/heic",
      });
    },

    async fetchGroupFileBlob(groupId, filePath) {
      if (!filePath) return null;
      try {
        const res = await callCore("whiteboard.readFile", { groupId, filePath });
        if (!res) return null;
        return new Blob(
          [res.bytes as Uint8Array<ArrayBuffer>],
          res.type ? { type: res.type } : undefined
        );
      } catch {
        return null;
      }
    },

    async runImageOp(workspaceId, boardId, body, signal) {
      return callCore(
        "whiteboard.runImageOp",
        {
          workspaceId,
          boardId,
          ...body,
        },
        signal
      );
    },
  };
}
