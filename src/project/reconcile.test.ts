import assert from "node:assert/strict";
import { test } from "node:test";
import { currentValue, type Lockfile } from "./lockfile.ts";
import {
  findCloudByHash,
  localValue,
  reconcile,
  rewriteMap,
  setCloudId,
  staleLocalCopies,
} from "./reconcile.ts";

const DOOR_V1 = "a".repeat(64);
const DOOR_V2 = "b".repeat(64);

test("adds new assets", () => {
  const { lockfile, changes } = reconcile(
    [{ path: "sfx/door.ogg", hash: DOOR_V1 }],
    {},
  );

  assert.deepEqual(changes, [{ kind: "added", path: "sfx/door.ogg" }]);
  assert.equal(
    currentValue(lockfile["sfx/door.ogg"]),
    "rbxasset://assetman/sfx/door.aaaaaaaa.ogg",
  );
  assert.deepEqual(lockfile["sfx/door.ogg"].history, []);
});

test("unchanged assets produce no changes", () => {
  const first = reconcile([{ path: "sfx/door.ogg", hash: DOOR_V1 }], {});
  const second = reconcile(
    [{ path: "sfx/door.ogg", hash: DOOR_V1 }],
    first.lockfile,
  );

  assert.deepEqual(second.changes, []);
  assert.deepEqual(second.lockfile, first.lockfile);
});

test("modifying an asset moves the old value into history", () => {
  const first = reconcile([{ path: "sfx/door.ogg", hash: DOOR_V1 }], {});
  const { lockfile, changes } = reconcile(
    [{ path: "sfx/door.ogg", hash: DOOR_V2 }],
    first.lockfile,
  );

  assert.deepEqual(changes, [{ kind: "modified", path: "sfx/door.ogg" }]);
  assert.deepEqual(lockfile["sfx/door.ogg"].history, [
    localValue("sfx/door.ogg", DOOR_V1),
  ]);
  assert.equal(
    rewriteMap(lockfile).get(localValue("sfx/door.ogg", DOOR_V1)),
    localValue("sfx/door.ogg", DOOR_V2),
  );
});

test("detects moves by hash and keeps the cloud ID", () => {
  const before: Lockfile = {
    "door.ogg": {
      hash: DOOR_V1,
      local: localValue("door.ogg", DOOR_V1),
      cloud: { id: 123, hash: DOOR_V1, status: "approved" },
      history: [],
    },
  };
  const { lockfile, changes } = reconcile(
    [{ path: "sfx/door.ogg", hash: DOOR_V1 }],
    before,
  );

  assert.deepEqual(changes, [
    { kind: "moved", from: "door.ogg", path: "sfx/door.ogg" },
  ]);
  assert.equal(lockfile["door.ogg"], undefined);
  assert.equal(currentValue(lockfile["sfx/door.ogg"]), "rbxassetid://123");
});

test("moving an asset back removes its current value from history", () => {
  const first = reconcile([{ path: "door.ogg", hash: DOOR_V1 }], {});
  const moved = reconcile(
    [{ path: "sfx/door.ogg", hash: DOOR_V1 }],
    first.lockfile,
  );
  const back = reconcile([{ path: "door.ogg", hash: DOOR_V1 }], moved.lockfile);

  assert.deepEqual(back.lockfile["door.ogg"].history, [
    localValue("sfx/door.ogg", DOOR_V1),
  ]);
});

test("moving a local-only asset rewrites its old local path", () => {
  const first = reconcile([{ path: "door.ogg", hash: DOOR_V1 }], {});
  const { lockfile } = reconcile(
    [{ path: "sfx/door.ogg", hash: DOOR_V1 }],
    first.lockfile,
  );

  assert.equal(
    rewriteMap(lockfile).get(localValue("door.ogg", DOOR_V1)),
    localValue("sfx/door.ogg", DOOR_V1),
  );
});

