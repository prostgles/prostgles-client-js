import {
  ABORTABLE_METHODS,
  type AnyObject,
  CHANNELS,
  type DBSchemaTable,
  getAllowedTableMethods,
  includes,
  isObject,
  type SelectParams,
} from "prostgles-types";
import type { getSubscriptionHandler } from "./getSubscriptionHandler";
import type { getSyncHandler } from "./getSyncHandler";
import { sendSocketRequest } from "./sendSocketRequest";
import { useFetch } from "./hooks/useFetch";
import { useSubscribe } from "./hooks/useSubscribe";
import { useSync } from "./hooks/useSync";
import {
  type AnyFunction,
  type DBHandlerClient,
  type HookOptions,
  type InitOptions,
  type TableHandlerClient,
} from "./prostgles";
import {
  type OnChange,
  type OnChangeOne,
  type OnErrorHandler,
  quickClone,
  type Sync,
  type SyncOne,
  type SyncOneOptions,
  type SyncOptions,
} from "./SyncedTable/SyncedTable";

type Args = {
  tableSchema: DBSchemaTable[] | undefined;
  onDebug: InitOptions["onDebug"];
  socket: InitOptions["socket"];
  syncHandlerV2: ReturnType<typeof getSyncHandler>;
  subscriptionHandler: ReturnType<typeof getSubscriptionHandler>;
};

type TableCommand = ReturnType<typeof getAllowedTableMethods>[number];
const prefix = CHANNELS._preffix;

