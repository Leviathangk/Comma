// What the drill's Electron app keeps outside its settings, none of it a default (bundled into electron-seed.cjs): an
// account's database, the devices it paired, two local file snapshots and Blender's files. Written with the Electron
// app's own stores where they can be opened alone (`Account` over `NodeSql`, `SecureDeviceStore`,
// `LocalFileSnapshotStore`); Blender's two files as `BlenderService` writes them (its module needs Vite to load). The
// database is left as an app that was ended leaves it: its rows in the `-wal`, not yet in the file.
//
// What was written goes to `drill-core-seed.json` beside DRILL_RESULT, for core-check.ps1 to look for in the build that
// takes over. A paired device's connector token is not in it: it is `DEVICE_TOKEN` and the device's id.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { chatPendingSendSchema } from "@comma/chat-contract";
import { NodeSql } from "../../../../../packages/core-kernel/src/node-sql";
import { Account, accountDbName } from "../../../../../packages/core/src/account";
import { LocalFileSnapshotStore } from "../../../../../apps/electron/src/main/modules/local-files/snapshot-store";
import { SecureDeviceStore } from "../../../../../apps/electron/src/main/secure-device-store";

type Owner = { audience: string; sessionId: string; userId: string };

export type CoreSeed = {
  account: string;
  audience: string;
  blender: { apps: unknown; switch: unknown };
  database: string;
  desktop: typeof DRILL_DESKTOP;
  devices: { confirmed: boolean; createdAt: number; deviceId: string; name: string; voiceKeyId: string }[];
  docs: Record<string, unknown>;
  files: { name: string; objectId: string; sha256: string; state: string }[];
  metas: Record<string, unknown>;
  station: string;
  workspace: string;
};

/** The desktop's own choices in the settings electron-seed.ts writes, none what the inheriting build starts with. */
export const DRILL_DESKTOP = {
  airDropName: "Drill computer",
  keepAwakeWhenLidClosed: true,
  notchSideWidth: 200,
  showInAirDrop: false,
  showInNotch: false,
};

const DEVICE_TOKEN = "ctok-LEAKCANARY-drill-";
// (twohop.ps1's workspace: the drill's API answers for it in twohoplent)
const WORKSPACE = "ws-drill";
const GROUP = "grp-drill";
const STATION = "st-drill";
const MINI_APP = `miniAppDevice:${JSON.stringify([WORKSPACE, "app-drill"])}`;

function contents(owner: Owner, now: number): Omit<CoreSeed, "files"> {
  const at = now - 3_600_000;
  const pending = [
    { clientRequestId: "req-drill-1", createdAt: at, error: "offline", status: "failed", text: "Drill: not sent yet" },
    { clientRequestId: "req-drill-2", createdAt: at + 1000, error: "offline", replyToMessageId: "msg-drill-1", status: "failed", text: "Drill: an answer not sent yet" },
  ].map((send) => chatPendingSendSchema.parse(send));
  return {
    account: owner.userId,
    audience: owner.audience,
    blender: { apps: { apps: ["C:\\Drill\\Blender\\blender.exe"] }, switch: { enabled: true } },
    database: accountDbName(owner.audience, owner.userId),
    desktop: DRILL_DESKTOP,
    devices: ["dev-drill-1", "dev-drill-2"].map((deviceId, i) => ({
      confirmed: true, createdAt: at + i, deviceId, name: `Drill device ${i + 1}`, voiceKeyId: `vk-drill-${i + 1}`,
    })),
    docs: {
      [`chatDraft:${GROUP}/conv-drill-home`]: "Drill: a draft in Home",
      [`chatDraft:${GROUP}/conv-drill-task`]: "Drill: a draft in a Task",
      // (this one and `location:share:ws-drill-own`: the inheriting build is given its own of each before hop 2)
      [`chatDraft:${GROUP}/conv-drill-own`]: "Drill: the Electron app's words",
      [`chatPending:${GROUP}/conv-drill-task`]: pending,
      // (an older core's conversation, its draft still in it)
      [`chat:${GROUP}/conv-drill-old`]: { draft: "Drill: an older draft", serverMessages: [] },
      [`stations.draft.${STATION}.7`]: { files: [], text: "Drill: a draft on a station" },
      [`stations.outbox.${STATION}.7`]: [
        { after: 3, attachments: [], error: "offline", id: "out-1", key: "key-drill-1", state: "failed", text: "Drill: not sent to a station yet" },
      ],
      miniAppDevice: [MINI_APP],
      [MINI_APP]: { bytes: 12, entries: { note: { value: "\"kept\"", version: 1 } } },
      dynamicUiState: ["ui-drill"],
      "dynamicUiState:ui-drill": { cards: null, state: "{\"step\":2}" },
    },
    metas: {
      activeWorkspace: WORKSPACE,
      [`location:share:${WORKSPACE}`]: false,
      "location:share:ws-drill-own": false,
      "marks:inboxDeleted": { "note-drill-1": at },
      "marks:inboxUnread": { "note-drill-2": at + 1 },
      "marks:taskReviewSeen": { "task-drill-1": at + 2, "task-drill-2": at + 3 },
      "screens:quality": "hd",
      [`workspaceChat:${WORKSPACE}`]: { conversationId: "conv-drill-home", groupId: GROUP, workspaceId: WORKSPACE },
    },
    station: STATION,
    workspace: WORKSPACE,
  };
}

