/**
 * 通知ボタンの分岐が「翻訳後も壊れない」ことの検証
 *
 * 通知の選択結果は VS Code からラベル文字列として返るため、
 *   showInformationMessage(msg, label) の label と
 *   selection === label の比較対象
 * が同じ値でないと分岐が死ぬ。翻訳を入れるとここが最も壊れやすい
 * （実機では 1 セット 15 分待たないと踏めない経路なので、ここで機械的に押さえる）。
 *
 * 英語（バンドル未適用）と日本語（バンドル適用）の両方で、
 * 「表示されたラベルをそのまま押したら、意図したコールバックが呼ばれる」ことを確認する。
 *
 * docs/runtime-l10n-plan.md §4-2 / §6-3
 */
import './setup';

import * as assert from 'assert';
import {
  _setConfig,
  _resetConfig,
  _setL10nBundle,
  _resetL10n,
  _setMessageImpl,
  _resetMessages,
  _messageCalls,
  Uri,
} from './mocks/vscode';
import { NotificationManager, NotificationCallbacks } from '../../src/notifications';
import { Storage } from '../../src/storage';
import { createDefaultAlertState, SessionRecord } from '../../src/config';

// 日本語バンドル（l10n/bundle.l10n.ja.json の該当分）。
// 実ファイルを読むのではなく必要なキーだけ写すことで、
// 「訳文が変わったらテストも直す」ことを明示的にする。
const JA_BUNDLE: Record<string, string> = {
  'Take a {0}-minute break': '{0}分休憩する',
  'Skip the break': '休憩をスキップ',
  'Get a detailed assessment': '詳しい診断を受ける',
  '🎉 Nice work! You focused for {0} minutes': '🎉 お疲れ様でした！{0}分の集中、完了しました',
  '🌟 {0} sets complete! Great work!\nEstimated brain fatigue score: {1} {2}':
    '🌟 {0}セット完了！素晴らしい！\n推定脳疲労スコア: {1}点 {2}',
  Start: '開始する',
  'Break a little longer': 'もう少し休憩',
  "⚡ Feeling refreshed?\nLet's start the next session": '⚡ リフレッシュできましたか？\n次のセッションを始めましょう',
  Good: '良好',
};

interface Fired {
  startBreak: boolean[];
  skipBreak: number;
  startWork: number;
  extendBreak: number;
}

function createRecordingCallbacks(fired: Fired): NotificationCallbacks {
  return {
    onStartBreak: (isLong: boolean) => { fired.startBreak.push(isLong); },
    onSkipBreak: () => { fired.skipBreak++; },
    onStartWork: () => { fired.startWork++; },
    onExtendBreak: () => { fired.extendBreak++; },
  };
}

function createManager(fired: Fired): NotificationManager {
  _setConfig({
    notificationEnabled: true,
    // サウンドは本テストの対象外。子プロセスを起動させない
    soundEnabled: false,
    soundFile: 'silent',
    workDuration: 25,
    shortBreak: 5,
    longBreak: 15,
    longBreakInterval: 4,
  });
  const storage = {
    getAlertState: () => createDefaultAlertState(),
    saveAlertState: async () => {},
  } as unknown as Storage;
  return new NotificationManager(storage, createRecordingCallbacks(fired), Uri.file('/mock') as any);
}

function makeWorkSession(duration: number): SessionRecord {
  return {
    id: 'test-session',
    type: 'work',
    startTime: new Date().toISOString(),
    endTime: new Date().toISOString(),
    duration,
    completed: true,
  } as SessionRecord;
}

/** 通知に提示されたラベルのうち、index 番目を「押す」 */
function clickNth(index: number): void {
  _setMessageImpl((call) => call.items[index]);
}

