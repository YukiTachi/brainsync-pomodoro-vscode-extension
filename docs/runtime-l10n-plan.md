# 実装計画書: 実行時文字列の l10n 化（vscode.l10n.t）

- **対象機能**: `src/**` の実行時文字列（通知・クイックピック・ステータスバー・統計 WebView）を `vscode.l10n.t` + `l10n/bundle.l10n.*.json` に外出しし、**表示言語に追従**させる
- **作成日**: 2026-10-10
- **ステータス**: 計画（未着手）
- **Notion**: 優先度 中 / 💅 仕上げ / 工数 大
- **前提**: [[marketplace-l10n-plan]]（`package.nls.*`、0.1.6 で完了）の後続。§10 で切り分けた範囲
- **位置づけ**: 完了すると **UI が完全バイリンガル** になるため、**1.0.0 の節目**とする

---

## 1. 概要

0.1.6 でマニフェスト由来の文字列（コマンド名・設定名・設定説明）は表示言語に追従するようになったが、**`src` 内の実行時文字列は日本語のまま**。英語 UI では「コマンド名は英語／通知とメニューは日本語」という**混在状態**（CHANGELOG に明記済み）。

本計画でこれを解消し、通知・クイックピック・ステータスバー・統計画面まで英語/日本語を出し分ける。

### 対象文字列の棚卸し（実コードから抽出）

| ファイル | 件数 | 主な内容 |
|---|---:|---|
| `extension.ts` | 36 | クイックピック（ラベル/説明）、エクスポート選択、各種通知、Slack 設定フロー |
| `notifications.ts` | 23 | 作業完了・休憩完了・疲労アラート・先読み警告・各ボタン |
| `statsViewProvider.ts` | 21 | 統計画面の見出し・曜日・アドバイス・先読み行 |
| `statusBar.ts` | 8 | ツールチップ・aria-label |
| `config.ts` | 4 | `FATIGUE_LEVELS` のラベル（良好/やや注意/警戒/危険） |
| `slack/slackManager.ts` | 3 | 恒久エラー通知・ボタン・`集中中` フォールバック |
| `utils.ts` | 3 | `formatMinutes` の「X時間Y分」 |
| **合計** | **98** | |

> 抽出方法: ブロック/行コメントを除去し、クォート内に日本語を含む文字列リテラルのみを収集（§8 で同じ検査をテスト化する）。

---

## 2. 背景と技術的制約（★最重要）

| # | 事実 | 設計への影響 |
|---|------|------|
| L1 | **`vscode.l10n` API は VS Code 1.73+**。本拡張の `engines.vscode` は `^1.80.0` なので**そのまま使える**（engines 変更不要） | 追加の互換対応は不要 |
| L2 | `package.json` に **`"l10n": "./l10n"`** を追加し、`l10n/bundle.l10n.json`（英語・既定）と `bundle.l10n.ja.json` を置く。`vscode.l10n.t('...')` が表示言語に応じて解決する | `package.nls.*` と**別系統**。2種類のバンドルが並存する |
| L3 | **ソース中の文字列そのものがキーになる**（`vscode.l10n.t('Start Timer')` の `'Start Timer'` がキー）。`@vscode/l10n-dev export` で `bundle.l10n.json` を自動生成できる | **ソースは英語で書き、`ja` バンドルで日本語に訳す**のが自然。日本語をキーにすると英語側の訳が「キー＝日本語」になり破綻する → §4-1 の方針 |
| L4 | **★WebView では `vscode.l10n.t()` が使えない**（拡張ホストの API で、WebView の JS コンテキストに存在しない） | 統計画面（21件）は**別の方法が必要**。本計画では「**拡張ホスト側で翻訳してから HTML に埋め込む**」方式を採る（§4-3）。`@vscode/l10n` を WebView に注入する方式は依存追加が必要なため採らない |
| L5 | **`extension.ts:313–323` のクイックピック分岐が日本語ラベルの部分一致**（`label.includes('タイマー開始')` 等 6 箇所） | **ラベルを翻訳した瞬間に分岐が全滅する**。翻訳の**前に**メタデータ判定へリファクタするのが必須（§4-2） |
| L6 | 設定 `brainsync.slackStatusText` の **`default` は `"集中中"`**。`default` は nls でも l10n でも localize できない | 本計画でも**据え置き**（§7）。英語 UI のユーザーが Slack に日本語ステータスを出す問題は残る。README で案内済み |
| L7 | `FATIGUE_LEVELS`（`config.ts`）は **`as const` の定数オブジェクト**で、`label` がモジュール読み込み時に確定する | `vscode.l10n.t` をトップレベルで呼ぶと**言語切替前に固定**される恐れ。**関数化**して呼び出し時に解決する（§4-4） |