test("deletes keep history, and re-adding the same content revives the entry", () => {
  const first = reconcile([{ path: "door.ogg", hash: DOOR_V1 }], {});
  const deleted = reconcile([], first.lockfile);

  assert.deepEqual(deleted.changes, [{ kind: "deleted", path: "door.ogg" }]);
  assert.equal(deleted.lockfile["door.ogg"].deleted, true);
  assert.deepEqual(deleted.lockfile["door.ogg"].history, [
    localValue("door.ogg", DOOR_V1),
  ]);
  assert.equal(rewriteMap(deleted.lockfile).size, 0);

  const revived = reconcile(
    [{ path: "ui/door.ogg", hash: DOOR_V1 }],
    deleted.lockfile,
  );
  assert.deepEqual(revived.changes, [
    { kind: "moved", from: "door.ogg", path: "ui/door.ogg" },
  ]);
  assert.equal(revived.lockfile["ui/door.ogg"].deleted, undefined);
});

test("never rewrites a value that is still current for another asset", () => {
  const lockfile: Lockfile = {
    "a.png": {
      hash: DOOR_V2,
      local: "rbxasset://a2",
      history: ["rbxassetid://5"],
    },
    "b.png": {
      hash: DOOR_V1,
      local: "rbxasset://b",
      cloud: { id: 5, hash: DOOR_V1, status: "approved" },
      history: [],
    },
  };

  assert.equal(rewriteMap(lockfile).has("rbxassetid://5"), false);
});

test("uploading moves the local value into history, and editing switches back to local", () => {
  const { lockfile } = reconcile([{ path: "sfx/door.ogg", hash: DOOR_V1 }], {});
  const entry = lockfile["sfx/door.ogg"];
  const localV1 = localValue("sfx/door.ogg", DOOR_V1);

  setCloudId(entry, 42);
  assert.equal(currentValue(entry), "rbxassetid://42");
  assert.deepEqual(entry.history, [localV1]);
  assert.equal(rewriteMap(lockfile).get(localV1), "rbxassetid://42");

  const edited = reconcile([{ path: "sfx/door.ogg", hash: DOOR_V2 }], lockfile);
  const editedEntry = edited.lockfile["sfx/door.ogg"];
  assert.equal(currentValue(editedEntry), localValue("sfx/door.ogg", DOOR_V2));
  assert.ok(editedEntry.history.includes("rbxassetid://42"));
});

test("finds earlier uploads of the same content", () => {
  const { lockfile } = reconcile(
    [
      { path: "a.ogg", hash: DOOR_V1 },
      { path: "b.ogg", hash: DOOR_V1 },
    ],
    {},
  );
  setCloudId(lockfile["a.ogg"], 42, "approved");

  assert.deepEqual(findCloudByHash(lockfile, DOOR_V1), {
    id: 42,
    hash: DOOR_V1,
    status: "approved",
  });
  assert.equal(findCloudByHash(lockfile, DOOR_V2), undefined);
});

test("lists old local copies, keeping current ones and other projects' files", () => {
  const { lockfile } = reconcile(
    [
      { path: "sfx/door.ogg", hash: DOOR_V1 },
      { path: "ui/logo.png", hash: DOOR_V1 },
    ],
    {},
  );
  const v1 = lockfile["sfx/door.ogg"].local;
  const logo = lockfile["ui/logo.png"].local;
  setCloudId(lockfile["ui/logo.png"], 42);

  const { lockfile: edited } = reconcile(
    [{ path: "sfx/door.ogg", hash: DOOR_V2 }],
    lockfile,
  );
  edited["sfx/door.ogg"].history.push(
    "rbxassetid://7",
    "rbxasset://textures/face.png",
  );

  // door's old copy and the deleted logo's copy; the uploaded ID and built-in textures are ignored.
  assert.deepEqual(
    staleLocalCopies(edited).sort(),
    [v1!.slice("rbxasset://".length), logo!.slice("rbxasset://".length)].sort(),
  );
  assert.deepEqual(staleLocalCopies(lockfile), []);
});

test("a copy renamed only in case isn't stale", () => {
  const { lockfile } = reconcile(
    [{ path: "props/Barrel.fbx", hash: DOOR_V1 }],
    {},
  );
  const renamed = reconcile(
    [{ path: "props/barrel.fbx", hash: DOOR_V1 }],
    lockfile,
  );

  assert.deepEqual(staleLocalCopies(renamed.lockfile), []);
});
