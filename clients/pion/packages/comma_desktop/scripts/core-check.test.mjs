// The two-hop drill's look at what the inheriting build took from the Electron app (windows-drill/core-check.py), run on
// databases and files as each app writes them: all of it there is a full count, and anything lost, changed or not
// written down is named. No Windows and no app here; `python3` as the drill uses it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = join(dirname(fileURLToPath(import.meta.url)), "windows-drill", "core-check.py");
const python = process.platform === "win32" ? "python" : "python3";
const database = "account-api.example.com-user-1";
const miniApp = 'miniAppDevice:["ws-1","app-1"]';
const bytes = "kept bytes\n";
const sha256 = createHash("sha256").update(bytes).digest("hex");

const seed = {
  account: "user-1",
  blender: { apps: { apps: ["C:\\Blender\\blender.exe"] }, switch: { enabled: true } },
  database,
  desktop: { airDropName: "Lin's computer", keepAwakeWhenLidClosed: true, notchSideWidth: 200, showInAirDrop: false, showInNotch: false },
  docs: {
    "chatDraft:g/conv-drill-own": "the Electron app's",
    "chatDraft:g/conv-drill-home": "for Home",
    "chatDraft:g/conv-drill-task": "for a Task",
    "chat:g/conv-drill-old": { draft: "older", serverMessages: [] },
    "chatPending:g/conv-drill-task": [
      { clientRequestId: "r-1", createdAt: 10, status: "failed", text: "first" },
      { clientRequestId: "r-2", createdAt: 11, replyToMessageId: "m-1", status: "failed", text: "second" },
    ],
    "stations.draft.st-1.7": { files: [], text: "for a station" },
    "stations.outbox.st-1.7": [{ after: 3, attachments: [], id: "o-1", key: "k-1", state: "failed", text: "third" }],
    miniAppDevice: [miniApp],
    [miniApp]: { bytes: 3, entries: { a: { value: 1, version: 1 } } },
    dynamicUiState: ["ui-1"],
    "dynamicUiState:ui-1": { cards: null, state: "{}" },
  },
  files: [{ name: "a.txt", objectId: "obj-1", sha256, state: "bound" }],
  metas: {
    activeWorkspace: "ws-1",
    "location:share:ws-1": false,
    "location:share:ws-drill-own": false,
    "marks:inboxDeleted": { "n-1": 5 },
    "marks:inboxUnread": { "n-2": 6 },
    "marks:taskReviewSeen": { "t-1": 7 },
    "screens:quality": "hd",
    "workspaceChat:ws-1": { conversationId: "conv-drill-home", groupId: "g", workspaceId: "ws-1" },
  },
  station: "st-1",
  workspace: "ws-1",
};

// (as this app writes it, a computer with no lid to hold)
const desktopPrefs = { ...seed.desktop, keepAwakeWhenLidClosed: false, showInMenuBar: true };

const parts = ["desk", "mac-apps", "blender-switch", "blender-apps", "compute", "local-disposals", "local-files", "paired-devices"];

// (the rows the Pion app keeps of it, spelled out: comma_core's keys)
const kept = () => ({
  "acct:user-1:draft:home:ws-1": "for Home",
  "acct:user-1:draft:conv-drill-task": "for a Task",
  "acct:user-1:draft:conv-drill-old": "older",
  "acct:user-1:draft:station:st-1:7": "for a station",
  "acct:user-1:sends:conv-drill-task": '[["r-1","first",10,"",[],"earlier_app"],["r-2","second",11,"m-1",[],"earlier_app"]]',
  "acct:user-1:station-outbox:station:st-1:7": '[{"id":"k-1","workspace":"ws-1","key":"k-1","text":"third","at":99,"quotes":[],"attachments":[],"after":3,"state":"failed","error":"offline","seq":0}]',
  "acct:user-1:marks:inboxDeleted": '{"n-1":5.0}',
  "acct:user-1:marks:inboxUnread": '{"n-2":6.0}',
  "acct:user-1:marks:taskReviewSeen": '{"t-1":7.0}',
  "acct:user-1:current_ws": "ws-1",
  "acct:user-1:location_share:ws-1": "0",
  "acct:user-1:screens:quality": '"hd"',
  "acct:user-1:miniAppDevice": JSON.stringify([miniApp]),
  [`acct:user-1:${miniApp}`]: '{"entries":{"a":{"value":1,"version":1}},"bytes":3}',
  "acct:user-1:dynamicUiState": '["ui-1"]',
  "acct:user-1:dynamicUiState:ui-1": '{"state":"{}","cards":null}',
  [`comma.legacy-core-done:${database}`]: "1",
});

function put(root, path, value) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
}

// (`tables`: name → [columns, rows]; by Python's SQLite, as the runner's Node may have none)
function writeDatabase(path, tables) {
  const make = `
import json, sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.execute("PRAGMA journal_mode=WAL")
for name, (columns, rows) in json.load(sys.stdin).items():
    db.execute(f"CREATE TABLE {name}({columns})")
    db.executemany(f"INSERT INTO {name} VALUES({','.join('?' * (columns.count(',') + 1))})", rows)
db.commit()
db.close()
`;
  const made = spawnSync(python, ["-I", "-c", make, path], { encoding: "utf8", input: JSON.stringify(tables) });
  assert.equal(made.status, 0, made.stderr);
}

