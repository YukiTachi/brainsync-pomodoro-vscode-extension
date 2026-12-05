/**
 * 実行時文字列 l10n の整合性テスト
 *
 * vscode モック不要の純 Node テスト。守りたい事故は 2 つ。
 *  1. l10n/bundle.l10n.json（抽出済みキー）と bundle.l10n.ja.json のズレ
 *     → 日本語ユーザーに英語がそのまま出る（キー欠落）か、使われない翻訳が残る
 *  2. src/ に日本語リテラルが残る
 *     → 英語表示のユーザーに日本語が混ざる（l10n.t を通し忘れ）
 *
 * docs/runtime-l10n-plan.md §8
 */
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

// コンパイル後は out/test/unit/l10n.test.js から実行されるため、3 階層上がリポジトリ root
const ROOT = path.resolve(__dirname, '../../..');

function readJson(relPath: string): Record<string, string> {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relPath), 'utf8'));
}

/**
 * 日本語（ひらがな・カタカナ・漢字）と全角記号・全角英数の検出。
 * nls.test.ts と同じ範囲定義（コードポイントから組み立ててレビュー可能にする）。
 */
const JA_RANGES: Array<[number, number]> = [
  [0x3000, 0x303f], // CJK 記号・句読点（「」、。 など）
  [0x3040, 0x30ff], // ひらがな・カタカナ
  [0x4e00, 0x9faf], // CJK 統合漢字
  [0xff00, 0xffef], // 全角英数・全角括弧（（）：！ など）
];
const JA_CLASS =
  '[' + JA_RANGES.map(([a, b]) => String.fromCharCode(a) + '-' + String.fromCharCode(b)).join('') + ']';
const JA = new RegExp(JA_CLASS);

/** `{0}` `{1}` … のプレースホルダ番号を集める */
function placeholders(s: string): string[] {
  return [...s.matchAll(/\{(\d+)\}/g)].map((m) => m[1]).sort();
}

/** src 配下の .ts を再帰列挙 */
function listSources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { return listSources(p); }
    return e.isFile() && p.endsWith('.ts') ? [p] : [];
  });
}

/**
 * 行コメント・ブロックコメントを空白に置換する（行番号を保つため改行は残す）。
 * 文字列リテラル内の `//` を誤ってコメント扱いしないよう、簡易スキャナで状態を持つ。
 */
function stripComments(src: string): string {
  let out = '';
  let i = 0;
  type Mode = 'code' | 'line' | 'block' | 'single' | 'double' | 'template';
  let mode: Mode = 'code';

  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1];

    if (mode === 'code') {
      if (c === '/' && next === '/') { mode = 'line'; out += '  '; i += 2; continue; }
      if (c === '/' && next === '*') { mode = 'block'; out += '  '; i += 2; continue; }
      if (c === "'") { mode = 'single'; }
      else if (c === '"') { mode = 'double'; }
      else if (c === '`') { mode = 'template'; }
      out += c; i++; continue;
    }

    if (mode === 'line') {
      if (c === '\n') { mode = 'code'; out += c; } else { out += ' '; }
      i++; continue;
    }

    if (mode === 'block') {
      if (c === '*' && next === '/') { mode = 'code'; out += '  '; i += 2; continue; }
      out += c === '\n' ? c : ' ';
      i++; continue;
    }

    // 文字列・テンプレートリテラル内：エスケープを飛ばしつつ終端を探す
    if (c === '\\') { out += c + (next ?? ''); i += 2; continue; }
    if ((mode === 'single' && c === "'") || (mode === 'double' && c === '"') || (mode === 'template' && c === '`')) {
      mode = 'code';
    }
    out += c; i++;
  }
  return out;
}

/**
 * 日本語リテラルを意図的に残している箇所。
 * 行の内容で照合する（行番号だと編集で簡単にズレる）。
 */
const ALLOWED_JA_LINES = [
  // Slack に投稿される「設定値」。UI 文言ではないので package.json の default と一致させる
  "status_text: cfg.get<string>('slackStatusText', '集中中'),",
];

