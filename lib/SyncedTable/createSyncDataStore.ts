import {
  getKeys,
  getSyncRowKey,
  isDefined,
  isEmpty,
  isEqual,
  isObject,
  pickKeys,
  type AnyObject,
  type SyncBatchParams,
} from "prostgles-types";
import { quickClone, type SyncedTableOptions } from "./SyncedTable";
import type { SyncInfo } from "../prostgles";

export const createSyncDataStore = ({
  id_fields,
  synced_field,
  filter,
  columns,
}: Pick<SyncInfo, "id_fields" | "synced_field"> &
  Pick<SyncedTableOptions, "filter" | "columns">) => {
  const itemsMap = new Map<string, AnyObject>();
  let serverItems: Map<string, AnyObject> | undefined;

  const idFieldsSorted = [...id_fields].sort();
  const syncFieldSorted = [synced_field, ...id_fields].sort();

  const getIdStr = (d: AnyObject) => getSyncRowKey(d, idFieldsSorted);
  const getIdObj = (d: AnyObject) => pickKeys(d, idFieldsSorted, false);
  const getRowSyncObj = (d: AnyObject) => pickKeys(d, syncFieldSorted, false);

  /**
   * Returns the current data ordered by synced_field ASC and matching the main filter;
   */
  const getItems = <T extends AnyObject = AnyObject>(source = itemsMap): T[] => {
    let items: T[] = [];

    items = Array.from(source.values()).map((d) => ({ ...(d as T) }));

    const syncFields = [synced_field, ...idFieldsSorted];
    items = items
      .filter((d) => {
        return !filter || !getKeys(filter).find((key) => d[key] !== filter![key]);
      })
      .sort((a, b) =>
        syncFields
          .map(
            (key) =>
              (a[key] < b[key] ? -1
              : a[key] > b[key] ? 1
              : 0) as any,
          )
          .find((v) => v),
      );

    return quickClone(items);
  };

  const getBatch = (
    { from_synced, to_synced, offset, limit }: SyncBatchParams = { offset: 0, limit: undefined },
  ) => {
    const items = getItems(serverItems ?? itemsMap);
    let res = items
      .map((c) => ({ ...c }))
      .filter(
        (c) =>
          (!Number.isFinite(from_synced) || +c[synced_field] >= +from_synced!) &&
          (!Number.isFinite(to_synced) || +c[synced_field] <= +to_synced!),
      );

    if (offset || limit) {
      res = res.splice(offset ?? 0, limit || res.length);
    }
    return res;
  };
  const setItem = (
    row: AnyObject,
    { localOnly, remove }: { localOnly: boolean; remove?: boolean },
  ) => {
    const id = getIdStr(row);
    if (localOnly) {
      /* Keep the server's snapshot for sync requests, including its original timestamps. */
      serverItems ??= new Map(itemsMap);
    }
    const item = remove ? undefined : quickClone(row);
    const targets = !localOnly && serverItems ? [itemsMap, serverItems] : [itemsMap];
    for (const items of targets) {
      if (item) {
        items.set(id, item);
      } else {
        items.delete(id);
      }
    }
  };
  const setItems = (_items: AnyObject[]): void => {
    const items = quickClone(_items);
    itemsMap.clear();
    serverItems = undefined;
    items.forEach((item) => {
      const id = getIdStr(item);
      itemsMap.set(id, { ...item });
    });
  };

  const getItem = <T = AnyObject>(idObj: Partial<T>): T | undefined => {
    const matchedItem = (
      id_fields.every((field) => Object.hasOwn(idObj, field)) ?
        itemsMap.get(getIdStr(idObj))
      : Array.from(itemsMap.values()).find((item) =>
          Object.entries(idObj).every(([field, value]) => item[field] === value),
        )) as T | undefined;

    return quickClone(matchedItem);
  };

  /**
   * Ensures that all object keys match valid column names
   */
  const checkItemCols = (item: AnyObject) => {
    if (columns.length) {
      const badCols = Object.keys({ ...item }).filter((k) => !columns.find((c) => c.name === k));
      if (badCols.length) {
        throw `Unexpected columns in sync item update: ` + badCols.join(", ");
      }
    }
  };

  const getDelta = (o: AnyObject, n: AnyObject): AnyObject => {
    if (isEmpty(o)) return { ...n };
    return Object.fromEntries(
      Object.entries({ ...n })
        .filter(([k]) => !id_fields.includes(k))
        .map(([k, v]) => {
          if (!Object.hasOwn(o, k) || !isEqual(v, o[k])) {
            const vClone =
              isObject(v) ? { ...v }
              : Array.isArray(v) ? v.slice(0)
              : v;
            return [k, vClone];
          }
        })
        .filter(isDefined),
    );
  };

  const matchesFilter = (item: AnyObject | undefined) => {
    return Boolean(
      item &&
        (!filter || isEmpty(filter) || !Object.keys(filter).find((k) => filter![k] !== item[k])),
    );
  };
  const matchesIdObj = (a: AnyObject | undefined, b: AnyObject | undefined) => {
    return Boolean(a && b && idFieldsSorted.every((key) => a[key] === b[key]));
  };

  return {
    getItems,
    getBatch,
    getIdObj,
    getRowSyncObj,
    getDelta,
    setItems,
    checkItemCols,
    setItem,
    getItem,
    matchesIdObj,
    matchesFilter,
  };
};
