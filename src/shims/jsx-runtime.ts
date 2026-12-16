// Runtime bridge to the host's `react/jsx-runtime`.
//
// JSX in the plugin is compiled with the automatic React runtime; the loader
// exposes the host's `react/jsx-runtime` namespace before the plugin script is
// injected, so elements and hooks both belong to the host's React.

interface JsxRuntime {
  readonly Fragment: unknown;
  readonly jsx: (...args: never[]) => unknown;
  readonly jsxs: (...args: never[]) => unknown;
  readonly jsxDEV?: (...args: never[]) => unknown;
}

function getRuntime(): JsxRuntime {
  const value = (globalThis as { __YACR_JSX_RUNTIME__?: JsxRuntime }).__YACR_JSX_RUNTIME__;
  if (value === undefined) throw new Error('plugin.react_unavailable');
  return value;
}

const runtime = getRuntime();
export const Fragment = runtime.Fragment;
export const jsx = runtime.jsx;
export const jsxs = runtime.jsxs;
export const jsxDEV = runtime.jsxDEV ?? runtime.jsx;