const manifestPath = (resultPath: string) => join(dirname(resultPath), "drill-core-seed.json");

function scratch<T>(use: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "comma-drill-core-"));
  try {
    return use(dir);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}

function openAccount(path: string, owner: Owner): Account {
  const lease = { audience: owner.audience, authorityInstanceId: "drill", generation: 1, sessionId: owner.sessionId };
  return new Account(owner.userId, lease, basename(path, ".sqlite"), NodeSql.file(path), false);
}

/** `BlenderService`'s `#writeJson`. */
function writeJson(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const staged = `${path}.${process.pid}.tmp`;
  writeFileSync(staged, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  renameSync(staged, path);
}

async function writeFiles(userData: string, owner: Owner): Promise<CoreSeed["files"]> {
  const store = await LocalFileSnapshotStore.open({ rootDir: join(userData, "local-file-index") });
  const source = mkdtempSync(join(tmpdir(), "comma-drill-files-"));
  try {
    const files: CoreSeed["files"] = [];
    for (const [name, state] of [["drill-attached.txt", "draft"], ["drill-sent.txt", "bound"]] as const) {
      const text = `the drill's ${name}\n`;
      writeFileSync(join(source, name), text);
      const { localFileRef } = await store.snapshot(join(source, name), owner.userId);
      if (state === "bound") {
        await store.markRegistered(localFileRef);
        await store.markBound(localFileRef);
      }
      files.push({ name, objectId: localFileRef.slice("lfi1_".length), sha256: createHash("sha256").update(text).digest("hex"), state });
    }
    return files;
  } finally {
    await store.close();
    rmSync(source, { force: true, recursive: true });
  }
}

/** Writes all of it into the Electron app's data folder, and what it wrote beside `resultPath`. */
export async function writeCore(userData: string, owner: Owner, resultPath: string) {
  const now = Date.now();
  const core = join(userData, "core");
  mkdirSync(core, { recursive: true });
  const seed: CoreSeed = { ...contents(owner, now), files: await writeFiles(userData, owner) };
  scratch((dir) => {
    const work = join(dir, `${seed.database}.sqlite`);
    const account = openAccount(work, owner);
    for (const [name, value] of Object.entries(seed.docs)) account.putDoc(name, value, now);
    for (const [key, value] of Object.entries(seed.metas)) account.setMeta(key, value);
    account.putStationList(WORKSPACE, [{ id: STATION, name: "Drill station" }], now);
    // (copied while it is open: closing it would write the log into the file)
    for (const end of ["", "-wal"]) copyFileSync(work + end, join(core, `${seed.database}.sqlite${end}`));
    account.close();
  });
  const devices = new SecureDeviceStore(join(core, "paired-devices.sqlite"));
  for (const device of seed.devices)
    devices.call("put", {
      account: owner.userId, audience: owner.audience, workspace: WORKSPACE,
      record: { ...device, connectorToken: DEVICE_TOKEN + device.deviceId },
    });
  devices.close();
  writeJson(join(userData, "blender", "switch.json"), seed.blender.switch);
  writeJson(join(userData, "blender", "apps.json"), seed.blender.apps);
  writeFileSync(manifestPath(resultPath), `${JSON.stringify(seed, null, 2)}\n`);
}

/** Reads all of it back as the Electron app would, its databases on a copy: they stay as they were left. */
export async function readCore(userData: string, owner: Owner, resultPath: string) {
  const seed = JSON.parse(readFileSync(manifestPath(resultPath), "utf8")) as CoreSeed;
  const core = join(userData, "core");
  const missing: string[] = [];
  const same = (name: string, got: unknown, want: unknown) => {
    if (!isDeepStrictEqual(got, want)) missing.push(name);
  };
  const walBytes = statSync(join(core, `${seed.database}.sqlite-wal`)).size;
  scratch((dir) => {
    const copy = join(dir, `${seed.database}.sqlite`);
    for (const end of ["", "-wal"]) copyFileSync(join(core, `${seed.database}.sqlite${end}`), copy + end);
    const account = openAccount(copy, owner);
    for (const [name, value] of Object.entries(seed.docs)) same(name, account.doc(name)?.value, value);
    for (const [key, value] of Object.entries(seed.metas)) same(key, account.meta(key), value);
    account.close();
    copyFileSync(join(core, "paired-devices.sqlite"), join(dir, "paired-devices.sqlite"));
    const devices = new SecureDeviceStore(join(dir, "paired-devices.sqlite"));
    for (const device of seed.devices)
      same(
        device.deviceId,
        devices.call("records", { account: owner.userId, audience: owner.audience, deviceId: device.deviceId, workspace: WORKSPACE }),
        [{ ...device, connectorToken: DEVICE_TOKEN + device.deviceId }]
      );
    devices.close();
  });
  const store = await LocalFileSnapshotStore.open({ rootDir: join(userData, "local-file-index") });
  for (const file of seed.files)
    same(file.name, (await store.readSnapshot(`lfi1_${file.objectId}`).catch(() => null)) !== null, true);
  await store.close();
  return { ok: missing.length === 0 && walBytes > 0, missing, walBytes };
}
