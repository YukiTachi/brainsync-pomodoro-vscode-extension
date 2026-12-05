import * as vscode from 'vscode';
import { Timer, TimerEvents } from './timer';
import { StatusBar } from './statusBar';
import { FocusDndManager } from './focusDnd';
import { SlackManager, SLACK_TOKEN_KEY } from './slack/slackManager';
import { HttpsSlackClient, parseScopes } from './slack/slackClient';
import { NotificationManager, NotificationCallbacks } from './notifications';
import { StatsViewProvider } from './webview/statsViewProvider';
import { Storage } from './storage';
import {
  SessionRecord,
  TimerState,
  getTimerConfig,
  createDefaultStatistics,
} from './config';
import {
  updateTodayStats,
  updateWeeklyStats,
  exportToCSV,
} from './statistics';
import { openDiagnosisPage, getTodayDateStr } from './utils';

/**
 * ステータスバーのクイックピック項目。
 * 選択結果の判定はラベル文字列ではなく command で行うため、翻訳しても分岐が壊れない。
 */
interface BrainSyncQuickPickItem extends vscode.QuickPickItem {
  command: string;
}

let timer: Timer;
let statusBar: StatusBar;
let focusDnd: FocusDndManager;
let slack: SlackManager;
let notificationManager: NotificationManager;
let statsViewProvider: StatsViewProvider;
let storage: Storage;
let outputChannel: vscode.OutputChannel;