### 制約から導く設計方針

- **L3**: **ソースの文字列を英語に書き換え**、`l10n/bundle.l10n.ja.json` に日本語訳を置く。既定（英語）はバンドル不要でソースの値がそのまま出る
- **L4**: WebView は**拡張ホスト側で翻訳済みの文字列を HTML に埋め込む**。判定・翻訳を WebView に持ち込まない（既存の `describeForecast` の扱いと同じ思想）
- **L5**: **ステップ1でリファクタ**（翻訳より先）。`QuickPickItem` を拡張して `command` を持たせ、`selection.command` で分岐する
- **L7**: `FATIGUE_LEVELS.label` を**遅延評価**（`getFatigueLevel()` 内で `l10n.t` を呼ぶ）に変更

---

## 3. 機能仕様

### 3-1. 言語の出し分け

| 表示言語 | 挙動 |
|---|---|
| **English**（既定） | ソースに書かれた英語がそのまま出る（バンドル不要） |
| **日本語** | `l10n/bundle.l10n.ja.json` の訳が出る |
| その他 | 英語にフォールバック（`package.nls` と同じ挙動） |

### 3-2. 翻訳しないもの（重要）

- **ブランド名** `BrainSync`
- **アイコン記法** `$(play)` / `$(graph)` 等（**ラベルから分離**する。§4-2）
- **絵文字** 🧠 ☕ 🎉 ⚠️ 🟢 等（文言の一部として残すが訳文にも同じものを使う）
- `brainsync.slackStatusText` の `default`（L6）
- ログ出力（`outputChannel.appendLine`）— ユーザー向け UI ではなく診断用。英語に統一する（翻訳不要）

### 3-3. 曜日・日付の扱い（統計画面）

`['月','火','水','木','金','土','日']` と `${month}月${date}日` は、
翻訳するのではなく **`Intl.DateTimeFormat(vscode.env.language, …)`** で生成する方が正確かつ保守が楽。
→ §4-3 で採用（バンドルのキー数を 7+1 件減らせる）。

---

## 4. 設計

### 4-1. バンドル構成とキー方針

```
l10n/
  bundle.l10n.json      # 英語（既定）。@vscode/l10n-dev export で自動生成
  bundle.l10n.ja.json   # 日本語（手動で訳を記入）
```
`package.json` に `"l10n": "./l10n"` を追加。

**キーはソースの英語文字列そのもの**（L3）。プレースホルダは `{0}` 形式：

```ts
// before
vscode.window.showInformationMessage(`🎉 お疲れ様でした！${workDuration}分の集中、完了しました`);
// after
vscode.window.showInformationMessage(vscode.l10n.t('🎉 Great work! You finished {0} minutes of focus', workDuration));
```
```jsonc
// bundle.l10n.ja.json
{ "🎉 Great work! You finished {0} minutes of focus": "🎉 お疲れ様でした！{0}分の集中、完了しました" }
```

> 同じ英語文で意味が異なる箇所が出たら、`l10n.t({ message, comment })` でコメントを付けて区別する（例: 単独の「Reset」がコマンドとボタンで衝突する場合）。

### 4-2. ★前提リファクタ: クイックピックをメタデータ判定へ（L5）

**翻訳より先に実施**。`extension.ts:281–325`。

```ts
interface BrainSyncQuickPickItem extends vscode.QuickPickItem {
  command: string;              // 実行するコマンドID（判定はこれで行う）
}

const items: BrainSyncQuickPickItem[] = [];
if (state === 'idle') {
  items.push({ label: `$(play) ${vscode.l10n.t('Start Timer')}`,
               description: vscode.l10n.t('Start a work session'),
               command: 'brainsync.startTimer' });
}
// …
const selection = await vscode.window.showQuickPick(items, { placeHolder: 'BrainSync Focus Timer' });
if (selection) { vscode.commands.executeCommand(selection.command); }   // ← 文字列一致を廃止
```

- **アイコン記法 `$(play)` はラベルの外**に出し、翻訳対象を純粋な文言だけにする
- 6 箇所の `label.includes(...)` 分岐は**まるごと削除**され、1 行の `executeCommand(selection.command)` になる（簡素化でもある）
- 「タイマー開始」と「再開」が同じ `startTimer` を呼ぶ既存挙動は `command` を同じにすることで維持

### 4-3. WebView の翻訳（L4）

