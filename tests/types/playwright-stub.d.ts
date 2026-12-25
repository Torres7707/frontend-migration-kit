declare const process: {
  env: Record<string, string | undefined>;
  cwd(): string;
  exit(code?: number): never;
  platform: string;
};

declare module 'node:fs' {
  export function existsSync(filePath: string): boolean;
  export function readFileSync(filePath: string, encoding: string): string;
  export function readFileSync(filePath: string): Uint8Array;
  export function writeFileSync(filePath: string, data: string | Uint8Array, encoding?: string): void;
  export function mkdirSync(dirPath: string, options?: { recursive?: boolean }): string | undefined;
  export function rmSync(targetPath: string, options?: { recursive?: boolean; force?: boolean }): void;
  export function readdirSync(dirPath: string, options?: { withFileTypes?: boolean }): unknown[];
  export function statSync(filePath: string): { isFile(): boolean; isDirectory(): boolean; size: number };
  export function copyFileSync(src: string, dest: string): void;
  export function appendFileSync(filePath: string, data: string, encoding?: string): void;
  const fs: {
    existsSync: typeof existsSync;
    readFileSync: typeof readFileSync;
    writeFileSync: typeof writeFileSync;
    mkdirSync: typeof mkdirSync;
    rmSync: typeof rmSync;
    readdirSync: typeof readdirSync;
    statSync: typeof statSync;
    copyFileSync: typeof copyFileSync;
    appendFileSync: typeof appendFileSync;
  };
  export default fs;
}

declare module 'node:path' {
  export function join(...paths: string[]): string;
  export function resolve(...paths: string[]): string;
  export function dirname(filePath: string): string;
  export function basename(filePath: string, suffix?: string): string;
  export function extname(filePath: string): string;
  export function relative(from: string, to: string): string;
  export const sep: string;
  export const posix: {
    join(...paths: string[]): string;
    resolve(...paths: string[]): string;
    relative(from: string, to: string): string;
  };
  const path: {
    join: typeof join;
    resolve: typeof resolve;
    dirname: typeof dirname;
    basename: typeof basename;
    extname: typeof extname;
    relative: typeof relative;
    sep: string;
    posix: typeof posix;
  };
  export default path;
}

declare module '@playwright/test' {
  export interface BrowserContextOptions {
    storageState?:
      | string
      | {
          cookies: Array<Record<string, unknown>>;
          origins: Array<{
            origin: string;
            localStorage: Array<{ name: string; value: string }>;
          }>;
        };
    recordHar?: {
      path: string;
      urlFilter?: string | RegExp;
      mode?: 'full' | 'minimal';
      content?: 'omit' | 'embed' | 'attach';
    };
    viewport?: { width: number; height: number } | null;
    locale?: string;
    timezoneId?: string;
    reducedMotion?: 'reduce' | 'no-preference';
    ignoreHTTPSErrors?: boolean;
    extraHTTPHeaders?: Record<string, string>;
    baseURL?: string;
    [key: string]: unknown;
  }

  export interface Request {
    url(): string;
    method(): string;
    headers(): Record<string, string>;
    postData(): string | null;
    postDataJSON(): unknown;
    resourceType(): string;
    allHeaders(): Promise<Record<string, string>>;
  }

  export interface Response {
    url(): string;
    status(): number;
    statusText(): string;
    ok(): boolean;
    headers(): Record<string, string>;
    request(): Request;
    text(): Promise<string>;
    json(): Promise<unknown>;
    body(): Promise<Uint8Array>;
  }

  export interface APIResponse {
    url(): string;
    status(): number;
    statusText(): string;
    ok(): boolean;
    headers(): Record<string, string>;
    text(): Promise<string>;
    json(): Promise<unknown>;
    body(): Promise<Uint8Array>;
    dispose(): Promise<void>;
  }

  export interface Route {
    request(): Request;
    abort(errorCode?: string): Promise<void>;
    continue(options?: { url?: string; method?: string; headers?: Record<string, string>; postData?: string }): Promise<void>;
    fulfill(options?: {
      status?: number;
      headers?: Record<string, string>;
      contentType?: string;
      body?: string | Uint8Array;
      json?: unknown;
      path?: string;
    }): Promise<void>;
    fetch(options?: Record<string, unknown>): Promise<APIResponse>;
    fallback(options?: Record<string, unknown>): Promise<void>;
  }