export function activate(context: vscode.ExtensionContext): void {
  outputChannel = vscode.window.createOutputChannel('BrainSync');
  outputChannel.appendLine(`[${new Date().toISOString()}] BrainSync Focus Timer activated`);

  // ストレージ初期化
  storage = new Storage(context, outputChannel);

  // ステータスバー初期化
  statusBar = new StatusBar();

  // フォーカス中の通知抑制（Do Not Disturb）マネージャ
  // NOTE: timer.restore() より前に生成しておく必要がある。
  //       restore が working へ復帰する際に onStateChange(working) 経由で DND を ON にするため。
  focusDnd = new FocusDndManager(outputChannel);

  // Slack 連携マネージャ（focusDnd と同様に timer.restore() より前に生成する）
  slack = new SlackManager(context.secrets, new HttpsSlackClient(), outputChannel);

  // 統計Webview
  statsViewProvider = new StatsViewProvider(context.extensionUri);

  // タイマーイベント定義
  const timerEvents: TimerEvents = {
    onTick: (remainingTime: number, state: TimerState) => {
      statusBar.update(remainingTime, state);
    },

    onWorkComplete: (session: SessionRecord) => {
      void handleWorkComplete(session);
    },

    onBreakComplete: (session: SessionRecord) => {
      handleBreakComplete(session);
    },

    onStateChange: (state: TimerState) => {
      if (state === 'idle') {
        statusBar.update(0, state);
      }
      // 作業中だけ DND を ON、それ以外は OFF に同期（fire-and-forget で可）
      void focusDnd.syncForState(state);
      // Slack 連携も同様に状態へ同期
      void slack.syncForState(state, timer.getRemainingTime());
    },
  };

  // 通知コールバック定義
  const notificationCallbacks: NotificationCallbacks = {
    onStartBreak: (isLongBreak: boolean) => {
      timer.startBreak(isLongBreak);
    },
    onSkipBreak: () => {
      timer.startWork();
    },
    onStartWork: () => {
      timer.startWork();
    },
    onExtendBreak: () => {
      // 短い休憩を再度開始
      timer.startBreak(false);
    },
  };

  // 通知マネージャ初期化
  notificationManager = new NotificationManager(
    storage,
    notificationCallbacks,
    context.extensionUri,
  );

  // タイマー初期化
  timer = new Timer(storage, timerEvents, outputChannel);

  // 保存された状態から復元
  timer.restore();

  // ============================================================
  // コマンド登録
  // ============================================================

  // タイマー開始
  context.subscriptions.push(
    vscode.commands.registerCommand('brainsync.startTimer', () => {
      const state = timer.getState();
      if (state === 'idle') {
        timer.startWork();
      } else if (state === 'paused') {
        timer.togglePause();
      }
    })
  );

  // 一時停止/再開
  context.subscriptions.push(
    vscode.commands.registerCommand('brainsync.pauseTimer', () => {
      timer.togglePause();
    })
  );

  // リセット
  context.subscriptions.push(
    vscode.commands.registerCommand('brainsync.resetTimer', () => {
      const record = timer.reset();
      if (record && record.type === 'work' && !record.completed) {
        recordSession(record);
      }
    })
  );

  // 休憩スキップ
  context.subscriptions.push(
    vscode.commands.registerCommand('brainsync.skipBreak', () => {
      timer.skipBreak();
    })
  );

  // 統計表示
  context.subscriptions.push(
    vscode.commands.registerCommand('brainsync.viewStats', () => {
      const stats = storage.getStatistics();
      const updatedStats = updateWeeklyStats(stats);
      storage.saveStatistics(updatedStats);
      statsViewProvider.show(updatedStats);
    })
  );

  // 診断ページを開く
  context.subscriptions.push(
    vscode.commands.registerCommand('brainsync.openDiagnosis', () => {
      openDiagnosisPage('command_palette');
    })
  );

  // データエクスポート
  context.subscriptions.push(
    vscode.commands.registerCommand('brainsync.exportData', async () => {
      const stats = storage.getStatistics();
      const updatedStats = updateWeeklyStats(stats);

      const range = await vscode.window.showQuickPick(
        [
          { label: vscode.l10n.t('This week'), value: 'week' as const },
          { label: vscode.l10n.t('Last 30 days'), value: 'month' as const },
          { label: vscode.l10n.t('All time'), value: 'all' as const },
        ],
        { placeHolder: vscode.l10n.t('Select the export range') }
      );

      if (!range) {return;}

      const csv = exportToCSV(updatedStats, range.value);

      const uri = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(`brainsync-stats-${getTodayDateStr()}.csv`),
        filters: { 'CSV Files': ['csv'] },
      });

      if (uri) {
        await vscode.workspace.fs.writeFile(uri, Buffer.from(csv, 'utf-8'));
        vscode.window.showInformationMessage(vscode.l10n.t('Exported your statistics'));
      }
    })
  );

  // 統計リセット
  context.subscriptions.push(
    vscode.commands.registerCommand('brainsync.resetStats', async () => {
      // 選択結果はラベル文字列で判定するため、渡した値と同じ変数を比較に使う
      const resetLabel = vscode.l10n.t('Reset');
      const confirm = await vscode.window.showWarningMessage(
        vscode.l10n.t('Reset all statistics? This cannot be undone.'),
        { modal: true },
        resetLabel,
      );

      if (confirm === resetLabel) {
        await storage.resetStatistics();
        vscode.window.showInformationMessage(vscode.l10n.t('Statistics have been reset'));
      }
    })
  );

  // 通知抑制を解除（エスケープハッチ）
  // クラッシュ等で DND が ON のまま残った場合に、内部仮定に関わらず無条件で解除する。
  context.subscriptions.push(
    vscode.commands.registerCommand('brainsync.disableDnd', async () => {
      await focusDnd.forceDisable();
      vscode.window.showInformationMessage(vscode.l10n.t('Do Not Disturb has been turned off'));
    })
  );

  // Slack連携を設定（トークン入力 → 検証 → SecretStorage 保存）
  context.subscriptions.push(
    vscode.commands.registerCommand('brainsync.connectSlack', async () => {
      const token = await vscode.window.showInputBox({
        prompt: vscode.l10n.t('Paste your Slack User OAuth Token (xoxp-...)'),
        password: true,
        ignoreFocusOut: true,
        placeHolder: 'xoxp-...',
      });
      if (!token) { return; }

      // auth.test でトークン検証 + x-oauth-scopes でスコープ検証
      const slackClient = new HttpsSlackClient();
      const res = await slackClient.call('auth.test', token);
      if (!res.ok) {
        vscode.window.showErrorMessage(
          vscode.l10n.t('Failed to verify the Slack token ({0})', res.error ?? 'unknown'),
        );
        return;
      }

      const scopes = parseScopes(res.headers?.['x-oauth-scopes']);
      const required = ['dnd:write', 'users.profile:write'];
      const missing = required.filter((s) => !scopes.has(s));
      // ヘッダが取得できない環境ではスコープ検証をスキップ（実行時 missing_scope で二重防御）
      if (scopes.size > 0 && missing.length > 0) {
        vscode.window.showErrorMessage(
          vscode.l10n.t(
            'Missing required scopes: {0}. Check the User Token Scopes of your Slack App.',
            missing.join(', '),
          ),
        );
        return;
      }

      await context.secrets.store(SLACK_TOKEN_KEY, token);
      slack.resetAuthFailureFlag();
      const team = typeof res.team === 'string' ? res.team : 'Slack';
      vscode.window.showInformationMessage(vscode.l10n.t('Connected as {0}', team));
      // 既に作業中なら即座に反映
      void slack.syncForState(timer.getState(), timer.getRemainingTime());
    })
  );

  // Slack連携を解除（無条件で Snooze/ステータスを解除 → トークン削除）
  context.subscriptions.push(
    vscode.commands.registerCommand('brainsync.disconnectSlack', async () => {
      await slack.forceClear();
      await context.secrets.delete(SLACK_TOKEN_KEY);
      vscode.window.showInformationMessage(vscode.l10n.t('Slack integration has been disconnected'));
    })
  );

  // 設定を開く
  context.subscriptions.push(
    vscode.commands.registerCommand('brainsync.settings', () => {
      vscode.commands.executeCommand(
        'workbench.action.openSettings',
        '@ext:donut-service.brainsync-focus-timer'
      );
    })
  );

  // クイックピックメニュー（内部コマンド）
  context.subscriptions.push(
    vscode.commands.registerCommand('brainsync.showQuickPick', async () => {
      const state = timer.getState();
      const items: BrainSyncQuickPickItem[] = [];

      if (state === 'idle') {
        items.push({ label: vscode.l10n.t('$(play) Start timer'), description: vscode.l10n.t('Start a work session'), command: 'brainsync.startTimer' });
      } else if (state === 'working' || state === 'breaking') {
        items.push({ label: vscode.l10n.t('$(debug-pause) Pause'), description: vscode.l10n.t('Pause the timer'), command: 'brainsync.pauseTimer' });
      } else if (state === 'paused') {
        // 再開も startTimer（内部で togglePause される）
        items.push({ label: vscode.l10n.t('$(play) Resume'), description: vscode.l10n.t('Resume the timer'), command: 'brainsync.startTimer' });
      }

      if (state !== 'idle') {
        items.push({ label: vscode.l10n.t('$(refresh) Reset'), description: vscode.l10n.t('Reset the timer'), command: 'brainsync.resetTimer' });
      }

      if (state === 'breaking' || (state === 'paused' && timer.getTimerData().previousState === 'breaking')) {
        items.push({ label: vscode.l10n.t('$(debug-step-over) Skip the break'), description: vscode.l10n.t('Skip the break and start working'), command: 'brainsync.skipBreak' });
      }

      items.push(
        { label: vscode.l10n.t('$(graph) View statistics'), description: vscode.l10n.t('Open the statistics panel'), command: 'brainsync.viewStats' },
        { label: vscode.l10n.t('$(gear) Settings'), description: vscode.l10n.t('Open the settings panel'), command: 'brainsync.settings' },
      );

      const selection = await vscode.window.showQuickPick(items, {
        placeHolder: 'BrainSync Focus Timer',
      });

      if (!selection) {return;}

      // ラベル文字列ではなく command メタデータで分岐する。
      // ラベルを翻訳しても分岐が壊れない（docs/runtime-l10n-plan.md §4-2）。
      vscode.commands.executeCommand(selection.command);
    })
  );

  // ============================================================
  // 設定変更監視
  // ============================================================
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('brainsync')) {
        timer.reloadConfig();
        // 作業中に focusDoNotDisturb が ON/OFF された場合に即時追従する
        void focusDnd.syncForState(timer.getState());
        // Slack 関連キーが変わったときだけ再同期する（無関係な設定変更で API を無駄打ちしない）
        const slackKeys = ['slackIntegration', 'slackSetStatus', 'slackStatusText', 'slackStatusEmoji'];
        if (slackKeys.some((k) => e.affectsConfiguration(`brainsync.${k}`))) {
          void slack.syncForState(timer.getState(), timer.getRemainingTime());
        }
        outputChannel.appendLine(`[${new Date().toISOString()}] Configuration changed`);
      }
    })
  );

  // ============================================================
  // Disposables
  // ============================================================
  context.subscriptions.push({
    dispose: () => {
      timer.dispose();
      statusBar.dispose();
      focusDnd.dispose();
      slack.dispose();
      notificationManager.dispose();
      statsViewProvider.dispose();
      outputChannel.dispose();
    },
  });
}

