import type { DependencyList } from "react";
import { isEqual } from "prostgles-types";
import { reactImports } from "./reactImports";
const { getReact, useRef } = reactImports;
const React = getReact();
type React = typeof import("react");
export const useDeepCompareMemoize = <T>(value: T): T => useCompareMemoize(value, isEqual);

export const useMemoDeep: React["useMemo"] = (callback, deps) => {
  const memoizedDeps = useCompareMemoize(deps, areDependenciesEqual);
  /* eslint-disable-next-line react-hooks/exhaustive-deps */
  return React.useMemo(callback, memoizedDeps);
};

export const useEffectDeep: React["useEffect"] = (callback, deps) => {
  const memoizedDeps = useCompareMemoize(deps, areDependenciesEqual);
  /* eslint-disable-next-line react-hooks/exhaustive-deps */
  React.useEffect(callback, memoizedDeps);
};

const useCompareMemoize = <T>(
  value: T,
  areValuesEqual: (current: T, previous: T) => boolean,
): T => {
  const ref = useRef(value);
  if (!areValuesEqual(value, ref.current)) {
    ref.current = value;
  }
  return ref.current;
};

const areDependenciesEqual = (
  current: DependencyList | undefined,
  previous: DependencyList | undefined,
): boolean => {
  if (current === previous) return true;
  if (!current || !previous || current.length !== previous.length) return false;
  for (const [index, dependency] of current.entries()) {
    if (!isEqual(dependency, previous[index])) return false;
  }
  return true;
};
