import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { runCommand as execFileAsync } from '../child-processes.ts';
import type { NodeTakeQaAudit } from '../../shared/types.ts';
import { probeMedia, resolveMediaBinaries } from './ffmpeg.ts';

export interface GenerateQaSidecarsInput {
  projectRootDir: string;
  videoAbsPath: string;
  stem: string;
  workflowCode?: string;
  frames?: number;
  signal?: AbortSignal;
}

/**
 * Generates pure-FFmpeg QA sidecars for MiniMax-H3 true-2K clips:
 *  - `assets/audio/<stem>-qa48k.wav`: uncompressed 48kHz stereo WAV for audition QA
 *  - `assets/images/<stem>-qa10.jpg`: 10-frame horizontal contact filmstrip
 * Fail-soft on synthetic/corrupt test buffers so unit fixtures never break.
 */
export async function generateVideoQaSidecars(
  input: GenerateQaSidecarsInput,
): Promise<NodeTakeQaAudit | undefined> {
  const { ffmpeg, ffprobe } = await resolveMediaBinaries();
  const audit: NodeTakeQaAudit = {
    ...(input.workflowCode ? { workflowCode: input.workflowCode } : {}),
    ...(input.frames ? { frames: input.frames } : {}),
  };

  let durationSec = 0;
  let hasAudio = false;
  let hasVideo = false;

  if (ffprobe) {
    try {
      const probe = await probeMedia(input.videoAbsPath, input.signal);
      hasVideo = probe.hasVideo;
      hasAudio = probe.hasAudio;
      durationSec = probe.durationSec;
      if (probe.width > 0) audit.width = probe.width;
      if (probe.height > 0) audit.height = probe.height;
      if (probe.fps && probe.fps > 0) audit.fps = probe.fps;
      if (probe.durationSec > 0) audit.durationSec = probe.durationSec;
      if (hasAudio) {
        try {
          const { stdout } = await execFileAsync(
            ffprobe,
            [
              '-v',
              'error',
              '-select_streams',
              'a:0',
              '-show_entries',
              'stream=sample_rate',
              '-of',
              'csv=p=0',
              input.videoAbsPath,
            ],
            { signal: input.signal, timeout: 10_000 },
          );
          const sr = Number(stdout.trim());
          if (Number.isFinite(sr) && sr > 0) audit.audioSampleRate = sr;
        } catch {
          // fail-open: sample_rate probe is optional QA metadata
        }
      }
    } catch {
      // fail-open: synthetic or partial MP4 in test fixtures still keeps workflow/frames metadata
    }
  }

  const safeStem = input.stem.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64) || 'clip';

  if (ffmpeg && hasAudio) {
    const relWav = `assets/audio/${safeStem}-qa48k.wav`;
    const absWav = path.join(input.projectRootDir, relWav);
    try {
      await mkdir(path.dirname(absWav), { recursive: true });
      await execFileAsync(
        ffmpeg,
        [
          '-y',
          '-v',
          'error',
          '-i',
          input.videoAbsPath,
          '-vn',
          '-acodec',
          'pcm_s16le',
          '-ar',
          '48000',
          '-ac',
          '2',
          absWav,
        ],
        { signal: input.signal, timeout: 45_000 },
      );
      if (existsSync(absWav)) {
        audit.audioWavPath = relWav;
      }
    } catch {
      // fail-open: QA sidecar extraction is best-effort and must not fail video saves
    }
  }

  if (ffmpeg && hasVideo && durationSec > 0.15) {
    const relStrip = `assets/images/${safeStem}-qa10.jpg`;
    const absStrip = path.join(input.projectRootDir, relStrip);
    try {
      await mkdir(path.dirname(absStrip), { recursive: true });
      const sampleRate = Math.max(0.2, 10 / Math.max(0.5, durationSec));
      await execFileAsync(
        ffmpeg,
        [
          '-y',
          '-v',
          'error',
          '-i',
          input.videoAbsPath,
          '-vf',
          `fps=${sampleRate.toFixed(4)},scale=216:-2,tile=10x1:margin=2:padding=2:color=0x101010`,
          '-frames:v',
          '1',
          '-q:v',
          '4',
          absStrip,
        ],
        { signal: input.signal, timeout: 45_000 },
      );
      if (existsSync(absStrip)) {
        audit.filmstripPath = relStrip;
      }
    } catch {
      // fail-open: QA sidecar extraction is best-effort and must not fail video saves
    }
  }

  return Object.keys(audit).length > 0 ? audit : undefined;
}
