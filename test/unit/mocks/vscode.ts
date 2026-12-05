/**
 * vscode モジュールのモック
 * VS Code ランタイムなしでユニットテストを実行するために使用
 */

// 設定値ストア（テストごとにリセット可能）
let configStore: Record<string, any> = {};

export function _setConfig(values: Record<string, any>): void {
  configStore = { ...values };
}

export function _resetConfig(): void {
  configStore = {};
}

// ============================================================
// Uri
// ============================================================
export class Uri {
  scheme: string;
  authority: string;
  path: string;
  fsPath: string;
  query: string;
  fragment: string;

  constructor(scheme: string, authority: string, path: string) {
    this.scheme = scheme;
    this.authority = authority;
    this.path = path;
    this.fsPath = path;
    this.query = '';
    this.fragment = '';
  }

  static file(path: string): Uri {
    return new Uri('file', '', path);
  }

  static parse(value: string): Uri {
    return new Uri('https', '', value);
  }

  static joinPath(base: Uri, ...pathSegments: string[]): Uri {
    const joined = [base.path, ...pathSegments].join('/');
    return new Uri(base.scheme, base.authority, joined);
  }

  with(_change: { scheme?: string; authority?: string; path?: string; query?: string; fragment?: string }): Uri {
    return new Uri(
      _change.scheme ?? this.scheme,
      _change.authority ?? this.authority,
      _change.path ?? this.path,
    );
  }

  toJSON(): any {
    return { scheme: this.scheme, authority: this.authority, path: this.path };
  }

  toString(): string {
    return `${this.scheme}://${this.authority}${this.path}`;
  }
}

// ============================================================
// window
// ============================================================
// 通知のスパイ（呼び出し記録 + 「ユーザーがどのボタンを押したか」の注入）。
// ラベル文字列で分岐する通知が、翻訳後も正しく分岐することを検証するために必要。
export interface MockMessageCall {
  kind: 'info' | 'warning' | 'error';
  message: string;
  /** 通知に渡されたボタンのラベル（options オブジェクトは除外） */
  items: string[];
}
export let _messageCalls: MockMessageCall[] = [];
let _messageImpl: ((call: MockMessageCall) => string | undefined) | null = null;

/** 押されるボタンを決める関数を差し込む（未設定なら「閉じた」＝undefined） */
export function _setMessageImpl(fn: ((call: MockMessageCall) => string | undefined) | null): void {
  _messageImpl = fn;
}
export function _resetMessages(): void {
  _messageCalls = [];
  _messageImpl = null;
}

function record(kind: MockMessageCall['kind'], args: any[]): Promise<string | undefined> {
  // showWarningMessage(message, { modal: true }, label) のように options を挟む形があるため、
  // 文字列だけをボタンラベルとして拾う。
  const call: MockMessageCall = {
    kind,
    message: String(args[0]),
    items: args.slice(1).filter((a) => typeof a === 'string'),
  };
  _messageCalls.push(call);
  return Promise.resolve(_messageImpl ? _messageImpl(call) : undefined);
}

export const window = {
  showInformationMessage: (...args: any[]): Promise<string | undefined> => record('info', args),

  showWarningMessage: (...args: any[]): Promise<string | undefined> => record('warning', args),

  showErrorMessage: (...args: any[]): Promise<string | undefined> => record('error', args),

  createOutputChannel: (_name: string) => ({
    appendLine: (_msg: string) => { /* noop */ },
    dispose: () => { /* noop */ },
  }),
};

// ============================================================
// workspace
// ============================================================
export enum ConfigurationTarget {
  Global = 1,
  Workspace = 2,
  WorkspaceFolder = 3,
}

export const workspace = {
  getConfiguration: (_section?: string) => ({
    get: <T>(key: string, defaultValue?: T): T => {
      const fullKey = key;
      if (fullKey in configStore) {
        return configStore[fullKey] as T;
      }
      return defaultValue as T;
    },
    // update は configStore に反映する（テストで slackIntegration=false 化を観測できる）
    update: async (key: string, value: any, _target?: ConfigurationTarget): Promise<void> => {
      configStore[key] = value;
    },
  }),
};

// ============================================================
// commands
// ============================================================

// executeCommand のスパイ（呼び出し記録 + カスタム実装の差し込み）
export let _executeCommandCalls: { command: string; args: any[] }[] = [];
let _executeCommandImpl: ((command: string, ...args: any[]) => Promise<any>) | null = null;

export function _setExecuteCommandImpl(
  fn: ((command: string, ...args: any[]) => Promise<any>) | null,
): void {
  _executeCommandImpl = fn;
}

export function _resetCommands(): void {
  _executeCommandCalls = [];
  _executeCommandImpl = null;
}

export const commands = {
  executeCommand: async (command: string, ...args: any[]): Promise<any> => {
    _executeCommandCalls.push({ command, args });
    if (_executeCommandImpl) {
      return _executeCommandImpl(command, ...args);
    }
    return undefined;
  },
};

// ============================================================
// l10n
// ============================================================

// 翻訳バンドルを差し込めるモック（未設定なら message をそのまま返す＝英語既定の挙動）
let _l10nBundle: Record<string, string> = {};
export function _setL10nBundle(b: Record<string, string>): void { _l10nBundle = { ...b }; }
export function _resetL10n(): void { _l10nBundle = {}; }

export const l10n = {
  t: (message: string, ...args: any[]): string => {
    const template = _l10nBundle[message] ?? message;
    return template.replace(/\{(\d+)\}/g, (_m, i) => String(args[Number(i)] ?? ''));
  },
};

// ============================================================
// env
// ============================================================
// 表示言語（WebView の Intl 整形で参照される）
let _language = 'en';
export function _setLanguage(lang: string): void { _language = lang; }

export const env = {
  openExternal: (_uri: Uri) => Promise.resolve(true),
  get language(): string { return _language; },
};