// ============================================================
// セッション完了ハンドラ
// ============================================================

async function handleWorkComplete(session: SessionRecord): Promise<void> {
  // info 通知が DND で抑制されないよう、通知の前に必ず解除する（await で反映を待つ）。
  // onStateChange(idle) による解除は通知より後に発火し競合するため、ここで明示的に行う。
  await focusDnd.ensureOff();

  recordSession(session);

  const stats = storage.getStatistics();
  const config = getTimerConfig();
  const isLongBreakDue = timer.getCurrentSetIndex() > config.longBreakInterval;

  // 通知
  notificationManager.notifyWorkComplete(
    session,
    timer.getCurrentSetIndex(),
    config.longBreakInterval,
    stats.today.fatigueScore,
  );

  // 脳疲労アラートチェック（到達）
  notificationManager.checkAndNotifyFatigueAlert(stats.today.fatigueScore);

  // 脳疲労スコアの先読み警告（到達前）。stats は recordSession 後（week 更新済み）
  notificationManager.checkAndNotifyFatigueForecast(stats);

  // 自動休憩開始
  if (config.autoStartBreak) {
    // 通知のボタン選択を待たずに自動で休憩開始
    // ただし通知で既にbreakが開始されている可能性があるため、
    // idleの場合のみ開始
    setTimeout(() => {
      if (timer.getState() === 'idle') {
        timer.startBreak(isLongBreakDue);
      }
    }, 500);
  }
}

function handleBreakComplete(session: SessionRecord): void {
  recordSession(session);

  // 通知
  notificationManager.notifyBreakComplete();

  // 自動作業開始
  const config = getTimerConfig();
  if (config.autoStartWork) {
    setTimeout(() => {
      if (timer.getState() === 'idle') {
        timer.startWork();
      }
    }, 500);
  }
}

function recordSession(session: SessionRecord): void {
  try {
    let stats = storage.getStatistics();
    stats = updateTodayStats(stats, session);
    stats = updateWeeklyStats(stats);
    storage.saveStatistics(stats);

    // ステータスバーの脳疲労アラート表示
    const alertConfig = vscode.workspace.getConfiguration('brainsync');
    const alertEnabled = alertConfig.get<boolean>('fatigueAlertEnabled', true);
    const threshold = alertConfig.get<number>('fatigueAlertThreshold', 21);
    statusBar.setFatigueAlert(alertEnabled && stats.today.fatigueScore >= threshold);
  } catch (error) {
    outputChannel.appendLine(
      `[${new Date().toISOString()}] ERROR: Failed to record session - ${error}`
    );
  }
}

export function deactivate(): void {
  // Cleanup is handled by disposables
}