suite('通知ボタンの分岐（翻訳後も壊れない）', () => {
  let fired: Fired;

  setup(() => {
    _resetConfig();
    _resetMessages();
    _resetL10n();
    fired = { startBreak: [], skipBreak: 0, startWork: 0, extendBreak: 0 };
  });

  teardown(() => {
    _resetConfig();
    _resetMessages();
    _resetL10n();
  });

  // 英語（バンドル未適用＝ソース文字列）と日本語（バンドル適用）で同じ検証を回す
  const LANGS: Array<{ name: string; apply: () => void }> = [
    { name: '英語（既定）', apply: () => _resetL10n() },
    { name: '日本語', apply: () => _setL10nBundle(JA_BUNDLE) },
  ];

  for (const lang of LANGS) {
    suite(lang.name, () => {
      setup(() => lang.apply());

      test('作業完了通知: 休憩ボタンを押すと onStartBreak(false) が呼ばれる', async () => {
        const manager = createManager(fired);
        clickNth(0); // 1 番目のボタン = 休憩する
        await manager.notifyWorkComplete(makeWorkSession(25), 1, 4, 5);

        assert.deepStrictEqual(fired.startBreak, [false], '短い休憩が開始されるべき');
        assert.strictEqual(fired.skipBreak, 0);
      });

      test('作業完了通知: スキップボタンを押すと onSkipBreak が呼ばれる', async () => {
        const manager = createManager(fired);
        clickNth(1); // 2 番目のボタン = 休憩をスキップ
        await manager.notifyWorkComplete(makeWorkSession(25), 1, 4, 5);

        assert.strictEqual(fired.skipBreak, 1);
        assert.deepStrictEqual(fired.startBreak, [], '休憩は開始されないべき');
      });

      test('作業完了通知（長い休憩）: 休憩ボタンを押すと onStartBreak(true) が呼ばれる', async () => {
        const manager = createManager(fired);
        clickNth(0);
        // currentSetIndex > longBreakInterval で長い休憩の分岐に入る
        await manager.notifyWorkComplete(makeWorkSession(25), 5, 4, 5);

        assert.deepStrictEqual(fired.startBreak, [true], '長い休憩が開始されるべき');
      });

      test('休憩完了通知: 開始ボタンを押すと onStartWork が呼ばれる', async () => {
        const manager = createManager(fired);
        clickNth(0);
        await manager.notifyBreakComplete();

        assert.strictEqual(fired.startWork, 1);
        assert.strictEqual(fired.extendBreak, 0);
      });

      test('休憩完了通知: もう少し休憩を押すと onExtendBreak が呼ばれる', async () => {
        const manager = createManager(fired);
        clickNth(1);
        await manager.notifyBreakComplete();

        assert.strictEqual(fired.extendBreak, 1);
        assert.strictEqual(fired.startWork, 0);
      });

      test('通知を閉じた（undefined）場合はどのコールバックも呼ばれない', async () => {
        const manager = createManager(fired);
        _setMessageImpl(() => undefined);
        await manager.notifyWorkComplete(makeWorkSession(25), 1, 4, 5);
        await manager.notifyBreakComplete();

        assert.deepStrictEqual(fired, { startBreak: [], skipBreak: 0, startWork: 0, extendBreak: 0 });
      });
    });
  }

  // 表示言語に追従していること自体の確認（分岐だけ通って文言が英語のまま、を防ぐ）
  test('日本語バンドル適用時は通知本文とボタンが日本語になる', async () => {
    _setL10nBundle(JA_BUNDLE);
    const manager = createManager(fired);
    await manager.notifyWorkComplete(makeWorkSession(25), 1, 4, 5);

    const call = _messageCalls[0];
    assert.ok(call, '通知が 1 件出ているべき');
    assert.strictEqual(call.message, '🎉 お疲れ様でした！25分の集中、完了しました');
    assert.deepStrictEqual(call.items, ['5分休憩する', '休憩をスキップ']);
  });

  test('バンドル未適用時は通知本文とボタンが英語になる', async () => {
    const manager = createManager(fired);
    await manager.notifyWorkComplete(makeWorkSession(25), 1, 4, 5);

    const call = _messageCalls[0];
    assert.ok(call, '通知が 1 件出ているべき');
    assert.strictEqual(call.message, '🎉 Nice work! You focused for 25 minutes');
    assert.deepStrictEqual(call.items, ['Take a 5-minute break', 'Skip the break']);
  });

  test('休憩時間の設定値がボタンラベルに反映される（プレースホルダの差し込み）', async () => {
    _setL10nBundle(JA_BUNDLE);
    const manager = createManager(fired);
    _setConfig({
      notificationEnabled: true, soundEnabled: false, soundFile: 'silent',
      shortBreak: 7, longBreak: 20, longBreakInterval: 4,
    });

    await manager.notifyWorkComplete(makeWorkSession(25), 1, 4, 5);
    assert.strictEqual(_messageCalls[0].items[0], '7分休憩する');

    _resetMessages();
    await manager.notifyWorkComplete(makeWorkSession(25), 5, 4, 5);
    assert.strictEqual(_messageCalls[0].items[0], '20分休憩する');
  });
});
