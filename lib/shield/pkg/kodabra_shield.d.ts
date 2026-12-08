/* tslint:disable */
/* eslint-disable */
export function start(): void;
export class Shield {
  private constructor();
  free(): void;
  /**
   * Generic class and id rules. `classes` and `ids` are newline-separated.
   */
  hidden_css(url: string, classes: string, ids: string): string;
  /**
   * CSS that hides elements EasyList already knows about for this page.
   */
  cosmetic_css(url: string): string;
  /**
   * `rules` is one or more Adblock Plus lists joined together.
   */
  static parse(rules: string): Shield;
  /**
   * True when the engine would cancel this request.
   */
  blocked(url: string, source: string, kind: string): boolean;
}

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
  readonly memory: WebAssembly.Memory;
  readonly __wbg_shield_free: (a: number, b: number) => void;
  readonly shield_blocked: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => number;
  readonly shield_cosmetic_css: (a: number, b: number, c: number) => [number, number];
  readonly shield_hidden_css: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number];
  readonly shield_parse: (a: number, b: number) => number;
  readonly start: () => void;
  readonly __wbindgen_free: (a: number, b: number, c: number) => void;
  readonly __wbindgen_malloc: (a: number, b: number) => number;
  readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
  readonly __wbindgen_export_3: WebAssembly.Table;
  readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;
/**
* Instantiates the given `module`, which can either be bytes or
* a precompiled `WebAssembly.Module`.
*
* @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
*
* @returns {InitOutput}
*/
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
* If `module_or_path` is {RequestInfo} or {URL}, makes a request and
* for everything else, calls `WebAssembly.instantiate` directly.
*
* @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
*
* @returns {Promise<InitOutput>}
*/
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