**拡張ホスト側で翻訳済み文字列を作り、HTML に埋め込む**。WebView に翻訳ロジック・バンドルを持ち込まない。

```ts
private getHtml(webview: vscode.Webview, stats: Statistics): string {
  const t = {
    title:      vscode.l10n.t('BrainSync Statistics'),
    today:      vscode.l10n.t("Today's record"),
    fatigue:    vscode.l10n.t('Estimated brain fatigue score'),
    // …必要な文言をすべてここで解決
  };
  // 以降のテンプレートは ${t.title} のように参照するだけ
}
```

- **曜日・日付**は `Intl` で生成（§3-3）:
  ```ts
  const dayNames = [...Array(7)].map((_, i) =>
    new Intl.DateTimeFormat(vscode.env.language, { weekday: 'short' })
      .format(new Date(Date.UTC(2024, 0, 1 + i))));   // 月曜始まり
  ```
- アドバイス文（`generateAdvices`）も同様に `l10n.t` を通す

### 4-4. 疲労レベル名の遅延評価（L7）

`FATIGUE_LEVELS`（`config.ts`）の `label` は定数のままだと**言語確定前に固定**される。

```ts
// config.ts: 閾値・絵文字は定数のまま、label はキーだけ持つ
export const FATIGUE_LEVELS = {
  good:    { min: 0,  max: 10, key: 'Good',     emoji: '🟢' },
  caution: { min: 11, max: 20, key: 'Caution',  emoji: '🟡' },
  warning: { min: 21, max: 30, key: 'Warning',  emoji: '🟠' },
  danger:  { min: 31, max: 45, key: 'Danger',   emoji: '🔴' },
} as const;

// utils.ts: getFatigueLevel が呼び出し時に翻訳して返す
export function getFatigueLevel(score: number) {
  const lv = /* 既存の閾値判定 */;
  return { ...lv, label: vscode.l10n.t(lv.key) };
}
```
- `getFatigueLevel` は既に `utils.ts` にあり、`notifications.ts` / `statsViewProvider.ts` / 先読みが**すべてこれ経由**で label を得ているため、**ここ1箇所の変更で全体に効く**
- `statistics.ts` も `getFatigueLevel` を import 済み（先読みの `levelLabel`）

### 4-5. `formatMinutes`（`utils.ts`）

`${hours}時間${mins}分` は英語では `1h 30m` のように語順・単位が変わる。
`l10n.t('{0}h {1}m', hours, mins)` 等でパターンごとにキー化する（3 パターン）。

---

## 5. 既存コードへの統合ポイント

| ファイル | 変更 |
|---|---|
| `package.json` | `"l10n": "./l10n"` を追加 |
| `l10n/bundle.l10n.json`（新規） | `@vscode/l10n-dev export` で生成（英語・既定） |
| `l10n/bundle.l10n.ja.json`（新規） | 日本語訳（現在の文言をそのまま移植） |
| `src/extension.ts` | **①クイックピックのメタデータ判定リファクタ（先行）** ②36 件を `l10n.t` 化 |
| `src/notifications.ts` | 23 件を `l10n.t` 化 |
| `src/webview/statsViewProvider.ts` | 21 件を拡張ホスト側で解決して埋め込み（§4-3）。曜日・日付は `Intl` |
| `src/statusBar.ts` | 8 件（ツールチップ・aria-label） |
| `src/config.ts` | `FATIGUE_LEVELS` を `key` 方式に（§4-4） |
| `src/utils.ts` | `getFatigueLevel` で翻訳、`formatMinutes` を l10n 化 |
| `src/slack/slackManager.ts` | 通知・ボタン 2 件（`集中中` フォールバックは L6 により据え置き） |
| `package.json`（devDeps） | `@vscode/l10n-dev` を追加（export 用。ランタイム依存は増やさない） |
| `test/unit/l10n.test.ts`（新規） | バンドル整合＋「ソースに日本語リテラルが残っていない」検査（§8） |
| `docs/TESTING.md` / `CHANGELOG.md` | 手動手順・Added/Changed |

**`.vscodeignore`**: `l10n/` が**除外されていないこと**を確認する（除外すると日本語が出なくなる）。現状のルールでは除外されない見込みだが §9 で検証する。

---

## 6. 検証方法

1. **ユニット**（§8）でバンドル整合とソースの日本語残留を機械的に検出
2. **パッケージ検証**: `vsce package` 後、vsix に `extension/l10n/bundle.l10n.json` と `bundle.l10n.ja.json` が**同梱**されていること
   ```bash
   unzip -l brainsync-focus-timer-*.vsix | grep l10n
   ```