  export interface Locator {
    first(): Locator;
    last(): Locator;
    nth(index: number): Locator;
    locator(selector: string): Locator;
    filter(options: Record<string, unknown>): Locator;
    getByRole(role: string, options?: Record<string, unknown>): Locator;
    getByText(text: string | RegExp, options?: Record<string, unknown>): Locator;
    getByLabel(text: string | RegExp, options?: Record<string, unknown>): Locator;
    getByPlaceholder(text: string | RegExp, options?: Record<string, unknown>): Locator;
    getByTestId(testId: string | RegExp): Locator;
    click(options?: Record<string, unknown>): Promise<void>;
    fill(value: string, options?: Record<string, unknown>): Promise<void>;
    press(key: string, options?: Record<string, unknown>): Promise<void>;
    selectOption(values: string | string[] | Record<string, unknown>): Promise<string[]>;
    check(options?: Record<string, unknown>): Promise<void>;
    uncheck(options?: Record<string, unknown>): Promise<void>;
    hover(options?: Record<string, unknown>): Promise<void>;
    focus(): Promise<void>;
    textContent(options?: { timeout?: number }): Promise<string | null>;
    innerText(options?: { timeout?: number }): Promise<string>;
    inputValue(options?: { timeout?: number }): Promise<string>;
    isVisible(options?: { timeout?: number }): Promise<boolean>;
    isEnabled(options?: { timeout?: number }): Promise<boolean>;
    count(): Promise<number>;
    waitFor(options?: { state?: 'attached' | 'detached' | 'visible' | 'hidden'; timeout?: number }): Promise<void>;
    evaluate<R, Arg = unknown>(pageFunction: (el: Element, arg: Arg) => R | Promise<R>, arg?: Arg): Promise<R>;
    screenshot(options?: Record<string, unknown>): Promise<Uint8Array>;
    ariaSnapshot(options?: { timeout?: number }): Promise<string>;
  }

