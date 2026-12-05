import * as vscode from 'vscode';
import { TimerState } from './config';
import { formatTime } from './utils';

/**
 * ステータスバーアイテムの管理
 */
export class StatusBar {
  private item: vscode.StatusBarItem;
  private currentState: TimerState = 'idle';

  constructor() {
    this.item = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Right,
      100
    );
    this.item.command = 'brainsync.showQuickPick';
    this.setIdle();
    this.item.show();
  }

  /**
   * タイマーの残り時間で表示を更新
   */
  update(remainingTime: number, state: TimerState): void {
    this.currentState = state;

    switch (state) {
      case 'idle':
        this.setIdle();
        break;
      case 'working':
        this.setWorking(remainingTime);
        break;
      case 'breaking':
        this.setBreaking(remainingTime);
        break;
      case 'paused':
        this.setPaused(remainingTime);
        break;
    }
  }

  /**
   * 脳疲労アラート表示
   */
  setFatigueAlert(show: boolean): void {
    if (show) {
      this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    } else {
      this.item.backgroundColor = undefined;
    }
  }

  getState(): TimerState {
    return this.currentState;
  }

  dispose(): void {
    this.item.dispose();
  }

  // ============================================================
  // Private
  // ============================================================

  private setIdle(): void {
    this.item.text = '🧠 Ready';
    this.item.tooltip = vscode.l10n.t('BrainSync Focus Timer - click to open the menu');
    this.item.backgroundColor = undefined;
    this.item.accessibilityInformation = {
      label: vscode.l10n.t('BrainSync timer idle'),
      role: 'button',
    };
  }

  private setWorking(remainingTime: number): void {
    this.item.text = `🧠 ${formatTime(remainingTime)}`;
    this.item.tooltip = vscode.l10n.t('Working - {0} left', formatTime(remainingTime));
    this.item.accessibilityInformation = {
      label: vscode.l10n.t('BrainSync timer working, {0} minutes left', Math.ceil(remainingTime / 60)),
      role: 'button',
    };
  }

  private setBreaking(remainingTime: number): void {
    this.item.text = `🧠 ${formatTime(remainingTime)}`;
    this.item.tooltip = vscode.l10n.t('On a break - {0} left', formatTime(remainingTime));
    this.item.accessibilityInformation = {
      label: vscode.l10n.t('BrainSync on a break, {0} minutes left', Math.ceil(remainingTime / 60)),
      role: 'button',
    };
  }

  private setPaused(remainingTime: number): void {
    this.item.text = `🧠 ${formatTime(remainingTime)} ⏸`;
    this.item.tooltip = vscode.l10n.t('Paused - click to open the menu');
    this.item.backgroundColor = undefined;
    this.item.accessibilityInformation = {
      label: vscode.l10n.t('BrainSync paused, {0} minutes left', Math.ceil(remainingTime / 60)),
      role: 'button',
    };
  }
}
