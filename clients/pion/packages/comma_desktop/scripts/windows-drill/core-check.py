# What core-seed.ts wrote, looked for in the Electron app's data folder or in the inheriting build's (core-check.ps1 runs
# this; standard library only). Prints a JSON list, a row a kind of data:
#   {"check": <what>, "of": <how many there must be>, "missing": [<each not there or not the same>]}
#
#   python -I core-check.py electron <drill-core-seed.json> <Electron data folder>   (its database read on a copy)
#   python -I core-check.py pion <drill-core-seed.json> <Pion data folder>           (cache.sqlite, read only)
#   python -I core-check.py plant <drill-core-seed.json> <Pion data folder>          (the app ended: gives it data of its
#                                    own where the Electron app has other data, then looks for it as `own` does)
#   python -I core-check.py own <drill-core-seed.json> <Pion data folder>            (that data, read only)
#
# The paired devices are not here: their records are sealed (core-check.ps1 opens them), and hold a token.
import hashlib
import json
import os
import shutil
import sqlite3
import sys
import tempfile


def rows_of(items):
    """`items`: (check, name, holds) in order, a row a check."""
    rows = {}
    for check, name, holds in items:
        row = rows.setdefault(check, {"check": check, "of": 0, "missing": []})
        row["of"] += 1
        if not holds:
            row["missing"].append(name)
    return list(rows.values())


def parsed(text):
    try:
        return json.loads(text)
    except (TypeError, ValueError):
        return None