3. **実機（手動）**: 表示言語 English / 日本語を切り替えて
   - ステータスバーのツールチップ、🧠 メニュー（クイックピック）
   - 作業完了通知・休憩完了通知・疲労アラート・**先読み警告**
   - 統計画面（見出し・曜日・スコアのレベル名・アドバイス・先読み行）
   が**それぞれの言語で表示**されること
4. **回帰（最重要）**: 🧠 メニューの各項目が**英語表示でも正しく動作**すること（L5 のリファクタが効いているか。日本語ラベル一致のままなら英語で全項目が無反応になる）

---

## 7. エッジケース / リスクと対策

| 項目 | 内容 | 対策 |
|---|---|---|
| **クイックピック分岐の全滅**（L5） | ラベル翻訳で `label.includes` が一致しなくなる | **翻訳より先に**メタデータ判定へリファクタ（§4-2）。§6-4 を必須の回帰確認に |
| **WebView で `l10n.t` が使えない**（L4） | 統計画面の 21 件が翻訳されない／実行時エラー | 拡張ホスト側で解決して埋め込む（§4-3）。WebView 内で `vscode.l10n` を参照しない |
| **`FATIGUE_LEVELS` の早期確定**（L7） | モジュール読み込み時に label が固定される | `key` 方式＋`getFatigueLevel` で遅延評価（§4-4） |
| **同一英語文の衝突** | 「Reset」等が複数箇所で別の意味になる | `l10n.t({ message, comment })` で区別。export 時に別キーになる |
| **プレースホルダの語順** | 日本語と英語で語順が異なる | `{0}` の位置を訳文側で自由に置ける（`l10n` は位置引数をサポート） |
| `l10n/` が vsix から除外される | 日本語が一切出なくなる | §6-2 で同梱を必須確認（`package.nls` と同じ扱い） |
| **`slackStatusText` の default**（L6） | 英語 UI でも Slack に「集中中」が出る | 据え置き（既存ユーザーの表示を変えないため）。README で変更方法を案内済み。**1.0.0 で英語既定化するかは別途判断** |
| ログの英語化 | `outputChannel` の日本語を英語に変える | 診断用途なので翻訳せず英語に統一。§8 の「日本語残留」検査の対象外にする（許可リスト） |
| 翻訳漏れ | 一部だけ英語のまま混在 | §8 のソース走査テストで検出（日本語リテラルが残っていればテストが落ちる） |

---

## 8. テスト計画

### ユニット（`test/unit/l10n.test.ts`、純 Node・既存基盤に乗る）

- **バンドル整合**: `bundle.l10n.json` と `bundle.l10n.ja.json` の**キー集合が一致**。空値なし
- **日本語残留の検出（★本命）**: `src/**/*.ts` を走査し、**コメントを除いた文字列リテラルに日本語が含まれない**こと
  - 許可リスト: `bundle.l10n.ja.json` 自体、ログ出力（`outputChannel.appendLine` の引数）、`slackStatusText` の default
  - 0.1.6 の nls 整合テストと同じ発想で、**翻訳漏れを機械的に防ぐ**
- **英語側に日本語が無い**: `bundle.l10n.json`（英語既定）の全値に日本語・全角文字が含まれないこと
- **`package.json` の `l10n` フィールド**が `./l10n` を指していること

### 手動（`docs/TESTING.md` 追記）
§6-3 / §6-4 の手順

---

## 9. 実装ステップ

1. **★クイックピックのメタデータ判定リファクタ**（`extension.ts`）＋ 既存動作の確認（翻訳前なので日本語のまま動くこと）
2. `package.json` に `"l10n": "./l10n"`、devDeps に `@vscode/l10n-dev`
3. `config.ts` / `utils.ts`: `FATIGUE_LEVELS` を `key` 方式へ、`getFatigueLevel` で遅延翻訳（**ここ1箇所で広範囲に効く**ので早めに）
4. ソースの文字列を**英語に書き換えつつ `l10n.t` でラップ**（`notifications.ts` → `extension.ts` → `statusBar.ts` → `slackManager.ts` → `utils.ts`）
5. `statsViewProvider.ts`: 拡張ホスト側で解決して埋め込み（§4-3）、曜日・日付は `Intl`
6. `npx @vscode/l10n-dev export -o ./l10n ./src` で `bundle.l10n.json` を生成
7. `bundle.l10n.ja.json` を作成し、**現在の日本語文言をそのまま移植**（訳し直さない＝既存ユーザーの体験を変えない）
8. `test/unit/l10n.test.ts` を追加 → 日本語残留ゼロを確認
9. `vsce package` → vsix に `l10n/` が同梱されることを確認
10. 実機で表示言語を切り替えて §6-3 / §6-4 を確認
11. `docs/TESTING.md` / `CHANGELOG.md` 更新 → PR
12. マージ後 **1.0.0** へバンプ（完全バイリンガル達成の節目）

