// Comma Whiteboard HTTP calls (`whiteboard.*`), running on the client core's Effect fibers.
// One board per Task (`whiteboard-contract.md` v4): GET/PUT with strict ETag CAS, attachment pinning,
// group file upload/read, and cancellable Task-scoped image operations (`remove_bg` / `upscale`).
import { CoreError, fromUtf8, utf8 } from "@comma/core-kernel";
import { Effect } from "effect";
import { z } from "zod";
import { REQUEST_TIMEOUT_MS, route } from "./api.ts";
import type {
  WhiteboardCoreGetResult,
  WhiteboardCorePutResult,
  WhiteboardImageOpResult,
} from "./contract.ts";
import type { Ctx } from "./ctx.ts";
import { header } from "./host.ts";

/** Remove BG and Upscale run hosted media pipelines and can take longer than standard 30s RPCs. */
const IMAGE_OP_TIMEOUT_MS = 120_000;

const nonEmptyString = z.string().min(1);

const getSchema = z.object({
  groupId: nonEmptyString,
  boardId: nonEmptyString,
});

const putSchema = z.object({
  groupId: nonEmptyString,
  boardId: nonEmptyString,
  board: z.unknown(),
  ifMatch: z.string(),
});

const pinAttachmentSchema = z.object({
  groupId: nonEmptyString,
  conversationId: nonEmptyString,
  messageId: nonEmptyString,
  attachmentIndex: z.number().int().nonnegative(),
});

const uploadFileSchema = z.object({
  groupId: nonEmptyString,
  fileName: nonEmptyString,
  bytes: z.instanceof(Uint8Array),
  mimeType: z.string().optional(),
});

const transcodeImageSchema = z.object({
  bytes: z.instanceof(Uint8Array),
  name: z.string().min(1).max(256),
  mediaType: z.string().max(128),
});

const exportVideoSchema = z.object({
  workspaceId: nonEmptyString,
  boardId: nonEmptyString,
  task_conversation_id: nonEmptyString,
  source_file_path: nonEmptyString,
  source_title: z.string().optional(),
  trim_start_ms: z.number().int().nonnegative(),
  trim_end_ms: z.number().int().positive(),
  muted: z.boolean(),
  playback_rate: z.number().positive(),
  format: z.literal("mp4").optional(),
});

const exportVideoResponseSchema = z
  .object({
    file_path: nonEmptyString,
    mime_type: z.string().optional(),
    name: z.string().optional(),
    size: z.number(),
    duration_ms: z.number(),
  })
  .strip();

const normalizeMediaSchema = z.object({
  workspaceId: nonEmptyString,
  boardId: nonEmptyString,
  taskConversationId: nonEmptyString,
  fileName: nonEmptyString,
  bytes: z.instanceof(Uint8Array),
  mimeType: nonEmptyString,
});

const normalizeMediaResponseSchema = z
  .object({
    file_path: nonEmptyString,
    mime_type: nonEmptyString,
    name: z.string().optional(),
    size: z.number(),
    natural_w: z.number(),
    natural_h: z.number(),
  })
  .strip();

const readFileSchema = z.object({
  groupId: nonEmptyString,
  filePath: z.string(),
});

const runImageOpSchema = z.object({
  workspaceId: nonEmptyString,
  boardId: nonEmptyString,
  client_request_id: nonEmptyString,
  task_conversation_id: nonEmptyString,
  action: z.enum(["remove_bg", "upscale"]),
  source_node_id: nonEmptyString,
  source_file_path: nonEmptyString,
  source_title: z.string(),
});

const pinnedFileSchema = z
  .object({
    path: nonEmptyString,
    name: z.string(),
    size: z.number(),
  })
  .strip();

const imageOpResponseSchema = z
  .object({
    file_path: nonEmptyString,
    mime_type: z.string().optional(),
    name: z.string().optional(),
    size: z.number().optional(),
    action: z.enum(["remove_bg", "upscale"]).optional(),
    source_node_id: z.string().optional(),
    task_conversation_id: z.string().optional(),
  })
  .strip();

