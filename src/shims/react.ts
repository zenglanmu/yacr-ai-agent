// Runtime bridge to the host's React instance.
//
// The plugin build aliases `react` to this module so the plugin and the host
// share exactly one React copy (hooks resolve against the host's dispatcher).
// The shell installs `globalThis.__YACR_REACT__` before injecting the plugin.

import type * as ReactTypes from 'react';

function getReact(): typeof ReactTypes {
  const value = (globalThis as { __YACR_REACT__?: typeof ReactTypes }).__YACR_REACT__;
  if (value === undefined) throw new Error('plugin.react_unavailable');
  return value;
}

const React = getReact();
export default React;
export const createContext = React.createContext;
export const useCallback = React.useCallback;
export const useContext = React.useContext;
export const useEffect = React.useEffect;
export const useMemo = React.useMemo;
export const useRef = React.useRef;
export const useState = React.useState;
export const useSyncExternalStore = React.useSyncExternalStore;
export const Fragment = React.Fragment;