function shared(root) {
  put(root, "blender/switch.json", seed.blender.switch);
  put(root, "blender/apps.json", seed.blender.apps);
  put(root, "local-file-index/entries/obj-1.json", {
    display_name: "a.txt", local_file_ref: "lfi1_obj-1", object_id: "obj-1", owner_user_id: "user-1", sha256, size: bytes.length, state: "bound", version: 2,
  });
  put(root, "local-file-index/objects/obj-1", bytes);
}

function run(t, side, write) {
  const root = mkdtempSync(join(tmpdir(), "core-check-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const data = join(root, "data");
  mkdirSync(data);
  shared(data);
  write(data);
  put(root, "seed.json", seed);
  return spawnSync(python, ["-I", script, side, join(root, "seed.json"), data], { encoding: "utf8" });
}

function pion(t, change = () => {}, side = "pion") {
  return run(t, side, (data) => {
    const rows = kept();
    put(data, "desktop-prefs.json", desktopPrefs);
    put(data, "electron-config-import.json", { done: [...parts, `core:${database}`], v: 1 });
    change({ data, rows });
    writeDatabase(join(data, "cache.sqlite"), { kv: ["k TEXT PRIMARY KEY, v TEXT", Object.entries(rows)] });
  });
}

function electron(t, change = () => {}) {
  return run(t, "electron", (data) => {
    const rows = structuredClone({ docs: seed.docs, metas: seed.metas });
    put(data, "app-preferences.json", { ...seed.desktop, showInMenuBar: true });
    change({ data, rows });
    mkdirSync(join(data, "core"), { recursive: true });
    writeDatabase(join(data, "core", `${database}.sqlite`), {
      doc: ["name TEXT PRIMARY KEY, json TEXT NOT NULL, read_at INTEGER NOT NULL", Object.entries(rows.docs).map(([k, v]) => [k, JSON.stringify(v), 1])],
      meta: ["key TEXT PRIMARY KEY, json TEXT NOT NULL", Object.entries(rows.metas).map(([k, v]) => [k, JSON.stringify(v)])],
    });
  });
}

function missing(result) {
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).flatMap((row) => row.missing);
}

test("all of it taken: every kind counted in full", (t) => {
  const result = pion(t);
  assert.deepEqual(missing(result), []);
  const counts = Object.fromEntries(JSON.parse(result.stdout).map((row) => [row.check, row.of]));
  assert.equal(counts.drafts, 4);
  assert.equal(counts["messages not sent yet, held for the person"], 3);
  assert.equal(counts["Inbox marks (review seen, marked unread, deleted)"], 3);
  assert.equal(counts["the import's record"], 10);
});

test("each row the app lost is named", (t) => {
  for (const key of Object.keys(kept())) {
    const said = missing(pion(t, ({ rows }) => { delete rows[key]; }));
    assert.ok(said.length > 0, key);
  }
});

test("a message the app would send by itself, or with other words, is not one taken", (t) => {
  const sends = "acct:user-1:sends:conv-drill-task";
  assert.deepEqual(missing(pion(t, ({ rows }) => { rows[sends] = rows[sends].replace("earlier_app", ""); })), ["r-1"]);
  assert.deepEqual(missing(pion(t, ({ rows }) => { rows[sends] = rows[sends].replace("second", "other"); })), ["r-2"]);
  const outbox = "acct:user-1:station-outbox:station:st-1:7";
  assert.deepEqual(missing(pion(t, ({ rows }) => { rows[outbox] = rows[outbox].replace('"failed"', '"sending"'); })), ["k-1"]);
});

test("a file's bytes, a setting's value and a part not written down are each looked at", (t) => {
  assert.deepEqual(missing(pion(t, ({ data }) => put(data, "local-file-index/objects/obj-1", "other"))), ["a.txt"]);
  assert.deepEqual(missing(pion(t, ({ data }) => put(data, "blender/switch.json", { enabled: false }))), ["switch"]);
  assert.deepEqual(missing(pion(t, ({ data }) => put(data, "electron-config-import.json", { done: parts, v: 1 }))), [`core:${database}`]);
  assert.equal(missing(pion(t, ({ data }) => rmSync(join(data, "electron-config-import.json")))).length, 9);
});

test("a file snapshot's record of another name, file, owner, digest or state is not the one taken", (t) => {
  for (const change of [{ display_name: "b.txt" }, { local_file_ref: "lfi1_obj-2" }, { owner_user_id: "user-2" }, { sha256: "00" }, { state: "draft" }]) {
    for (const side of [pion, electron]) {
      const said = missing(side(t, ({ data }) => {
        const path = "local-file-index/entries/obj-1.json";
        put(data, path, { ...JSON.parse(readFileSync(join(data, path), "utf8")), ...change });
      }));
      assert.deepEqual(said, ["a.txt"], Object.keys(change)[0]);
    }
  }
});

test("each of the desktop's five choices is looked at by its value", (t) => {
  const changed = (change) => missing(pion(t, ({ data }) => put(data, "desktop-prefs.json", { ...desktopPrefs, ...change })));
  assert.deepEqual(changed({ airDropName: "" }), ["airDropName"]);
  assert.deepEqual(changed({ showInAirDrop: true }), ["showInAirDrop"]);
  assert.deepEqual(changed({ notchSideWidth: 156 }), ["notchSideWidth"]);
  assert.deepEqual(changed({ keepAwakeWhenLidClosed: true }), ["keepAwakeWhenLidClosed"]);
  assert.deepEqual(changed({ showInNotch: true }), ["showInNotch"]);
  assert.deepEqual(missing(pion(t, ({ data }) => put(data, "desktop-prefs.json", {}))), ["airDropName", "showInAirDrop", "notchSideWidth", "showInNotch", "keepAwakeWhenLidClosed"]);
});

const ownDraft = "acct:user-1:draft:conv-drill-own";
const ownShare = "acct:user-1:location_share:ws-drill-own";

test("what this app was given of its own before hop 2 is there, beside all it had", (t) => {
  let kept;
  const planted = pion(t, ({ data }) => { kept = data; }, "plant");
  assert.deepEqual(missing(planted), []);
  assert.deepEqual(JSON.parse(planted.stdout).map((row) => row.of), [2, 1]);
  const look = (side) => missing(spawnSync(python, ["-I", script, side, join(dirname(kept), "seed.json"), kept], { encoding: "utf8" }));
  assert.deepEqual(look("own"), []);
  assert.deepEqual(look("pion"), []);
  assert.deepEqual(JSON.parse(readFileSync(join(kept, "desktop-prefs.json"), "utf8")), { ...desktopPrefs, showInMenuBar: false });
});

test("no desktop file yet: one with this app's own choice alone; one that does not read is left as it is", (t) => {
  let kept;
  assert.deepEqual(missing(pion(t, ({ data }) => { kept = data; rmSync(join(data, "desktop-prefs.json")); }, "plant")), []);
  assert.deepEqual(JSON.parse(readFileSync(join(kept, "desktop-prefs.json"), "utf8")), { showInMenuBar: false });
  assert.notEqual(pion(t, ({ data }) => { kept = data; put(data, "desktop-prefs.json", "{"); }, "plant").status, 0);
  assert.equal(readFileSync(join(kept, "desktop-prefs.json"), "utf8"), "{");
});

test("this app's own data written over by the Electron app's, or gone, is named", (t) => {
  const own = (rows, prefs) => missing(pion(t, (made) => {
    Object.assign(made.rows, { [ownDraft]: "Drill: this app's own words", [ownShare]: "1" }, rows);
    put(made.data, "desktop-prefs.json", { ...desktopPrefs, showInMenuBar: false, ...prefs });
  }, "own"));
  assert.deepEqual(own({}, {}), []);
  assert.deepEqual(own({ [ownDraft]: seed.docs["chatDraft:g/conv-drill-own"] }, {}), ["draft:conv-drill-own"]);
  assert.deepEqual(own({ [ownShare]: "0" }, {}), ["location_share:ws-drill-own"]);
  assert.deepEqual(own({}, { showInMenuBar: true }), ["showInMenuBar"]);
  assert.deepEqual(missing(pion(t, () => {}, "own")), ["draft:conv-drill-own", "location_share:ws-drill-own", "showInMenuBar"]);
});

test("no store of the app's at all is an error, not a pass", (t) => {
  assert.notEqual(run(t, "pion", () => {}).status, 0);
});

test("the Electron app's own data: all there, and what the released app dropped is named", (t) => {
  assert.deepEqual(missing(electron(t)), []);
  assert.deepEqual(missing(electron(t, ({ rows }) => { delete rows.docs["chatDraft:g/conv-drill-task"]; rows.metas.activeWorkspace = "ws-2"; })), ["chatDraft:g/conv-drill-task", "activeWorkspace"]);
  assert.deepEqual(missing(electron(t, ({ data }) => put(data, "blender/apps.json", { apps: [] }))), ["apps"]);
  assert.deepEqual(missing(electron(t, ({ data }) => rmSync(join(data, "local-file-index/objects/obj-1")))), ["a.txt"]);
  // (the released app turns the lid's choice off by itself where the computer cannot hold it)
  assert.deepEqual(missing(electron(t, ({ data }) => put(data, "app-preferences.json", { ...seed.desktop, keepAwakeWhenLidClosed: false }))), []);
  const defaults = { airDropName: null, notchSideWidth: 156, showInAirDrop: true, showInNotch: true };
  assert.deepEqual(missing(electron(t, ({ data }) => put(data, "app-preferences.json", defaults))), ["airDropName", "showInAirDrop", "notchSideWidth", "showInNotch"]);
});