def file_json(*path):
    try:
        with open(os.path.join(*path), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def same_value(got, want):
    """Equal and of one type (Python's `0 == False`)."""
    return type(got) is type(want) and got == want


def file_sha256(*path):
    try:
        with open(os.path.join(*path), "rb") as f:
            return hashlib.sha256(f.read()).hexdigest()
    except OSError:
        return None


def local_files(seed, data):
    for want in seed["files"]:
        object_id = want["objectId"]
        entry = file_json(data, "local-file-index", "entries", object_id + ".json") or {}
        same = (
            entry.get("display_name") == want["name"]
            and entry.get("local_file_ref") == "lfi1_" + object_id
            and entry.get("owner_user_id") == seed["account"]
            and entry.get("sha256") == want["sha256"]
            and entry.get("state") == want["state"]
            and file_sha256(data, "local-file-index", "objects", object_id) == want["sha256"]
        )
        yield "local file snapshots, record and bytes", want["name"], same


def blender(seed, data):
    for name in ("switch", "apps"):
        yield "Blender's files", name, file_json(data, "blender", name + ".json") == seed["blender"][name]


def electron(seed, data):
    # (not the lid's: the released app turns it off by itself where the computer cannot hold it)
    prefs = file_json(data, "app-preferences.json") or {}
    for key in ("airDropName", "showInAirDrop", "notchSideWidth", "showInNotch"):
        yield "the desktop's choices", key, same_value(prefs.get(key), seed["desktop"][key])
    with tempfile.TemporaryDirectory(prefix="comma-drill-") as scratch:
        name = seed["database"] + ".sqlite"
        for end in ("", "-wal"):
            source = os.path.join(data, "core", name + end)
            if end == "" or os.path.exists(source):
                shutil.copyfile(source, os.path.join(scratch, name + end))
        db = sqlite3.connect(os.path.join(scratch, name))
        try:
            docs = dict(db.execute("SELECT name, json FROM doc"))
            metas = dict(db.execute("SELECT key, json FROM meta"))
        finally:
            db.close()
    for key, value in seed["docs"].items():
        yield "the account database's documents", key, parsed(docs.get(key)) == value
    for key, value in seed["metas"].items():
        yield "the account database's marks and settings", key, parsed(metas.get(key)) == value
    yield from blender(seed, data)
    yield from local_files(seed, data)


def find(data, name):
    for folder, _, files in os.walk(data):
        if name in files:
            return os.path.join(folder, name)
    raise SystemExit("no " + name + " under the data folder")


def kept_rows(data):
    db = sqlite3.connect("file:" + find(data, "cache.sqlite").replace("\\", "/") + "?mode=ro", uri=True, timeout=10)
    try:
        return dict(db.execute("SELECT k, v FROM kv"))
    finally:
        db.close()


# What this app is given before hop 2, as a person's use of it would leave it: the rows, and the desktop's choice. The
# Electron app holds another value of each (seeded; the menu bar's icon by its default).
OWN_ROWS = {"draft:conv-drill-own": "Drill: this app's own words", "location_share:ws-drill-own": "1"}
OWN_DESKTOP = {"showInMenuBar": False}


def own(seed, data):
    kept = kept_rows(data)
    for key, value in OWN_ROWS.items():
        yield "this app's own rows", key, kept.get("acct:" + seed["account"] + ":" + key) == value
    prefs = file_json(data, "desktop-prefs.json") or {}
    for key, value in OWN_DESKTOP.items():
        yield "this app's own desktop choice", key, same_value(prefs.get(key), value)


def plant(seed, data):
    path = os.path.join(data, "desktop-prefs.json")
    prefs = file_json(path)
    if prefs is None and os.path.exists(path):
        raise SystemExit("desktop-prefs.json does not read")
    db = sqlite3.connect(find(data, "cache.sqlite"), timeout=10)
    try:
        with db:
            for key, value in OWN_ROWS.items():
                db.execute("INSERT OR REPLACE INTO kv(k, v) VALUES(?, ?)", ("acct:" + seed["account"] + ":" + key, value))
    finally:
        db.close()
    with open(path, "w", encoding="utf-8") as f:
        json.dump({**(prefs or {}), **OWN_DESKTOP}, f)
    yield from own(seed, data)


def pion(seed, data):
    kept = kept_rows(data)
    mine = lambda what: kept.get("acct:" + seed["account"] + ":" + what)
    docs, metas, workspace, station = seed["docs"], seed["metas"], seed["workspace"], seed["station"]
    chat = "station:" + station + ":7"
    home = metas["workspaceChat:" + workspace]
    group = home["groupId"] + "/"

    # (Home's draft is under its workspace's Home, not its conversation)
    for what, words in (
        ("draft:home:" + workspace, docs["chatDraft:" + group + home["conversationId"]]),
        ("draft:conv-drill-task", docs["chatDraft:" + group + "conv-drill-task"]),
        ("draft:conv-drill-old", docs["chat:" + group + "conv-drill-old"]["draft"]),
        ("draft:" + chat, docs["stations.draft." + station + ".7"]["text"]),
    ):
        yield "drafts", what, mine(what) == words

    # (each waits for the person: `earlier_app`, never sent by itself)
    sends = {row[0]: row for row in parsed(mine("sends:conv-drill-task")) or [] if isinstance(row, list) and row}
    for send in docs["chatPending:" + group + "conv-drill-task"]:
        want = [send["clientRequestId"], send["text"], send["createdAt"], send.get("replyToMessageId", ""), [], "earlier_app"]
        yield "messages not sent yet, held for the person", send["clientRequestId"], sends.get(send["clientRequestId"]) == want
    outbox = {row.get("key"): row for row in parsed(mine("station-outbox:" + chat)) or [] if isinstance(row, dict)}
    for send in docs["stations.outbox." + station + ".7"]:
        row = outbox.get(send["key"]) or {}
        same = (row.get("text"), row.get("workspace"), row.get("state"), row.get("after")) == (send["text"], workspace, "failed", send["after"])
        yield "messages not sent yet, held for the person", send["key"], same

    for key in ("marks:taskReviewSeen", "marks:inboxUnread", "marks:inboxDeleted"):
        yield "Inbox marks (review seen, marked unread, deleted)", key, parsed(mine(key)) == metas[key]
    yield "the workspace shown", "current_ws", mine("current_ws") == metas["activeWorkspace"]
    yield "location sharing and the screen's quality", "location_share", mine("location_share:" + workspace) == ("1" if metas["location:share:" + workspace] else "0")
    yield "location sharing and the screen's quality", "screens:quality", parsed(mine("screens:quality")) == metas["screens:quality"]
    for key, value in docs.items():
        if key.startswith(("miniAppDevice", "dynamicUiState")):
            yield "what Mini Apps and generated UI saved", key, parsed(mine(key)) == value

    prefs = file_json(data, "desktop-prefs.json") or {}
    for key in ("airDropName", "showInAirDrop", "notchSideWidth", "showInNotch"):
        yield "the desktop's choices (AirDrop, its name, the Notch and its width)", key, same_value(prefs.get(key), seed["desktop"][key])
    # (seeded on, and off on every Windows computer: the released Electron app turns it off itself. So this does not show
    # that it was taken, and says so: comma_desktop's own tests do)
    key = "keepAwakeWhenLidClosed"
    yield "NOT SHOWN TAKEN: the choice only a Mac can hold is off on this computer (the lid)", key, prefs.get(key) is False
    yield from blender(seed, data)
    yield from local_files(seed, data)

    # (each part settled is written down, so the next launch takes nothing again)
    record = file_json(data, "electron-config-import.json") or {}
    done = record.get("done") if record.get("v") == 1 else []
    for part in ("desk", "mac-apps", "blender-switch", "blender-apps", "compute", "local-disposals", "local-files", "paired-devices", "core:" + seed["database"]):
        yield "the import's record", part, part in (done or [])
    yield "the import's record", "comma.legacy-core-done", kept.get("comma.legacy-core-done:" + seed["database"]) == "1"


if __name__ == "__main__":
    side, seed_path, data_path = sys.argv[1:]
    print(json.dumps(rows_of({"electron": electron, "own": own, "pion": pion, "plant": plant}[side](file_json(seed_path), data_path)), ensure_ascii=False))
