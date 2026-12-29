import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { DBHandlerClient } from "prostgles-client";
import { createSync } from "prostgles-client/dist/SyncedTable/createSync";
import type { SyncDebugEvent } from "prostgles-client/dist/prostgles";
import {
  getSyncChannelName,
  ReplicationProtocol,
  type AnyObject,
  type SocketCallback,
  type SyncTableInfo,
} from "prostgles-types";
import { io } from "socket.io-client";

const idObj = { id: 1 };
const initial = { ...idObj, updated: "1", value: "initial" };
const delayed = { ...initial, updated: "9", value: "server" };

test("a delayed sync response cannot undo a newer local edit", async ({ mock }) => {
  const { row, handlers, ignoredUpdates, writes } = await createEditedRow(mock, {
    update: assert.fail,
  });
  const edited = row.$get();
  await handlers.UpdateRequest({ state: "syncing", data: [delayed] });
  assert.deepEqual(row.$get(), edited);
  assert.deepEqual(writes, [edited]);

  const newer = { ...initial, updated: "11", value: "newer" };
  await handlers.UpdateRequest({ state: "syncing", data: [newer] });
  assert.deepEqual(row.$get(), newer);
  assert.deepEqual(ignoredUpdates, [{ idObj, localVersion: 10, serverVersion: "9" }]);
});

test("insert-only sync sends new rows and accepts server updates", async ({ mock }) => {
  const { row, handlers, ignoredUpdates, writes } = await createEditedRow(mock, {
    insert: assert.fail,
  });
  const snapshot = await handlers.PullRequest({
    from_synced: undefined,
    to_synced: undefined,
    offset: 0,
    limit: 10,
  });
  assert.deepEqual(snapshot, { success: true, data: [initial] });
  assert.deepEqual(writes, []);

  const newRow = { ...initial, id: 2 };
  await row.$cloneMultiSync(() => {}).$upsert([newRow]);
  await handlers.UpdateRequest({ state: "syncing", data: [delayed] });
  assert.deepEqual(writes, [{ ...newRow, updated: 10 }]);
  assert.deepEqual(row.$get(), delayed);
  assert.deepEqual(ignoredUpdates, []);
});

const createEditedRow = async (
  mock: typeof test.mock,
  permissions: Pick<DBHandlerClient[string], "insert" | "update">,
) => {
  const socket = io({ autoConnect: false });
  const name = "records";
  const filter = {};
  const select = "*";
  const syncInfo = {
    id_fields: ["id"],
    synced_field: "updated",
    batch_size: 10,
    throttle: 0,
  } satisfies SyncTableInfo;
  mock.method(socket, "emit", (_event: string, _request: unknown, reply: SocketCallback) => {
    reply(undefined, {
      ...syncInfo,
      channelName: getSyncChannelName({ tableName: name, filter, select }),
      data: [initial],
      isSynced: true,
    } satisfies ReplicationProtocol.CreateSchemaResponse);
  });

  /* Deliver the server batch after the edit without relying on network timing. */
  const writes: AnyObject[] = [];
  let clientHandlers: ReplicationProtocol.IncomingHandlers<"client"> | undefined;
  const getHandlers: typeof ReplicationProtocol.getClientHandlers = (_, _socket, handlers) => {
    clientHandlers = handlers;
    return {
      ClientSyncRequest: async (request) => {
        if (request.state === "syncing-data") {
          writes.push(...request.data);
        }
        return { success: true };
      },
    };
  };
  mock.method(ReplicationProtocol, "getClientHandlers", getHandlers);
  const ignoredUpdates: SyncDebugEvent["data"][] = [];
  const table = await createSync(socket, {
    name,
    filter,
    select,
    columns: [],
    db: { [name]: { _syncInfo: syncInfo, ...permissions } },
    onDebug: ({ command, info, data }) => {
      if (command === "onUpdates" && info === "Ignored older server row") {
        ignoredUpdates.push(data);
      }
    },
  });
  assert.ok(clientHandlers);
  await clientHandlers.UpdateRequest({ state: "synced", isSynced: true });
  const row = table.syncOne<typeof initial>(idObj, () => {});
  mock.method(Date, "now", () => 10);
  await row.$update({ value: "local" });
  assert.equal(row.$get()?.value, "local");
  return { row, handlers: clientHandlers, ignoredUpdates, writes };
};
