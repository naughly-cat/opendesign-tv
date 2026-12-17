export const H3_2K_FPS = 24;

export type H3WorkflowCode = 'auto' | '01' | '03' | '05' | '06' | '06b' | '06c' | '07' | '08';

export const H3_WORKFLOW_CODES: readonly H3WorkflowCode[] = [
  'auto',
  '06c',
  '06b',
  '06',
  '07',
  '08',
  '03',
  '01',
  '05',
];

/** Official MiniMax-H3 17k + 5 frame counts from 56f (2.33s) up to 362f (15.08s) @ 24fps. */
export const H3_VALID_17K5_FRAMES: readonly number[] = Array.from(
  { length: 19 },
  (_, index) => 17 * (index + 3) + 5,
);

export const H3_2K_DURATION_PRESETS: ReadonlyArray<{
  durationSec: number;
  frames: number;
  label: string;
  labelZh: string;
  workflowHint: H3WorkflowCode;
}> = [
  { durationSec: 5, frames: 124, label: '5.17s (124f)', labelZh: '5.17s 高危/微距 (124f)', workflowHint: '01' },
  { durationSec: 8, frames: 192, label: '8.00s (192f)', labelZh: '8s 主力多镜 (192f)', workflowHint: '06c' },
  { durationSec: 10, frames: 243, label: '10.13s (243f)', labelZh: '10s 弹性多镜 (243f)', workflowHint: '06b' },
  { durationSec: 12, frames: 294, label: '12.25s (294f)', labelZh: '12.25s 旗舰大戏 (294f)', workflowHint: '06' },
  { durationSec: 15, frames: 362, label: '15.08s (362f)', labelZh: '15s 超长连镜 (362f)', workflowHint: '06' },
];

export function snapH3FramesTo17k5(rawFrames: number, allowLong30s = false): number {
  const safe = Number.isFinite(rawFrames) ? Math.round(rawFrames) : 192;
  if (allowLong30s && safe > 400) {
    const k = Math.max(21, Math.round((safe - 5) / 17));
    return 17 * k + 5;
  }
  let best = H3_VALID_17K5_FRAMES[0];
  let bestDiff = Math.abs(best - safe);
  for (const candidate of H3_VALID_17K5_FRAMES) {
    const diff = Math.abs(candidate - safe);
    if (diff < bestDiff || (diff === bestDiff && candidate > best)) {
      best = candidate;
      bestDiff = diff;
    }
  }
  return best;
}

export function durationSecToH3Frames(durationSec: number | undefined, allowLong30s = false): number {
  const sec = Number.isFinite(durationSec) && (durationSec ?? 0) > 0 ? durationSec! : 8;
  // Special ergonomic mapping: 12s maps cleanly to flagship 294f (12.25s) instead of 277f
  if (Math.abs(sec - 12) < 0.05) return 294;
  return snapH3FramesTo17k5(Math.round(sec * H3_2K_FPS), allowLong30s);
}

export interface H3ParsedDirectives {
  cleanedPrompt: string;
  directives: Record<string, string>;
}

const DIRECTIVE_BLOCK_RE = /\[\[G4_H3\s+([^\]]+)\]\]/gi;
const DIRECTIVE_TOKEN_RE = /([A-Za-z0-9_]+)=("[^"]*"|'[^']*'|\S+)/g;