### 9-1. 実装記録（計画からの差分）

ステップ 1〜9 は完了。計画時に想定していなかった点だけ記録する。

| # | 事象 | 対応 |
|---|---|---|
| A | `vscode.l10n.t(level.key)` のように**変数**を渡すと `@vscode/l10n-dev` の静的抽出がキーを拾わず、`Good`/`Caution`/`Warning`/`Danger` がバンドルから漏れた | `utils.ts` に `translateFatigueLabel()` を追加し、`switch` でリテラルを並べて静的抽出できる形にした（網羅漏れは戻り値型で検出） |
| B | 既存ユニットテスト 16 件が日本語の戻り値を前提にしていた（`formatMinutes` / `getFatigueLevel` / `describeForecast.levelLabel`） | 既定の期待値を英語に更新。あわせてモックに `_setL10nBundle()` を追加し、**日本語バンドル適用時に日本語で出る**ことも検証するケースを追加（英語化だけして日本語が壊れる事故を防ぐ） |
| C | `FATIGUE_LEVELS` の形が `label` → `key` に変わり、テストの `strictEqual(getFatigueLevel(n), FATIGUE_LEVELS.x)` が参照等価で落ちた | `expectedLevel()` ヘルパーで `key` → `label` に写して `deepStrictEqual` で比較 |
| D | 英語の曜日短縮名（Mon/Tue…）が統計画面の `.trend-day`（`width: 2rem`）に収まらない | `2.75rem` + `white-space: nowrap` に変更 |
| E | `@vscode/l10n-dev` の bin 名は `l10n-dev` ではなく `vscode-l10n-dev` | `npm run l10n:export` のコマンドを修正 |
| F | `slackStatusText` の既定値 `'集中中'`（§L6）は Slack へ投稿される**設定値**で UI 文言ではない | 翻訳せず `package.json` の default と一致させたまま残し、`l10n.test.ts` の `ALLOWED_JA_LINES` に明示的に許可登録（意図しない日本語残留と区別するため） |

### 9-2. 実機確認の結果（ステップ10）

Cursor + `ms-ceintl.vscode-language-pack-ja` で、日本語・英語それぞれ確認済み。

- 日本語: ステータスバー／クイックピック／統計画面／エクスポート範囲／リセット確認ダイアログの文言が**従来と変わっていない**
- 英語: 上記すべてが英語化。統計画面の週間トレンドで `Mon`〜`Sun` が折り返さず整列（`.trend-day` 幅拡張の効果）、`(today)` も英語
- コマンドパレットは 12 コマンドすべて英語（`package.nls`＝0.1.6 分も健在）

**通知（作業完了・休憩完了）だけは実機で 1 セット 15 分待たないと踏めない経路**のため、
実機確認ではなく `test/unit/notificationActions.test.ts` で機械的に担保した。
「表示されたラベルをそのまま押したら意図したコールバックが呼ばれる」ことを英語・日本語の
両方で検証しており、ラベル比較を英語リテラル直書きに戻すと日本語側だけが落ちることも確認済み。

残り: ステップ 11（PR）、12（1.0.0 バンプ）。

---

## 10. スコープ外

- **英語以外の言語**（中国語等）— `bundle.l10n.<locale>.json` を足すだけで拡張可能な構造にはなる
- `CHANGELOG.md` の英語化
- `slackStatusText` の default 英語化（L6。1.0.0 で別途判断）
- ログ出力の多言語化（英語統一）

---

## 11. 見積もり

| 区分 | 工数感 |
|---|---|
| クイックピックのリファクタ（§4-2） | 小（ただし**最優先・必須**） |
| 98 件の文字列を英語化＋`l10n.t` ラップ | **大**（ここが本体。英文の質が UX を左右） |
| WebView の埋め込み方式（§4-3） | 中 |
| バンドル生成・日本語訳の移植 | 小（既存文言をそのまま使える） |
| テスト（日本語残留検査） | 小 |
| 実機確認（2言語 × 主要画面） | 中 |

**総じて「大」**。コード変更は広範だがロジック変更はほぼ無く、**英語表現の質**と **L5 のリファクタ漏れ防止**が成否を分ける。
