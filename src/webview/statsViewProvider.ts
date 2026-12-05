import * as vscode from 'vscode';
import { Statistics, getFatigueAlertConfig, getFatigueForecastConfig } from '../config';
import { formatMinutes, getFatigueLevel } from '../utils';
import { describeForecast } from '../statistics';

/**
 * 統計画面Webviewの管理
 */
export class StatsViewProvider {
  private panel: vscode.WebviewPanel | null = null;
  private extensionUri: vscode.Uri;

  constructor(extensionUri: vscode.Uri) {
    this.extensionUri = extensionUri;
  }

  /**
   * 統計画面を表示
   */
  show(stats: Statistics): void {
    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.One);
      this.updateContent(stats);
      return;
    }

    this.panel = vscode.window.createWebviewPanel(
      'brainSyncStats',
      vscode.l10n.t('BrainSync Statistics'),
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [this.extensionUri],
      }
    );

    this.panel.onDidDispose(() => {
      this.panel = null;
    });

    this.panel.webview.onDidReceiveMessage((message) => {
      switch (message.command) {
        case 'openDiagnosis':
          vscode.commands.executeCommand('brainsync.openDiagnosis');
          break;
        case 'exportData':
          vscode.commands.executeCommand('brainsync.exportData');
          break;
      }
    });

    this.updateContent(stats);
  }

  /**
   * コンテンツを更新
   */
  updateContent(stats: Statistics): void {
    if (!this.panel) {return;}
    this.panel.webview.html = this.getHtml(this.panel.webview, stats);
  }

  dispose(): void {
    if (this.panel) {
      this.panel.dispose();
      this.panel = null;
    }
  }

  // ============================================================
  // HTML生成
  // ============================================================

  private getHtml(webview: vscode.Webview, stats: Statistics): string {
    // WebView 内では vscode.l10n.t が使えないため、拡張ホスト側で翻訳して HTML に埋め込む
    // （docs/runtime-l10n-plan.md §4-3）。日付・曜日は Intl に表示言語を渡して整える。
    const locale = vscode.env.language || 'en';
    const fatigueLevel = getFatigueLevel(stats.today.fatigueScore);
    const weekFatigueLevel = getFatigueLevel(stats.week.fatigueScore);

    // 先読み（トーストと同じ describeForecast を参照）。
    // ユーザーが機能を OFF にしたら統計画面にも出さない（fatigueForecastEnabled を尊重。
    // 閾値は fatigueAlertThreshold を共用するが、fatigueAlertEnabled には依存させない）。
    const alertCfg = getFatigueAlertConfig();
    const forecastCfg = getFatigueForecastConfig();
    let forecastHtml = '';
    if (forecastCfg.enabled) {
      const forecast = describeForecast(stats, alertCfg.threshold, forecastCfg.lookahead);
      if (forecast && forecast.kind === 'reach') {
        const when = forecast.k === 1
          ? vscode.l10n.t('the next set')
          : vscode.l10n.t('{0} more sets', forecast.k);
        forecastHtml = `<div class="fatigue-forecast">⚠️ ${vscode.l10n.t('You will reach "{0}" ({1} points) in {2}', forecast.levelLabel, forecast.threshold, when)}</div>`;
      } else if (forecast && forecast.kind === 'projection') {
        const lvl = getFatigueLevel(forecast.score);
        forecastHtml = `<div class="fatigue-forecast" style="color: ${this.getFatigueColor(forecast.score)}">${vscode.l10n.t('Projection after the next set: {0} points {1} {2}', forecast.score, lvl.emoji, lvl.label)}</div>`;
      }
    }

    // 週間トレンドのバーチャート
    const maxSessions = Math.max(...stats.week.dailyStats.map((d) => d.sessions), 1);
    // 曜日名はバンドルではなく Intl で表示言語に合わせる（dailyStats[0] は月曜固定）
    const dayNames = getWeekdayShortNames(locale);
    const today = new Date().toISOString().split('T')[0];

    const trendBars = stats.week.dailyStats
      .map((day, i) => {
        const width = maxSessions > 0 ? Math.round((day.sessions / maxSessions) * 100) : 0;
        const isToday = day.date === today;
        const todayLabel = isToday ? ` (${vscode.l10n.t('today')})` : '';
        return `
          <div class="trend-row">
            <span class="trend-day">${dayNames[i]}</span>
            <div class="trend-bar-container">
              <div class="trend-bar ${isToday ? 'today' : ''}" style="width: ${width}%"></div>
            </div>
            <span class="trend-count">${day.sessions}${todayLabel}</span>
          </div>`;
      })
      .join('');

    // 今日の日付表示も Intl に任せる（ja: 10月10日 / en: October 10）
    const dateDisplay = new Intl.DateTimeFormat(locale, { month: 'long', day: 'numeric' })
      .format(new Date());

    // アドバイス生成
    const advices = this.generateAdvices(stats);

    return `<!DOCTYPE html>
<html lang="${locale}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="
    default-src 'none';
    style-src ${webview.cspSource} 'unsafe-inline';
    script-src 'unsafe-inline';
    img-src ${webview.cspSource} https:;
  ">
  <title>${vscode.l10n.t('BrainSync Statistics')}</title>
  <style>
    :root {
      --bg-primary: var(--vscode-editor-background);
      --bg-secondary: var(--vscode-sideBar-background);
      --text-primary: var(--vscode-editor-foreground);
      --text-secondary: var(--vscode-descriptionForeground);
      --border: var(--vscode-panel-border);
      --accent: var(--vscode-button-background);
      --green: #4CAF50;
      --yellow: #FFC107;
      --orange: #FF9800;
      --red: #F44336;
      --blue: #2196F3;
    }

    body {
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--text-primary);
      background: var(--bg-primary);
      padding: 1.5rem;
      max-width: 600px;
      margin: 0 auto;
    }

    h1 {
      font-size: 1.4rem;
      margin-bottom: 1.5rem;
      border-bottom: 2px solid var(--border);
      padding-bottom: 0.5rem;
    }

    .section {
      margin-bottom: 1.5rem;
      padding: 1rem;
      background: var(--bg-secondary);
      border-radius: 6px;
      border: 1px solid var(--border);
    }

    .section-title {
      font-size: 1.1rem;
      font-weight: bold;
      margin-bottom: 0.8rem;
    }

    .stat-row {
      display: flex;
      justify-content: space-between;
      padding: 0.3rem 0;
    }

    .stat-label {
      color: var(--text-secondary);
    }

    .stat-value {
      font-weight: bold;
    }

    .fatigue-score {
      font-size: 1.8rem;
      font-weight: bold;
      text-align: center;
      padding: 0.5rem;
    }

    .fatigue-label {
      text-align: center;
      color: var(--text-secondary);
      margin-bottom: 0.5rem;
    }

    .fatigue-forecast {
      text-align: center;
      font-size: 0.9rem;
      font-weight: 600;
      padding: 0.35rem 0.5rem;
      margin-bottom: 0.5rem;
      border-radius: 4px;
      background: var(--vscode-editorWidget-background, rgba(127, 127, 127, 0.1));
    }

    .advice-list {
      list-style: none;
      padding: 0;
    }

    .advice-list li {
      padding: 0.3rem 0;
      padding-left: 1.2rem;
      position: relative;
    }

    .advice-list li::before {
      content: '•';
      position: absolute;
      left: 0;
      color: var(--accent);
    }

    .trend-row {
      display: flex;
      align-items: center;
      padding: 0.25rem 0;
    }

    .trend-day {
      width: 2.75rem;
      font-weight: bold;
      white-space: nowrap;
    }

    .trend-bar-container {
      flex: 1;
      height: 1.2rem;
      background: var(--bg-primary);
      border-radius: 3px;
      margin: 0 0.5rem;
      overflow: hidden;
    }

    .trend-bar {
      height: 100%;
      background: var(--blue);
      border-radius: 3px;
      transition: width 0.3s;
    }

    .trend-bar.today {
      background: var(--green);
    }

    .trend-count {
      min-width: 5rem;
      text-align: right;
      font-size: 0.9em;
    }

    .button-container {
      display: flex;
      gap: 0.5rem;
      margin-top: 1rem;
      flex-wrap: wrap;
    }

    .btn {
      padding: 0.5rem 1rem;
      border: none;
      border-radius: 4px;
      cursor: pointer;
      font-size: 0.9rem;
      font-family: var(--vscode-font-family);
    }

    .btn-primary {
      background: var(--accent);
      color: var(--vscode-button-foreground);
    }

    .btn-primary:hover {
      opacity: 0.9;
    }

    .btn-secondary {
      background: transparent;
      color: var(--text-primary);
      border: 1px solid var(--border);
    }

    .btn-secondary:hover {
      background: var(--bg-secondary);
    }

    .diagnosis-note {
      font-size: 0.85rem;
      color: var(--text-secondary);
      margin-top: 0.5rem;
      line-height: 1.4;
    }
  </style>
</head>
<body>
  <h1>🧠 ${vscode.l10n.t('BrainSync Statistics')}</h1>

  <div class="section">
    <div class="section-title">📅 ${vscode.l10n.t("Today's record")} (${dateDisplay})</div>
    <div class="stat-row">
      <span class="stat-label">${vscode.l10n.t('Completed sets')}</span>
      <span class="stat-value">${vscode.l10n.t('{0} sets', stats.today.sessions)}</span>
    </div>
    <div class="stat-row">
      <span class="stat-label">${vscode.l10n.t('Total focus time')}</span>
      <span class="stat-value">${formatMinutes(stats.today.totalFocusTime)}</span>
    </div>
    <div class="stat-row">
      <span class="stat-label">${vscode.l10n.t('Interruptions')}</span>
      <span class="stat-value">${vscode.l10n.t('{0} times', stats.today.interruptedSessions)}</span>
    </div>
  </div>

  <div class="section">
    <div class="section-title">📊 ${vscode.l10n.t("This week's record")} (${stats.week.weekStart || '--'} - ${stats.week.weekEnd || '--'})</div>
    <div class="stat-row">
      <span class="stat-label">${vscode.l10n.t('Completed sets')}</span>
      <span class="stat-value">${vscode.l10n.t('{0} sets', stats.week.totalSessions)}</span>
    </div>
    <div class="stat-row">
      <span class="stat-label">${vscode.l10n.t('Total focus time')}</span>
      <span class="stat-value">${formatMinutes(stats.week.totalFocusTime)}</span>
    </div>
    <div class="stat-row">
      <span class="stat-label">${vscode.l10n.t('Daily average')}</span>
      <span class="stat-value">${vscode.l10n.t('{0} sets/day', stats.week.dailyAverage)}</span>
    </div>
  </div>

  <div class="section">
    <div class="section-title">🧠 ${vscode.l10n.t('Estimated brain fatigue score')}</div>
    <div class="fatigue-score" style="color: ${this.getFatigueColor(stats.today.fatigueScore)}">
      ${fatigueLevel.emoji} ${vscode.l10n.t('{0} points', stats.today.fatigueScore)}
    </div>
    <div class="fatigue-label">${fatigueLevel.label}</div>
    ${forecastHtml}

    <div class="diagnosis-note">
      💡 ${vscode.l10n.t('This is a rough estimate based on your work time. Take the full assessment for a more accurate picture.')}
    </div>

    <div class="button-container">
      <button class="btn btn-primary" onclick="sendMessage('openDiagnosis')" aria-label="${vscode.l10n.t('Take the detailed brain fatigue assessment')}">
        ${vscode.l10n.t('Get a detailed assessment')}
      </button>
    </div>
  </div>

  <div class="section">
    <div class="section-title">💡 ${vscode.l10n.t('Advice')}</div>
    <ul class="advice-list">
      ${advices.map((a) => `<li>${a}</li>`).join('')}
    </ul>
  </div>

  <div class="section">
    <div class="section-title">📈 ${vscode.l10n.t('Weekly trend')}</div>
    ${trendBars}
  </div>

  <div class="button-container">
    <button class="btn btn-secondary" onclick="sendMessage('exportData')">
      ${vscode.l10n.t('Export data')}
    </button>
  </div>

  <script>
    const vscode = acquireVsCodeApi();
    function sendMessage(command) {
      vscode.postMessage({ command });
    }
  </script>
</body>
</html>`;
  }

  private getFatigueColor(score: number): string {
    if (score <= 10) {return '#4CAF50';}
    if (score <= 20) {return '#FFC107';}
    if (score <= 30) {return '#FF9800';}
    return '#F44336';
  }

  private generateAdvices(stats: Statistics): string[] {
    const advices: string[] = [];
    const score = stats.today.fatigueScore;

    if (stats.today.sessions >= 8) {
      advices.push(vscode.l10n.t('You have worked enough today. Consider stopping here.'));
    }

    if (score >= 21) {
      advices.push(vscode.l10n.t('We recommend sleeping 30 minutes longer'));
    }

    if (stats.today.interruptedSessions > stats.today.sessions * 0.3) {
      advices.push(vscode.l10n.t('Your focus is slipping. Try tidying up your environment.'));
    }

    const breakRate =
      stats.today.sessions > 0
        ? stats.today.totalBreakTime / (stats.today.sessions * 5)
        : 1;
    if (breakRate < 0.5 && stats.today.sessions > 0) {
      advices.push(vscode.l10n.t('Take short breaks more often'));
    }

    advices.push(vscode.l10n.t('Remember to stay hydrated'));

    if (stats.week.totalSessions > 0) {
      const remaining = Math.max(0, 8 - stats.today.sessions);
      if (remaining > 0) {
        advices.push(vscode.l10n.t('Recommended sets left today: {0} or fewer', remaining));
      }
    }

    return advices.slice(0, 4); // 最大4つ
  }
}

/**
 * 月曜始まりの曜日短縮名を表示言語で取得する。
 * stats.week.dailyStats[0] は月曜固定なので、既知の月曜（2024-01-01 UTC）から7日分を生成する。
 */
function getWeekdayShortNames(locale: string): string[] {
  const fmt = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  const mondayUtc = Date.UTC(2024, 0, 1); // 2024-01-01 は月曜
  return Array.from({ length: 7 }, (_, i) =>
    fmt.format(new Date(mondayUtc + i * 24 * 60 * 60 * 1000)),
  );
}