/** Extract and strip all `[[G4_H3 key=val ...]]` directive headers from a prompt. */
export function parseH3Directives(rawPrompt: string): H3ParsedDirectives {
  const directives: Record<string, string> = {};
  const cleaned = (rawPrompt || '')
    .replace(DIRECTIVE_BLOCK_RE, (_match, body: string) => {
      for (const token of body.trim().matchAll(DIRECTIVE_TOKEN_RE)) {
        const key = token[1].trim().toLowerCase();
        const val = token[2].trim().replace(/^["']|["']$/g, '');
        if (key) directives[key] = val;
      }
      return '';
    })
    .replace(/^\s*\n+/, '')
    .trim();
  return { cleanedPrompt: cleaned, directives };
}

export interface H3RedlineIssue {
  code: 'empty_prompt' | 'pink_elephant' | 'stray_chinese_in_description' | 'missing_voice_profile';
  severity: 'error' | 'warning';
  message: string;
  messageZh: string;
  matches?: string[];
}

const PINK_ELEPHANT_RE =
  /\b(microphone|lavalier|clip-on\s+mic|deadcat|windscreen|subtitles|captions|burned-in\s+text|film\s+grain)\b/gi;
const DETAILED_DESC_RE = /detailed_description:\s*([\s\S]*?)(?:\noverall_soundscape:|$)/;
const SUBJECT_DEFS_RE = /subject_definitions:\s*([\s\S]*?)(?:\nsummary:|$)/;
const DIALOGUE_TAG_RE = /<d>[\s\S]*?<\/d>/g;
const QUOTED_TEXT_RE = /"[^"]*"/g;
const CJK_RUN_RE = /[\u4e00-\u9fff]+/g;

/**
 * Enforce MiniMax-H3 v4 prompt redlines before spending Colab G4 GPU:
 *  1. Blocks pink-elephant artifact words (even "NO microphone/subtitles/film grain" triggers artifacts).
 *  2. Blocks stray non-dialogue / non-quoted-signboard Chinese inside `detailed_description:` (prevents H3 audio babble).
 *  3. Verifies `<Subject 1>'s locked voice profile` references match an actual `locked voice profile:` block in `subject_definitions:`.
 */
export function auditH3PromptRedlines(rawPrompt: string): H3RedlineIssue[] {
  const { cleanedPrompt } = parseH3Directives(rawPrompt);
  const issues: H3RedlineIssue[] = [];

  if (!cleanedPrompt) {
    issues.push({
      code: 'empty_prompt',
      severity: 'error',
      message: 'Prompt is empty after stripping G4_H3 directives.',
      messageZh: '去除 G4_H3 指令头后提示词为空。',
    });
    return issues;
  }

  const pinkMatches = Array.from(
    new Set(Array.from(cleanedPrompt.matchAll(PINK_ELEPHANT_RE), (m) => m[0].toLowerCase())),
  ).sort();
  if (pinkMatches.length > 0) {
    issues.push({
      code: 'pink_elephant',
      severity: 'error',
      matches: pinkMatches,
      message: `Pink-elephant artifact trigger(s) detected: ${pinkMatches.join(', ')}. Remove completely (even "NO ..." forms trigger H3 mic/subtitle/grain artifacts).`,
      messageZh: `检测到粉红大象伪影触发词（${pinkMatches.join('、')}）：请彻底删除（含 "NO ..." 否定写法也会诱发画麦/烧字幕/颗粒）。`,
    });
  }

  const ddMatch = DETAILED_DESC_RE.exec(cleanedPrompt);
  const sdMatch = SUBJECT_DEFS_RE.exec(cleanedPrompt);
  if (ddMatch) {
    const dd = ddMatch[1];
    const stripped = dd.replace(DIALOGUE_TAG_RE, '').replace(QUOTED_TEXT_RE, '');
    const strayZh = Array.from(new Set(stripped.match(CJK_RUN_RE) ?? []));
    if (strayZh.length > 0) {
      const sample = strayZh.slice(0, 5);
      issues.push({
        code: 'stray_chinese_in_description',
        severity: 'error',
        matches: sample,
        message: `Stray non-dialogue Chinese text in detailed_description: [${sample.join(', ')}]. Only <d>[Mandarin] ...</d> and quoted scene signs are allowed; isolate voice profile at the end of subject_definitions.`,
        messageZh: `detailed_description 存在非台词/非双引号标牌中文泄漏（${sample.join('、')}），易诱发 H3 串读胡话；请将中文音色原词隔离在 subject_definitions 末尾。`,
      });
    }
    if (
      dd.includes('locked voice profile') &&
      (!sdMatch || !sdMatch[1].includes('locked voice profile:'))
    ) {
      issues.push({
        code: 'missing_voice_profile',
        severity: 'error',
        message:
          'detailed_description references `<Subject 1>\'s locked voice profile` but `subject_definitions:` is missing the `locked voice profile:` block.',
        messageZh:
          'detailed_description 引用了 locked voice profile，但 subject_definitions 缺少对应的音色锁定块。',
      });
    }
  }

  return issues;
}

export function isLocalH3ModelId(modelId?: string): boolean {
  if (!modelId) return false;
  const lower = modelId.trim().toLowerCase();
  return lower.startsWith('local/minimax-h3') || lower === 'local-h3' || lower === 'local-h3-ref';
}

export function computeH3SuperHdDimensions(aspectRatio?: string, resolution?: string): {
  ditWidth: number;
  ditHeight: number;
  outWidth: number;
  outHeight: number;
} {
  const resLower = (resolution ?? '2k').trim().toLowerCase();
  const is1080 = resLower === '1080p';
  const is720 = resLower === '720p' || resLower === '480p';

  switch (aspectRatio) {
    case '16:9':
      return {
        ditWidth: 1344,
        ditHeight: 768,
        outWidth: is720 ? 1280 : is1080 ? 1920 : 2560,
        outHeight: is720 ? 720 : is1080 ? 1080 : 1440,
      };
    case '3:4':
      return {
        ditWidth: 896,
        ditHeight: 1184,
        outWidth: is720 ? 720 : 1080,
        outHeight: is720 ? 960 : 1440,
      };
    case '4:3':
      return {
        ditWidth: 1184,
        ditHeight: 896,
        outWidth: is720 ? 960 : 1440,
        outHeight: is720 ? 720 : 1080,
      };
    case '1:1':
      return {
        ditWidth: 1024,
        ditHeight: 1024,
        outWidth: is720 ? 768 : is1080 ? 1080 : 2048,
        outHeight: is720 ? 768 : is1080 ? 1080 : 2048,
      };
    case '9:16':
    case 'auto':
    default:
      return {
        ditWidth: 768,
        ditHeight: 1344,
        outWidth: is720 ? 768 : is1080 ? 1080 : 1440,
        outHeight: is720 ? 1344 : is1080 ? 1920 : 2560,
      };
  }
}