function stripEtagQuotes(etag: string | undefined): string {
  if (!etag) return "";
  return etag.replace(/^W\//, "").replace(/^"+|"+$/g, "");
}

function parseJsonObject(body: Uint8Array): Record<string, unknown> | null {
  const text = fromUtf8(body);
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function toCoreErrorResult(err: CoreError): {
  kind: "error";
  status?: number;
  message: string;
} {
  return {
    kind: "error",
    ...(err.status !== undefined ? { status: err.status } : {}),
    message: err.message,
  };
}

export function registerWhiteboards(ctx: Ctx): void {
  ctx.kernel.calls({
    "whiteboard.get": {
      cancellable: true,
      run: (p) => {
        const parsed = getSchema.safeParse(p);
        if (!parsed.success)
          throw CoreError.invalid("groupId and boardId are required");
        const { groupId, boardId } = parsed.data;
        return ctx.session.account().pipe(
          Effect.flatMap((account) =>
            ctx.api.raw(
              account,
              "GET",
              route`/v1/comma/groups/${groupId}/whiteboards/${boardId}`,
              {
                headers: [["accept", "application/json"]],
                anyStatus: true,
              }
            )
          ),
          Effect.map((response): WhiteboardCoreGetResult => {
            if (response.status === 404) return { kind: "not_found" };
            if (response.status < 200 || response.status >= 300) {
              return {
                kind: "error",
                status: response.status,
                message: `HTTP ${response.status}`,
              };
            }
            const data = parseJsonObject(response.body);
            if (!data) {
              return {
                kind: "error",
                status: response.status,
                message: "Invalid board response",
              };
            }
            const revision =
              (typeof data.revision === "string" && data.revision) ||
              stripEtagQuotes(header(response, "etag")) ||
              "";
            if (!revision) {
              return {
                kind: "error",
                status: response.status,
                message: "Missing revision header",
              };
            }
            return { kind: "ok", board: data.board, revision };
          }),
          Effect.catch((err: CoreError) => Effect.succeed(toCoreErrorResult(err)))
        );
      },
    },
    "whiteboard.put": {
      doing: true,
      run: (p) => {
        const parsed = putSchema.safeParse(p);
        if (!parsed.success)
          throw CoreError.invalid("groupId, boardId, and ifMatch are required");
        const { groupId, boardId, board, ifMatch } = parsed.data;
        const trimmedRev = ifMatch.trim();
        if (!trimmedRev) {
          return Effect.succeed({
            kind: "error" as const,
            status: 428,
            message: "Missing If-Match revision",
          });
        }
        return ctx.session.account().pipe(
          Effect.flatMap((account) =>
            ctx.api.raw(
              account,
              "PUT",
              route`/v1/comma/groups/${groupId}/whiteboards/${boardId}`,
              {
                headers: [
                  ["accept", "application/json"],
                  ["content-type", "application/json"],
                  ["if-match", `"${trimmedRev}"`],
                ],
                body: utf8(JSON.stringify({ board })),
                anyStatus: true,
              }
            )
          ),
          Effect.map((response): WhiteboardCorePutResult => {
            if (response.status === 412) {
              const conflict = parseJsonObject(response.body);
              const remoteRev =
                (typeof conflict?.revision === "string" && conflict.revision) ||
                stripEtagQuotes(header(response, "etag")) ||
                "";
              return {
                kind: "conflict",
                board: conflict?.board,
                revision: remoteRev,
              };
            }
            if (response.status >= 200 && response.status < 300) {
              const data = parseJsonObject(response.body);
              const newRev =
                (typeof data?.revision === "string" && data.revision) ||
                stripEtagQuotes(header(response, "etag")) ||
                trimmedRev;
              return {
                kind: "ok",
                board: data?.board !== undefined ? data.board : board,
                revision: newRev,
              };
            }
            return {
              kind: "error",
              status: response.status,
              message: `HTTP ${response.status}`,
            };
          }),
          Effect.catch((err: CoreError) => Effect.succeed(toCoreErrorResult(err)))
        );
      },
    },
    "whiteboard.pinAttachment": {
      doing: true,
      run: (p) => {
        const parsed = pinAttachmentSchema.safeParse(p);
        if (!parsed.success)
          throw CoreError.invalid("valid attachment target is required");
        const { groupId, conversationId, messageId, attachmentIndex } = parsed.data;
        return ctx.session
          .account()
          .pipe(
            Effect.flatMap((account) =>
              ctx.api.request(
                account,
                "POST",
                route`/v1/comma/groups/${groupId}/conversations/${conversationId}/messages/${messageId}/attachments/${String(attachmentIndex)}/workspace-file`,
                pinnedFileSchema,
                {}
              )
            )
          );
      },
    },
    "whiteboard.uploadFile": {
      doing: true,
      run: (p) => {
        const parsed = uploadFileSchema.safeParse(p);
        if (!parsed.success)
          throw CoreError.invalid("groupId, fileName, and bytes are required");
        const { groupId, fileName, bytes, mimeType } = parsed.data;
        const timeoutMs =
          REQUEST_TIMEOUT_MS + Math.ceil(bytes.byteLength / 32_768) * 1_000;
        return ctx.session.account().pipe(
          Effect.flatMap((account) =>
            ctx.api.upload(
              account,
              "POST",
              route`/v1/comma/groups/${groupId}/files`,
              pinnedFileSchema,
              {
                field: "file",
                name: fileName,
                type: mimeType || "application/octet-stream",
                bytes,
              },
              timeoutMs
            )
          )
        );
      },
    },
    "whiteboard.uploadFileStream": {
      doing: true,
      run: (p) => {
        const parsed = uploadFileSchema.safeParse(p);
        if (!parsed.success)
          throw CoreError.invalid("groupId, fileName, and bytes are required");
        const { groupId, fileName, bytes, mimeType } = parsed.data;
        const timeoutMs =
          REQUEST_TIMEOUT_MS + Math.ceil(bytes.byteLength / 32_768) * 1_000;
        const query = new URLSearchParams({
          name: fileName,
          size: String(bytes.byteLength),
        }).toString();
        return ctx.session.account().pipe(
          Effect.flatMap((account) =>
            ctx.api.raw(
              account,
              "PUT",
              `${route`/v1/comma/groups/${groupId}/files`}?${query}`,
              {
                headers: [
                  ["accept", "application/json"],
                  ["content-type", mimeType || "application/octet-stream"],
                ],
                body: bytes,
                timeoutMs,
              }
            )
          ),
          Effect.map((response) => {
            const data = parseJsonObject(response.body);
            const checked = pinnedFileSchema.safeParse(data);
            if (!checked.success) {
              throw new CoreError("server", "Invalid stream upload response");
            }
            return checked.data;
          })
        );
      },
    },
    "whiteboard.transcodeImage": {
      cancellable: true,
      run: (p) => {
        const parsed = transcodeImageSchema.safeParse(p);
        if (!parsed.success)
          throw CoreError.invalid("bytes, name, and mediaType are required");
        const transcode = ctx.host.transcodeImage;
        if (!transcode) {
          return Effect.fail(
            new CoreError("unsupported", "Image transcoding is unavailable.")
          );
        }
        return transcode(parsed.data).pipe(
          Effect.mapError((err) => CoreError.host(err))
        );
      },
    },
    "whiteboard.exportVideo": {
      cancellable: true,
      doing: true,
      run: (p) => {
        const parsed = exportVideoSchema.safeParse(p);
        if (!parsed.success)
          throw CoreError.invalid("valid video export params are required");
        const { workspaceId, boardId, ...body } = parsed.data;
        return ctx.session.account().pipe(
          Effect.flatMap((account) =>
            ctx.api.request(
              account,
              "POST",
              route`/v1/comma/workspaces/${workspaceId}/whiteboards/${boardId}/video-export`,
              exportVideoResponseSchema,
              { ...body, format: body.format ?? "mp4" },
              IMAGE_OP_TIMEOUT_MS
            )
          ),
          Effect.map((data) => ({
            file_path: data.file_path,
            mime_type: data.mime_type || "video/mp4",
            name: data.name || "",
            size: data.size,
            duration_ms: data.duration_ms,
          }))
        );
      },
    },
    "whiteboard.normalizeMedia": {
      cancellable: true,
      doing: true,
      run: (p) => {
        const parsed = normalizeMediaSchema.safeParse(p);
        if (!parsed.success)
          throw CoreError.invalid("valid media normalize params are required");
        const { workspaceId, boardId, taskConversationId, fileName, bytes, mimeType } =
          parsed.data;
        const query = new URLSearchParams({
          task_conversation_id: taskConversationId,
          name: fileName,
        }).toString();
        const timeoutMs =
          REQUEST_TIMEOUT_MS + Math.ceil(bytes.byteLength / 32_768) * 1_000;
        return ctx.session.account().pipe(
          Effect.flatMap((account) =>
            ctx.api.raw(
              account,
              "POST",
              `${route`/v1/comma/workspaces/${workspaceId}/whiteboards/${boardId}/media-normalize`}?${query}`,
              {
                headers: [
                  ["accept", "application/json"],
                  ["content-type", mimeType],
                ],
                body: bytes,
                timeoutMs,
              }
            )
          ),
          Effect.map((response) => {
            const data = parseJsonObject(response.body);
            const checked = normalizeMediaResponseSchema.safeParse(data);
            if (!checked.success) {
              throw new CoreError("server", "Invalid media normalize response");
            }
            return {
              file_path: checked.data.file_path,
              mime_type: checked.data.mime_type,
              name: checked.data.name || "",
              size: checked.data.size,
              natural_w: checked.data.natural_w,
              natural_h: checked.data.natural_h,
            };
          })
        );
      },
    },
    "whiteboard.readFile": {
      cancellable: true,
      run: (p) => {
        const parsed = readFileSchema.safeParse(p);
        if (!parsed.success) throw CoreError.invalid("groupId is required");
        const { groupId, filePath } = parsed.data;
        if (!filePath) return Effect.succeed(null);
        return ctx.session.account().pipe(
          Effect.flatMap((account) =>
            ctx.api.raw(
              account,
              "GET",
              `${route`/v1/comma/groups/${groupId}/files`}?${new URLSearchParams({ path: filePath })}`
            )
          ),
          Effect.map((response) => ({
            bytes: response.body,
            type: header(response, "content-type") ?? "",
          })),
          Effect.orElseSucceed(() => null)
        );
      },
    },
    "whiteboard.runImageOp": {
      cancellable: true,
      doing: true,
      run: (p) => {
        const parsed = runImageOpSchema.safeParse(p);
        if (!parsed.success)
          throw CoreError.invalid("valid image op params are required");
        const { workspaceId, boardId, ...body } = parsed.data;
        return ctx.session.account().pipe(
          Effect.flatMap((account) =>
            ctx.api.request(
              account,
              "POST",
              route`/v1/comma/workspaces/${workspaceId}/whiteboards/${boardId}/image-ops`,
              imageOpResponseSchema,
              body,
              IMAGE_OP_TIMEOUT_MS
            )
          ),
          Effect.map(
            (data): WhiteboardImageOpResult => ({
              file_path: data.file_path,
              mime_type: data.mime_type || "image/png",
              name: data.name || "",
              ...(data.size !== undefined ? { size: data.size } : {}),
              ...(data.action !== undefined ? { action: data.action } : {}),
              ...(data.source_node_id !== undefined
                ? { source_node_id: data.source_node_id }
                : {}),
              ...(data.task_conversation_id !== undefined
                ? { task_conversation_id: data.task_conversation_id }
                : {}),
            })
          )
        );
      },
    },
  });
}