export const getDB = <DBSchema = void>({
  tableSchema,
  onDebug,
  syncHandlerV2,
  subscriptionHandler,
  socket,
}: Args) => {
  /* Building DB object */
  const checkSubscriptionArgs = (
    basicFilter: AnyObject | undefined,
    options: AnyObject | undefined,
    onChange: AnyFunction,
    onError?: AnyFunction,
  ) => {
    if (
      (basicFilter !== undefined && !isObject(basicFilter)) ||
      (options !== undefined && !isObject(options)) ||
      !(typeof onChange === "function") ||
      (onError !== undefined && typeof onError !== "function")
    ) {
      throw "Expecting: ( basicFilter<object>, options<object>, onChange<function> , onError?<function>) but got something else";
    }
  };
  const subscribeCommands = ["subscribe", "subscribeOne"] as const;

  const db: Partial<DBHandlerClient> = Object.create(null);

  const schemaClone = quickClone(tableSchema) ?? [];
  schemaClone.forEach(({ name: tableName, publishInfo, columns }) => {
    const allowedCommands = getAllowedTableMethods({ publishInfo });
    const dboTable: Partial<TableHandlerClient & Record<TableCommand, unknown>> = {};
    db[tableName] = dboTable;
    allowedCommands
      .sort(
        (a, b) => Number(includes(subscribeCommands, a)) - Number(includes(subscribeCommands, b)),
      )
      .forEach((command) => {
        if (command === "sync") {
          const syncConfig = publishInfo.select?.syncConfig;
          if (!syncConfig) {
            throw `Table ${tableName} does not have syncConfig in publishInfo.select`;
          }
          dboTable._syncInfo = { ...syncConfig };

          const syncOne = (async (
            basicFilter,
            options: SyncOneOptions = { handlesOnData: true },
            onChange: OnChangeOne<AnyObject, SyncOneOptions>,
            onError?: OnErrorHandler,
          ) => {
            await onDebug?.({
              type: "table",
              command: "syncOne",
              tableName,
              data: { basicFilter, options },
            });
            checkSubscriptionArgs(basicFilter, options, onChange);
            return (
              await syncHandlerV2.getTableSyncFunctions({ db, tableName, columns })
            ).addSyncOne(basicFilter, options, onChange, onError);
          }) as SyncOne<AnyObject>;

          const sync = (async (
            basicFilter,
            options: SyncOptions = { handlesOnData: true },
            onChange: OnChange<AnyObject, SyncOptions>,
            onError?: OnErrorHandler,
          ) => {
            await onDebug?.({
              type: "table",
              command: "sync",
              tableName,
              data: { basicFilter, options },
            });
            checkSubscriptionArgs(basicFilter, options, onChange);
            return (await syncHandlerV2.getTableSyncFunctions({ db, tableName, columns })).addSync(
              basicFilter,
              options,
              onChange,
              onError,
            );
          }) as Sync<AnyObject>;

          dboTable.sync = sync;
          dboTable.syncOne = syncOne;
          dboTable.useSync = (basicFilter, options, hookOptions) =>
            // eslint-disable-next-line react-hooks/rules-of-hooks
            useSync(sync, basicFilter, options, hookOptions);
          dboTable.useSyncOne = (basicFilter, options, hookOptions) =>
            // eslint-disable-next-line react-hooks/rules-of-hooks
            useSync(syncOne, basicFilter, options, hookOptions);
        } else if (includes(subscribeCommands, command)) {
          const subFunc = async function (param1 = {}, param2 = {}, onChange) {
            await onDebug?.({
              type: "table",
              command: command as (typeof subscribeCommands)[number],
              tableName,
              data: { param1, param2, onChange },
            });
            checkSubscriptionArgs(param1, param2, onChange);
            return subscriptionHandler.addSub(
              db,
              { tableName, command, param1, param2 },
              onChange,
              (err) => {
                console.error(`Subscription error on table ${tableName}:`, err);
              },
            );
          };
          dboTable[command] = subFunc;
          const SUBSCRIBE_ONE = "subscribeOne";

          /**
           * React hooks
           */
          const handlerName = command === "subscribe" ? "useSubscribe" : "useSubscribeOne";
          dboTable[handlerName] = (filter, options, hookOptions) =>
            // eslint-disable-next-line react-hooks/rules-of-hooks
            useSubscribe(subFunc, command === SUBSCRIBE_ONE, filter, options, hookOptions) as any;

          if (command === SUBSCRIBE_ONE || !subscribeCommands.includes(SUBSCRIBE_ONE)) {
            dboTable[SUBSCRIBE_ONE] = async function (param1, param2, onChange) {
              await onDebug?.({
                type: "table",
                command: SUBSCRIBE_ONE,
                tableName,
                data: { param1, param2, onChange },
              });
              checkSubscriptionArgs(param1, param2, onChange);

              const onChangeOne = (rows) => {
                onChange(rows[0]);
              };
              return subscriptionHandler.addSub(
                db,
                { tableName, command, param1, param2 },
                onChangeOne,
              );
            };
          }
        } else {
          const request = async <Result>(
            param1?: unknown,
            param2?: unknown,
            param3?: AnyObject,
          ) => {
            await onDebug?.({
              type: "table",
              command: command as any,
              tableName,
              data: { param1, param2, param3 },
            });
            const { abortSignal, ...restOfParam2 } =
              includes(ABORTABLE_METHODS, command) ? ((param2 ?? {}) as SelectParams) : {};
            let abortSignalId: string | undefined;
            if (abortSignal && abortSignal instanceof AbortSignal) {
              abortSignalId = crypto.randomUUID();
              const abortHandler = () => {
                socket.emit(prefix, {
                  tableName,
                  command: "abort",
                  param1: { command, abortSignalId },
                });
              };
              abortSignal.addEventListener("abort", abortHandler, { once: true });
            }
            return sendSocketRequest<Result>(socket, prefix, {
              tableName,
              command,
              param1,
              param2: abortSignal ? restOfParam2 : param2,
              param3: { ...param3, abortSignalId },
            });
          };
          if (command === "getColumns") {
            dboTable[command] = async (lang, params, param3?: AnyObject) => {
              if (!lang && !params && !param3) {
                const columns = tableSchema?.find((t) => t.name === tableName)?.columns;
                if (columns) return columns;
              }
              return request(lang, params, param3);
            };
          } else {
            dboTable[command] = request;
          }
        }
      });
    const { find, findOne, count, size } = dboTable;
    if (find) {
      const useFind = createFetchHook(find);
      dboTable.useFind = useFind;
    }
    if (findOne) {
      const useFindOne = createFetchHook(findOne);
      dboTable.useFindOne = useFindOne;
    }
    if (count) dboTable.useCount = createFetchHook(count);
    if (size) dboTable.useSize = createFetchHook(size);
  });

  return { db: db as Partial<DBHandlerClient<DBSchema>> };
};

const createFetchHook = <Filter, Params, Result>(
  method: (filter?: Filter, params?: Params) => Promise<Result>,
) => {
  const useTableFetch = (filter?: Filter, params?: Params, hookOptions?: HookOptions) =>
    useFetch(method, [filter, params], hookOptions);
  return useTableFetch;
};