  export interface Page {
    goto(url: string, options?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' | 'commit'; timeout?: number }): Promise<Response | null>;
    url(): string;
    title(): Promise<string>;
    content(): Promise<string>;
    close(options?: { runBeforeUnload?: boolean }): Promise<void>;
    locator(selector: string): Locator;
    getByRole(role: string, options?: Record<string, unknown>): Locator;
    getByText(text: string | RegExp, options?: Record<string, unknown>): Locator;
    getByLabel(text: string | RegExp, options?: Record<string, unknown>): Locator;
    getByPlaceholder(text: string | RegExp, options?: Record<string, unknown>): Locator;
    getByTestId(testId: string | RegExp): Locator;
    addInitScript(script: () => unknown): Promise<void>;
    addInitScript<Arg>(script: (arg: Arg) => unknown, arg: Arg): Promise<void>;
    addInitScript(script: string | { path?: string; content?: string }): Promise<void>;
    route(url: string | RegExp | ((url: URL) => boolean), handler: (route: Route, request: Request) => unknown): Promise<void>;
    unroute(url: string | RegExp | ((url: URL) => boolean), handler?: (route: Route, request: Request) => unknown): Promise<void>;
    routeFromHAR(
      har: string,
      options?: {
        url?: string | RegExp;
        update?: boolean;
        notFound?: 'abort' | 'fallback';
        updateContent?: 'embed' | 'attach';
        updateMode?: 'full' | 'minimal';
      }
    ): Promise<void>;
    on(event: 'request', listener: (request: Request) => void): this;
    on(event: 'response', listener: (response: Response) => void): this;
    on(event: string, listener: (...args: unknown[]) => void): this;
    off(event: string, listener: (...args: unknown[]) => void): this;
    once(event: string, listener: (...args: unknown[]) => void): this;
    waitForLoadState(state?: 'load' | 'domcontentloaded' | 'networkidle', options?: { timeout?: number }): Promise<void>;
    waitForSelector(selector: string, options?: { state?: 'attached' | 'detached' | 'visible' | 'hidden'; timeout?: number }): Promise<Locator | null>;
    waitForURL(url: string | RegExp | ((url: URL) => boolean), options?: { timeout?: number; waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' | 'commit' }): Promise<void>;
    waitForTimeout(timeout: number): Promise<void>;
    evaluate<R>(pageFunction: () => R | Promise<R>): Promise<R>;
    evaluate<R, Arg>(pageFunction: (arg: Arg) => R | Promise<R>, arg: Arg): Promise<R>;
    screenshot(options?: Record<string, unknown>): Promise<Uint8Array>;
    setViewportSize(size: { width: number; height: number }): Promise<void>;
    clock: {
      install(options?: { time?: number | string | Date }): Promise<void>;
      fastForward(ticks: number | string): Promise<void>;
      pauseAt(time: number | string | Date): Promise<void>;
      resume(): Promise<void>;
      runFor(ticks: number | string): Promise<void>;
      setFixedTime(time: number | string | Date): Promise<void>;
      setSystemTime(time: number | string | Date): Promise<void>;
    };
  }

  export interface BrowserContext {
    newPage(): Promise<Page>;
    pages(): Page[];
    close(): Promise<void>;
    storageState(options?: { path?: string }): Promise<unknown>;
    route(url: string | RegExp | ((url: URL) => boolean), handler: (route: Route, request: Request) => unknown): Promise<void>;
    unroute(url: string | RegExp | ((url: URL) => boolean), handler?: (route: Route, request: Request) => unknown): Promise<void>;
    addCookies(cookies: Array<Record<string, unknown>>): Promise<void>;
    cookies(urls?: string | string[]): Promise<Array<Record<string, unknown>>>;
    addInitScript(script: (() => unknown) | string): Promise<void>;
    addInitScript<Arg>(script: (arg: Arg) => unknown, arg: Arg): Promise<void>;
  }

  export interface Browser {
    newContext(options?: BrowserContextOptions): Promise<BrowserContext>;
    newPage(options?: BrowserContextOptions): Promise<Page>;
    close(): Promise<void>;
    isConnected(): boolean;
    version(): string;
    on(event: string, listener: (...args: unknown[]) => void): this;
  }

  export const chromium: {
    launch(options?: { channel?: string; headless?: boolean; args?: string[]; [key: string]: unknown }): Promise<Browser>;
  };

  export interface ExpectMatchers<T = unknown> {
    not: ExpectMatchers<T>;
    toEqual(expected: unknown): void;
    toStrictEqual(expected: unknown): void;
    toBe(expected: unknown): void;
    toBeTruthy(): void;
    toBeFalsy(): void;
    toBeNull(): void;
    toBeUndefined(): void;
    toBeDefined(): void;
    toContain(expected: unknown): void;
    toMatch(expected: string | RegExp): void;
    toHaveLength(expected: number): void;
    toBeVisible(options?: { timeout?: number }): Promise<void>;
    toBeHidden(options?: { timeout?: number }): Promise<void>;
    toBeEnabled(options?: { timeout?: number }): Promise<void>;
    toBeDisabled(options?: { timeout?: number }): Promise<void>;
    toHaveText(expected: string | RegExp | Array<string | RegExp>, options?: { timeout?: number }): Promise<void>;
    toContainText(expected: string | RegExp | Array<string | RegExp>, options?: { timeout?: number }): Promise<void>;
    toHaveURL(expected: string | RegExp, options?: { timeout?: number }): Promise<void>;
    toHaveScreenshot(nameOrOptions?: string | string[] | Record<string, unknown>, options?: Record<string, unknown>): Promise<void>;
  }

  export interface Expect {
    <T = unknown>(actual: T, message?: string): ExpectMatchers<T>;
    soft<T = unknown>(actual: T, message?: string): ExpectMatchers<T>;
  }

  export const expect: Expect;

  export interface TestType {
    (title: string, fn: (fixtures: { page: Page; context: BrowserContext; browser: Browser }) => Promise<void> | void): void;
    skip(title: string, fn?: (fixtures: { page: Page; context: BrowserContext; browser: Browser }) => Promise<void> | void): void;
    only(title: string, fn: (fixtures: { page: Page; context: BrowserContext; browser: Browser }) => Promise<void> | void): void;
    describe(title: string, fn: () => void): void;
    beforeEach(fn: (fixtures: { page: Page; context: BrowserContext; browser: Browser }) => Promise<void> | void): void;
    afterEach(fn: (fixtures: { page: Page; context: BrowserContext; browser: Browser }) => Promise<void> | void): void;
    setTimeout(timeout: number): void;
  }

  export const test: TestType;
}
