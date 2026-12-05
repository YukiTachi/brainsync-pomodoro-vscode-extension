import * as vscode from 'vscode';
import { DIAGNOSIS_BASE_URL, UTM_PARAMS, FATIGUE_LEVELS } from './config';

/**
 * UUID v4 を生成する（簡易版）
 */
export function generateUUID(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * 秒数を MM:SS 形式にフォーマット
 */
export function formatTime(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

/**
 * 分数を「X時間Y分」形式にフォーマット
 */
export function formatMinutes(totalMinutes: number): string {
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours === 0) {
    return vscode.l10n.t('{0}m', mins);
  }
  if (mins === 0) {
    return vscode.l10n.t('{0}h', hours);
  }
  return vscode.l10n.t('{0}h {1}m', hours, mins);
}

/**
 * 今日の日付を YYYY-MM-DD 形式で取得
 */
export function getTodayDateStr(): string {
  return new Date().toISOString().split('T')[0];
}

/**
 * 週の開始日（月曜日）を取得（ISO 8601準拠）
 *
 * NOTE: アプリの日付キーは getTodayDateStr() を含め一貫して UTC（toISOString）基準のため、
 *       週の境界計算も UTC で行う。ローカル基準で計算すると UTC+offset の TZ（例: JST）で
 *       ローカル深夜が UTC では前日へ roll back し、週ウィンドウが1日ずれて当日のデータを
 *       取りこぼす（updateWeeklyStats）。
 */
export function getWeekStart(date: Date): Date {
  const d = new Date(date);
  const day = d.getUTCDay();
  const diff = d.getUTCDate() - day + (day === 0 ? -6 : 1);
  d.setUTCDate(diff);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

/**
 * 週の終了日（日曜日）を取得
 */
export function getWeekEnd(date: Date): Date {
  const start = getWeekStart(new Date(date));
  return new Date(start.getTime() + 6 * 24 * 60 * 60 * 1000);
}

/**
 * 脳疲労レベルのラベルを翻訳する。
 *
 * NOTE: `vscode.l10n.t(level.key)` のように変数を渡すと @vscode/l10n-dev の静的抽出が
 *       キーを拾えずバンドルから漏れるため、ここでは switch でリテラルを並べる。
 *       戻り値の型注釈がないと網羅漏れを見落とすので string を明示する。
 */
function translateFatigueLabel(key: (typeof FATIGUE_LEVELS)[keyof typeof FATIGUE_LEVELS]['key']): string {
  switch (key) {
    case 'Good': return vscode.l10n.t('Good');
    case 'Caution': return vscode.l10n.t('Caution');
    case 'Warning': return vscode.l10n.t('Warning');
    case 'Danger': return vscode.l10n.t('Danger');
  }
}

/**
 * 脳疲労スコアのレベル情報を取得
 */
export function getFatigueLevel(score: number): { min: number; max: number; emoji: string; label: string } {
  const level =
    score <= FATIGUE_LEVELS.good.max ? FATIGUE_LEVELS.good :
    score <= FATIGUE_LEVELS.caution.max ? FATIGUE_LEVELS.caution :
    score <= FATIGUE_LEVELS.warning.max ? FATIGUE_LEVELS.warning :
    FATIGUE_LEVELS.danger;
  // 呼び出し時に翻訳する（定数に埋め込むと言語切替に追従できない）
  return { min: level.min, max: level.max, emoji: level.emoji, label: translateFatigueLabel(level.key) };
}

/**
 * BrainSync脳疲労診断ページを開く
 */
export function openDiagnosisPage(source: string): void {
  const url = `${DIAGNOSIS_BASE_URL}?utm_source=${UTM_PARAMS.source}&utm_medium=${UTM_PARAMS.medium}&utm_campaign=${source}`;
  const uri = vscode.Uri.parse(url);
  vscode.env.openExternal(uri);
}