suite('実行時 l10n 整合性', () => {
  const en = readJson('l10n/bundle.l10n.json');
  const ja = readJson('l10n/bundle.l10n.ja.json');

  test('抽出済みバンドルにキーが 1 つ以上ある', () => {
    assert.ok(Object.keys(en).length > 0, 'l10n/bundle.l10n.json is empty');
  });

  test('英語（抽出済み）と日本語のキー集合が一致する', () => {
    const missing = Object.keys(en).filter((k) => !(k in ja));
    const extra = Object.keys(ja).filter((k) => !(k in en));
    assert.deepStrictEqual(missing, [], `missing in bundle.l10n.ja.json: ${missing.join(' | ')}`);
    assert.deepStrictEqual(extra, [], `stale keys in bundle.l10n.ja.json: ${extra.join(' | ')}`);
  });

  test('日本語バンドルの全値が空文字でない', () => {
    const empty = Object.entries(ja).filter(([, v]) => typeof v !== 'string' || v.trim() === '');
    assert.deepStrictEqual(empty.map(([k]) => k), [], `empty values: ${empty.map(([k]) => k).join(' | ')}`);
  });

  test('プレースホルダ（{0},{1}…）がキーと訳文で一致する', () => {
    // 語順が変わる訳（例: 「{2}で「{0}」に達します」）があるため、順序ではなく集合で比較する
    const broken = Object.keys(en)
      // キー欠落は上のテストの領分。ここで undefined を触って TypeError にしない
      .filter((k) => typeof ja[k] === 'string')
      .map((k) => ({ k, want: placeholders(k), got: placeholders(ja[k]) }))
      .filter(({ want, got }) => want.join(',') !== got.join(','));
    assert.deepStrictEqual(
      broken.map(({ k }) => k),
      [],
      broken.map(({ k, want, got }) => `${k}: want {${want}} got {${got}}`).join(' | '),
    );
  });

  test('キー（英語ソース文字列）に日本語・全角文字が混ざっていない', () => {
    const leaked = Object.keys(en).filter((k) => JA.test(k));
    assert.deepStrictEqual(leaked, [], `Japanese in source strings: ${leaked.join(' | ')}`);
  });

  test('src/ に日本語の文字列リテラルが残っていない', () => {
    const offenders: string[] = [];
    for (const file of listSources(path.join(ROOT, 'src'))) {
      const rel = path.relative(ROOT, file);
      stripComments(fs.readFileSync(file, 'utf8'))
        .split('\n')
        .forEach((line, idx) => {
          if (!JA.test(line)) { return; }
          if (ALLOWED_JA_LINES.some((allowed) => line.includes(allowed))) { return; }
          offenders.push(`${rel}:${idx + 1}: ${line.trim()}`);
        });
    }
    assert.deepStrictEqual(offenders, [], `Japanese literals left in src:\n${offenders.join('\n')}`);
  });

  test('l10n.t に渡されるリテラルが全て抽出済みバンドルに存在する', () => {
    // 抽出漏れ（変数を渡している等）の検出。シングル/ダブルクォートの単純な
    // リテラル呼び出しだけを対象にし、テンプレートリテラルは別途 lint で弾く。
    const unknown: string[] = [];
    for (const file of listSources(path.join(ROOT, 'src'))) {
      const rel = path.relative(ROOT, file);
      const code = stripComments(fs.readFileSync(file, 'utf8'));
      for (const m of code.matchAll(/l10n\.t\(\s*(['"])((?:[^\\]|\\.)*?)\1/g)) {
        // ソース上のエスケープ（\n, \'）を実文字へ戻してからキーと比較する
        const key = JSON.parse(`"${m[2].replace(/"/g, '\\"').replace(/\\'/g, "'")}"`);
        if (!(key in en)) { unknown.push(`${rel}: ${key}`); }
      }
    }
    assert.deepStrictEqual(unknown, [], `l10n.t literals not in bundle: ${unknown.join(' | ')}`);
  });

  test('l10n.t にテンプレートリテラルを渡していない', () => {
    // `l10n.t(\`...\`)` は毎回キーが変わり翻訳が当たらないため禁止
    const offenders: string[] = [];
    for (const file of listSources(path.join(ROOT, 'src'))) {
      const rel = path.relative(ROOT, file);
      const code = stripComments(fs.readFileSync(file, 'utf8'));
      if (/l10n\.t\(\s*`/.test(code)) { offenders.push(rel); }
    }
    assert.deepStrictEqual(offenders, [], `template literal passed to l10n.t: ${offenders.join(' | ')}`);
  });
});
