import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { promisify } from 'node:util';
import {
  auditH3PromptRedlines,
  durationSecToH3Frames,
  parseH3Directives,
  snapH3FramesTo17k5,
} from '../shared/h3-2k.ts';
import { compatibleImageSpec } from '../shared/ark-image.ts';
import { resolveMediaBinaries, stitchClips, videoEncoderArgs } from '../server/media/ffmpeg.ts';
import { editorDimensions } from '../server/workflows/editor-render.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { createWorkflowProviderAdapter, ProviderService } from '../server/providers/store.ts';
import {
  detectLocalVideoEngine,
  generateLocalImage,
  generateLocalVideo,
  listLocalVideoModels,
  resetH3FamilyCache,
  testLocalVideoConnection,
} from '../server/providers/local-video.ts';
import { WorkflowExecutor } from '../server/workflows/executor.ts';
import { makeValidPng } from './fixtures/media.ts';

const exec = promisify(execFile);

const CLEAN_H3_PROMPT = `subject_definitions:
- <Subject 1> (<Picture 2>): 26-year-old Chinese young man in plain beige t-shirt.
  <Subject 1>'s locked voice profile: 28岁温暖中低磁性带轻微北方口音青年男声。

summary:
A fast 2-shot giant-food live-action documentary sequence.

detailed_description:
- [Shot 1] (0.0-4.0s): Locked-off static shot. <Subject 1> points toward a giant signboard reading "深海蟹黄汤包龙宫" and speaks briskly in <Subject 1>'s locked voice profile: <d>[Mandarin] 好家伙，这汤包比航母还大。</d>
- [Shot 2] (4.0-8.0s): Hard cut to extreme macro close-up of golden crab roe broth bursting out.

overall_soundscape:
Roaring industrial steam vents and crisp sizzling broth.`;

describe('OpenDesign TV Fork — Colab G4 MiniMax-H3 True-2K, Local Studio & Douyin Mastering', () => {
  const tempDirs: string[] = [];
  const servers: http.Server[] = [];

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  async function startMockServer(
    handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
  ): Promise<{ server: http.Server; baseUrl: string }> {
    const server = http.createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as AddressInfo;
    return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
  }

  after(async () => {
    for (const s of servers) {
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
    for (const d of tempDirs) {
      await rm(d, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('snaps durations to official MiniMax-H3 17k+5 frame grid and strips [[G4_H3 ...]] directives', () => {
    assert.equal(durationSecToH3Frames(5), 124);
    assert.equal(durationSecToH3Frames(8), 192);
    assert.equal(durationSecToH3Frames(10), 243);
    assert.equal(durationSecToH3Frames(12), 294);
    assert.equal(durationSecToH3Frames(15), 362);
    assert.equal(snapH3FramesTo17k5(720, true), 719);

    const parsed = parseH3Directives(
      `[[G4_H3 wf=07 guide_ref=last guide_frame=64 crf=19 block_id="M12"]]\n\n${CLEAN_H3_PROMPT}`,
    );
    assert.equal(parsed.directives.wf, '07');
    assert.equal(parsed.directives.guide_ref, 'last');
    assert.equal(parsed.directives.guide_frame, '64');
    assert.equal(parsed.directives.block_id, 'M12');
    assert.ok(!parsed.cleanedPrompt.includes('[[G4_H3'));
    assert.ok(parsed.cleanedPrompt.startsWith('subject_definitions:'));
  });

  it('enforces H3 v4 prompt redlines (pink-elephant words, stray Chinese in detailed_description, voice profile lock)', () => {
    assert.deepEqual(auditH3PromptRedlines(CLEAN_H3_PROMPT), []);

    const pinkIssues = auditH3PromptRedlines(`${CLEAN_H3_PROMPT}\nNO microphone, NO subtitles, subtle film grain.`);
    assert.ok(pinkIssues.some((i) => i.code === 'pink_elephant'));
    assert.deepEqual(pinkIssues[0].matches, ['film grain', 'microphone', 'subtitles']);

    const strayZhPrompt = CLEAN_H3_PROMPT.replace(
      'Locked-off static shot.',
      'Locked-off static shot. 温暖北方男声继续说.',
    );
    const strayIssues = auditH3PromptRedlines(strayZhPrompt);
    assert.ok(strayIssues.some((i) => i.code === 'stray_chinese_in_description'));

    const missingVoicePrompt = CLEAN_H3_PROMPT.replace(
      "<Subject 1>'s locked voice profile: 28岁温暖中低磁性带轻微北方口音青年男声。",
      'Warm tone.',
    );
    const voiceIssues = auditH3PromptRedlines(missingVoicePrompt);
    assert.ok(voiceIssues.some((i) => i.code === 'missing_voice_profile'));
  });

  it('supports native comfyui-h3-2k engine: 1-4 multi-ref, AddGuide SHA-256 dedupe, wf=08 extend, /free switch, /interrupt & FP32 SuperHD', async () => {
    resetH3FamilyCache();
    const submittedWorkflows: Array<Record<string, { class_type: string; inputs: Record<string, unknown> }>> = [];
    const freeCalls: unknown[] = [];
    let interruptCalls = 0;
    let uploadCount = 0;
    let holdNextPrompt = false;

    const tools = await resolveMediaBinaries();
    const tmpDir = await makeTempDir('opentv-h3-2k-mock-');
    const realMp4Path = path.join(tmpDir, 'sample-48k.mp4');
    let sampleMp4Bytes = Buffer.from([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
      0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
      0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31,
    ]);
    if (tools.ffmpeg) {
      await exec(tools.ffmpeg, [
        '-y',
        '-f', 'lavfi', '-i', 'color=c=0x224466:s=144x256:r=24:d=1.0',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1.0',
        ...(await videoEncoderArgs(tools.ffmpeg, 144, 256, 24)),
        '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-ac', '2',
        realMp4Path,
      ]);
      sampleMp4Bytes = await readFile(realMp4Path);
    }

    const img1 = makeValidPng(255, 0, 0);
    const img2 = makeValidPng(0, 255, 0);
    const img3 = makeValidPng(0, 0, 255);
    const imgGuide = makeValidPng(255, 255, 0);

    const { baseUrl } = await startMockServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');

      if (req.method === 'GET' && url.pathname === '/system_stats') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          system: { comfyui_version: '0.3.30' },
          devices: [{ name: 'NVIDIA RTX PRO 6000 (96GB G4)', vram_free: 82 * 1024 ** 3 }],
        }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/object_info/SaveVideo') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          SaveVideo: {
            input: {
              required: {
                video: ['VIDEO'],
                filename_prefix: ['STRING'],
                'format.codec': ['COMFY_DYNAMICCOMBO_V3'],
              },
            },
          },
        }));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/free') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          freeCalls.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{}');
        });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/interrupt') {
        interruptCalls += 1;
        req.resume();
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{}');
        });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/upload/image') {
        uploadCount += 1;
        const id = uploadCount;
        req.resume();
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ name: `up_${id}.bin`, subfolder: 'opentv_g4' }));
        });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/prompt') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          submittedWorkflows.push(parsed.prompt);
          const pid = `g4-job-${submittedWorkflows.length}`;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ prompt_id: pid }));
        });
        return;
      }

      if (req.method === 'GET' && url.pathname.startsWith('/history/')) {
        const pid = url.pathname.slice('/history/'.length);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (holdNextPrompt) {
          res.end(JSON.stringify({}));
          return;
        }
        const wf = submittedWorkflows[submittedWorkflows.length - 1];
        const isStill = Boolean(wf?.save_img);
        res.end(JSON.stringify({
          [pid]: {
            status: { status_str: 'success', completed: true },
            outputs: isStill
              ? { save_img: { images: [{ filename: 'still_2k.png', subfolder: 'opentv_2k', type: 'output' }] } }
              : { sv: { videos: [{ filename: 'shot_2k.mp4', subfolder: 'opentv_2k', type: 'output' }] } },
          },
        }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/view') {
        const fname = url.searchParams.get('filename') || '';
        if (fname.endsWith('.png')) {
          res.writeHead(200, { 'Content-Type': 'image/png' });
          res.end(img1);
        } else {
          res.writeHead(200, { 'Content-Type': 'video/mp4' });
          res.end(sampleMp4Bytes);
        }
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });

    const provider = {
      id: 'local-minimax-h3',
      kind: 'local-video' as const,
      name: 'Colab G4 MiniMax H3 (True 2K)',
      enabled: true,
      baseUrl,
      notes: 'engine=comfyui-h3-2k; timeoutSec=300',
    };

    assert.equal(detectLocalVideoEngine(provider), 'comfyui-h3-2k');
    const models = listLocalVideoModels(provider);
    assert.equal(models.length, 3);
    assert.ok(models.find((m) => m.id === 'local/minimax-h3-ref2va')?.supportedModes?.includes('video-extend'));
    assert.ok(models.find((m) => m.id === 'local/minimax-h3-image')?.supportedModes?.includes('upscale'));

    const conn = await testLocalVideoConnection(provider);
    assert.equal(conn.ok, true);
    assert.match(conn.message, /ComfyUI H3 True-2K/);
    assert.match(conn.message, /82\.0 GiB free/);

    // 1. Redline gate blocks pink-elephant prompt BEFORE touching ComfyUI
    await assert.rejects(
      generateLocalVideo({
        baseUrl,
        notes: provider.notes,
        model: 'local/minimax-h3-ref2va',
        prompt: `${CLEAN_H3_PROMPT}\nsubtle film grain`,
        referenceImages: [img1, img2],
        duration: 8,
        aspectRatio: '9:16',
        resolution: '2k',
      }),
      /redline preflight blocked/i,
    );
    assert.equal(submittedWorkflows.length, 0);

    // 2. Multi-ref wf=07 AddGuide with duplicate guide image in ref list -> deduplicated to 3 refs + 1 AddGuide @64
    const resAddGuide = await generateLocalVideo({
      baseUrl,
      notes: provider.notes,
      model: 'local/minimax-h3-ref2va',
      prompt: `[[G4_H3 wf=07 guide_ref=last guide_frame=64 crf=19]]\n${CLEAN_H3_PROMPT}`,
      referenceImages: [img1, img2, img3, imgGuide, imgGuide],
      duration: 8,
      aspectRatio: '9:16',
      resolution: '2k',
      seed: 42,
    });
    assert.equal(resAddGuide.meta?.workflowCode, '07');
    assert.equal(resAddGuide.meta?.frames, 192);
    assert.equal(resAddGuide.meta?.outWidth, 1440);
    assert.equal(resAddGuide.meta?.outHeight, 2560);
    const wf07 = submittedWorkflows[0];
    assert.equal(wf07.cond.class_type, 'MiniMaxH3ReferenceToVideo');
    assert.equal(wf07.cond.inputs.ref_image_size, 'match');
    assert.equal(wf07.cond.inputs.length, 192);
    assert.ok('ref_images.ref_image_0' in wf07.cond.inputs);
    assert.ok('ref_images.ref_image_2' in wf07.cond.inputs);
    assert.ok(!('ref_images.ref_image_3' in wf07.cond.inputs), 'Duplicate AddGuide image must be deduped out of ref_images');
    assert.equal(wf07.add_guide_0.class_type, 'MiniMaxH3AddGuide');
    assert.equal(wf07.add_guide_0.inputs.frame_idx, 64);
    assert.deepEqual(wf07.vis_noise_aug.inputs.conditioning, ['add_guide_0', 0]);
    assert.equal(wf07.vis_noise_aug.inputs.minimax_visual_cond_noise_aug, 0.985);
    assert.equal(wf07.shd_2k.class_type, 'MiniMaxH3FastSuperHDFP32');
    assert.equal(wf07.sv.inputs['format.codec.encoding.crf'], 19);
    assert.equal(freeCalls.length, 0);

    // 3. wf=08 Seamless Video+Audio Extension (stays in 'ref' family -> still 0 /free calls)
    const resExtend = await generateLocalVideo({
      baseUrl,
      notes: provider.notes,
      model: 'local/minimax-h3-ref2va',
      mode: 'video-extend',
      prompt: CLEAN_H3_PROMPT,
      video: sampleMp4Bytes,
      referenceImages: [img1, img2],
      duration: 8,
      aspectRatio: '9:16',
      resolution: '2k',
      extraParams: { h3TailFrames: 22 },
    });
    assert.equal(resExtend.meta?.workflowCode, '08');
    const wf08 = submittedWorkflows[1];
    assert.equal(wf08.tail_slice.class_type, 'MiniMaxH3ClipTailSlice');
    assert.equal(wf08.tail_slice.inputs.tail_frames, 22);
    assert.equal(wf08.add_guide_head.inputs.frame_idx, 0);
    assert.equal(wf08.drop_prefix.class_type, 'MiniMaxH3DropPrefixAV');
    assert.equal(freeCalls.length, 0);

    // 4. Switch to FL2VA (wf=03) -> MUST trigger POST /free once
    const resFl = await generateLocalVideo({
      baseUrl,
      notes: provider.notes,
      model: 'local/minimax-h3-fl2va',
      mode: 'first-last-frame',
      prompt: CLEAN_H3_PROMPT,
      image: img1,
      lastImage: img2,
      duration: 5,
      aspectRatio: '9:16',
      resolution: '2k',
    });
    assert.equal(resFl.meta?.workflowCode, '03');
    assert.equal(resFl.meta?.frames, 124);
    assert.equal(freeCalls.length, 1);

    // 5. FP32 Still SuperHD (wf=09b 3:4 cover 1080x1440) -> zero /free call
    const resStill = await generateLocalImage({
      baseUrl,
      notes: provider.notes,
      model: 'local/minimax-h3-image',
      mode: 'upscale',
      prompt: '',
      referenceImages: [img1],
      aspectRatio: '3:4',
      resolution: '2K',
    });
    assert.equal(resStill.meta?.workflowCode, '09b');
    assert.equal(resStill.meta?.outWidth, 1080);
    assert.equal(resStill.meta?.outHeight, 1440);
    assert.equal(freeCalls.length, 1);

    // 6. AbortSignal triggers POST /interrupt cleanly
    holdNextPrompt = true;
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 120);
    await assert.rejects(
      generateLocalVideo({
        baseUrl,
        notes: provider.notes,
        model: 'local/minimax-h3-ref2va',
        prompt: CLEAN_H3_PROMPT,
        referenceImages: [img1],
        duration: 8,
        aspectRatio: '9:16',
        signal: ac.signal,
      }),
      /cancelled/i,
    );
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(interruptCalls >= 1, 'Aborting comfyui-h3-2k must send POST /interrupt');
  });

  it('allows loopback local openai-compatible image studios to run multi-ref i2i and upscale without Ark naming hacks', () => {
    const localModel = {
      id: 'magpie-gpt-image-2',
      name: 'Magpie GPT Image 2',
      displayName: 'Magpie GPT Image 2',
      providerId: 'local-image-studio',
      providerKind: 'openai-compatible' as const,
      modality: 'image' as const,
      categories: ['TEXT-TO-IMAGE', 'IMAGE-TO-IMAGE', 'UPSCALE'],
      costTier: 'budget-10x' as const,
      supportedModes: ['text-to-image', 'image-to-image', 'upscale'],
      supportsReferenceImages: true,
      capabilities: { maxInputImages: 6, defaultResolution: '2K' },
    };

    const i2iSpec = compatibleImageSpec(
      'local-image-studio',
      'http://127.0.0.1:8199/v1',
      localModel,
      { mode: 'image-to-image', aspectRatio: '9:16', resolution: '2K' },
      3,
    );
    assert.equal(i2iSpec.error, undefined);
    assert.equal(i2iSpec.size, '1440x2560');

    const upscaleSpec = compatibleImageSpec(
      'local-image-studio',
      'http://localhost:8199/v1',
      localModel,
      { mode: 'upscale', aspectRatio: '3:4', resolution: '2K' },
      1,
    );
    assert.equal(upscaleSpec.error, undefined);
    assert.equal(upscaleSpec.size, '1080x1440');

    // Remote non-Ark relay MUST remain rejected
    const remoteSpec = compatibleImageSpec(
      'relay',
      'https://proxy.example/v1',
      localModel,
      { mode: 'image-to-image', aspectRatio: '9:16', resolution: '2K' },
      2,
    );
    assert.match(remoteSpec.error ?? '', /does not support/);
  });

  it('honors consistencyLock.videoImageOrder="refs-after-direct", injectPromptText=false, and writes 48kHz WAV + 10-frame QA sidecars', async () => {
    const tools = await resolveMediaBinaries();
    const root = await makeTempDir('opentv-p1-lock-');
    const store = new ProjectStore(root);
    const { project, canvas } = await store.createProject({ name: 'R03 Lock & QA' });

    const imgShot1 = await store.saveAssetBuffer(project.id, {
      buffer: makeValidPng(200, 30, 30),
      filename: 'shot1.png',
      kind: 'image',
    });
    const imgLead = await store.saveAssetBuffer(project.id, {
      buffer: makeValidPng(30, 200, 30),
      filename: 'lead_m02.png',
      kind: 'image',
    });

    await store.updateProject(project.id, {
      entities: [
        {
          id: 'ent-lead',
          name: '主角男主',
          kind: 'character',
          description: 'Protagonist',
          visualPrompt: '米色无字短袖，黑墨镜',
          refAssetPath: imgLead.relativePath,
        },
      ],
    });
    await store.updateCanvas(project.id, canvas.id, {
      consistencyLock: {
        locked: true,
        characterIds: ['ent-lead'],
        stylePrompt: '中文风格标签不应被注入',
        videoImageOrder: 'refs-after-direct',
        injectPromptText: false,
      },
    });

    const { node: imgNode } = await store.addNode(project.id, canvas.id, {
      type: 'image',
      data: { label: 'Shot1', outputAssets: [imgShot1] },
    });
    const { node: vidNode } = await store.addNode(project.id, canvas.id, {
      type: 'video',
      data: {
        label: 'M01',
        model: 'local/minimax-h3-ref2va',
        providerId: 'local-minimax-h3',
        mode: 'reference-to-video',
        durationSec: 8,
        resolution: '2k',
        aspectRatio: '9:16',
        prompt: CLEAN_H3_PROMPT,
      },
    });
    await store.connectNodes(project.id, canvas.id, {
      source: imgNode.id,
      target: vidNode.id,
      targetHandle: 'ref_image',
    });

    // Generate a real tiny playable MP4 with 48kHz audio so QA sidecar extraction runs for real
    const fakeMp4Path = path.join(root, 'gen-clip.mp4');
    let mp4Buffer = Buffer.from('mp4');
    if (tools.ffmpeg) {
      await exec(tools.ffmpeg, [
        '-y',
        '-f', 'lavfi', '-i', 'color=c=0x115588:s=144x256:r=24:d=1.2',
        '-f', 'lavfi', '-i', 'sine=frequency=520:sample_rate=48000:duration=1.2',
        ...(await videoEncoderArgs(tools.ffmpeg, 144, 256, 24)),
        '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-ac', '2',
        fakeMp4Path,
      ]);
      mp4Buffer = await readFile(fakeMp4Path);
    }

    let capturedRefs: string[] = [];
    let capturedPrompt = '';

    const mockGateway = {
      async generateText() {
        return { text: '', model: 'mock', costUsd: 0 };
      },
      async generateImage() {
        return { outputs: [], model: 'mock', costUsd: 0 };
      },
      async generateAudio() {
        return { outputs: [], model: 'mock', costUsd: 0 };
      },
      async generateVideo(input: { prompt: string; referenceImagePaths?: string[] }) {
        capturedRefs = input.referenceImagePaths ?? [];
        capturedPrompt = input.prompt;
        return {
          outputs: [{ buffer: mp4Buffer, mimeType: 'video/mp4' }],
          model: 'local/minimax-h3-ref2va',
          providerId: 'local-minimax-h3',
          costUsd: 0,
          meta: { workflowCode: '06c', frames: 192, outWidth: 1440, outHeight: 2560 },
        };
      },
    };

    const executor = new WorkflowExecutor(store, mockGateway);
    const res = await executor.runNode(project.id, canvas.id, vidNode.id);

    // Direct Shot 1 must be <Picture 1> (index 0), locked character ref appends AFTER it!
    assert.equal(capturedRefs.length, 2);
    assert.ok(capturedRefs[0].endsWith(path.basename(imgShot1.relativePath)));
    assert.ok(capturedRefs[1].endsWith(path.basename(imgLead.relativePath)));

    // injectPromptText: false must prevent Chinese entity name & style prompt pollution!
    assert.ok(!capturedPrompt.includes('主角男主'));
    assert.ok(!capturedPrompt.includes('中文风格标签'));
    assert.deepEqual(auditH3PromptRedlines(capturedPrompt), []);

    // QA sidecars attached on take
    const take = res.node.data.takeHistory?.at(-1);
    assert.equal(take?.qaAudit?.workflowCode, '06c');
    assert.equal(take?.qaAudit?.frames, 192);
    if (tools.ffmpeg) {
      assert.ok(take?.qaAudit?.audioWavPath, 'Expected 48kHz WAV sidecar');
      assert.ok(take?.qaAudit?.filmstripPath, 'Expected 10-frame QA filmstrip sidecar');
      assert.equal(existsSync(path.join(project.rootDir, take!.qaAudit!.audioWavPath!)), true);
      assert.equal(existsSync(path.join(project.rootDir, take!.qaAudit!.filmstripPath!)), true);
    }
  });

  it('stitches true-2K 48kHz Douyin master: -9.5 LUFS static linear, TP <= -1.0 dBTP, zero setpts frame drop & AIGC metadata passthrough', async () => {
    assert.deepEqual(editorDimensions('9:16', '2k'), { width: 1440, height: 2560 });
    assert.deepEqual(editorDimensions('16:9', '2k'), { width: 2560, height: 1440 });
    assert.deepEqual(editorDimensions('3:4', '2k'), { width: 1080, height: 1440 });

    const tools = await resolveMediaBinaries();
    if (!tools.ffmpeg || !tools.ffprobe) return;

    const dir = await makeTempDir('opentv-douyin-2k-');
    const srcClip = path.join(dir, 'src-h3.mp4');
    const outMaster = path.join(dir, 'douyin-master.mp4');

    // Quiet -22 dBFS 48kHz clip with AIGC metadata tag to test calibration + metadata retention
    await exec(tools.ffmpeg, [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=gray:s=360x640:r=24:d=2.0',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2.0',
      '-af', 'volume=-18dB',
      ...(await videoEncoderArgs(tools.ffmpeg, 360, 640, 24)),
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-ar', '48000', '-ac', '2',
      '-metadata', 'comment=AIGC-GB45438-2025-TEST',
      '-movflags', '+use_metadata_tags',
      srcClip,
    ]);

    const result = await stitchClips({
      clips: [{ path: srcClip, speed: 1.5 }], // speed 1.5 MUST be ignored in douyin-2k-48k (zero setpts!)
      outputPath: outMaster,
      width: 360,
      height: 640,
      fps: 24,
      masteringProfile: 'douyin-2k-48k',
      subtitles: [{ startSec: 0.2, endSec: 1.6, text: '这汤包比航母还大。' }],
      burnSubtitles: true,
      keepClipAudio: true,
    });

    // Zero setpts: duration must stay ~2.0s (NOT compressed to 1.33s!)
    assert.ok(Math.abs(result.durationSec - 2.0) < 0.15, `Expected ~2.0s (zero setpts), got ${result.durationSec}`);
    assert.equal(result.audioSampleRate, 48000);
    assert.ok(
      typeof result.integratedLufs === 'number' && Math.abs(result.integratedLufs - -9.5) <= 0.5,
      `Expected -9.5 ± 0.5 LUFS, got ${result.integratedLufs}`,
    );
    assert.ok(
      typeof result.truePeakDbtp === 'number' && result.truePeakDbtp <= -1.0,
      `Expected TP <= -1.0 dBTP, got ${result.truePeakDbtp}`,
    );

    // Verify ffprobe stream sample rate + container metadata passthrough
    const { stdout: probeJson } = await exec(tools.ffprobe, [
      '-v', 'error', '-show_format', '-show_streams', '-of', 'json', outMaster,
    ]);
    const probed = JSON.parse(probeJson) as {
      format?: { tags?: Record<string, string> };
      streams?: Array<{ codec_type?: string; sample_rate?: string }>;
    };
    const audioStream = probed.streams?.find((s) => s.codec_type === 'audio');
    assert.equal(audioStream?.sample_rate, '48000');
    assert.equal(probed.format?.tags?.comment, 'AIGC-GB45438-2025-TEST');
  });

  it('ProviderService allows multi-ref local-video generation when engine=comfyui-h3-2k', async () => {
    const dir = await makeTempDir('opentv-service-h3-');
    const cfgPath = path.join(dir, 'config.json');
    let submittedCount = 0;

    const { baseUrl } = await startMockServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/object_info/SaveVideo') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
        return;
      }
      if (req.method === 'POST' && url.pathname === '/upload/image') {
        req.resume();
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ name: `ref_${Date.now()}.png`, subfolder: 'opentv_g4' }));
        });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/prompt') {
        submittedCount += 1;
        req.resume();
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ prompt_id: 'svc-job-1' }));
        });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/history/svc-job-1') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          'svc-job-1': {
            status: { status_str: 'success', completed: true },
            outputs: { sv: { videos: [{ filename: 'ok.mp4', subfolder: '', type: 'output' }] } },
          },
        }));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/view') {
        res.writeHead(200, { 'Content-Type': 'video/mp4' });
        res.end(Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const service = new ProviderService(cfgPath);
    await service.upsertProvider({ id: 'opendesign-account', enabled: false });
    await service.upsertProvider({
      id: 'local-minimax-h3',
      kind: 'local-video',
      name: 'Colab G4 H3 True-2K',
      enabled: true,
      baseUrl,
      notes: 'engine=comfyui-h3-2k',
      defaultVideoModel: 'local/minimax-h3-ref2va',
    });

    const res = await service.generateVideo({
      providerId: 'local-minimax-h3',
      model: 'local/minimax-h3-ref2va',
      mode: 'reference-to-video',
      prompt: CLEAN_H3_PROMPT,
      referenceImages: [
        makeValidPng(10, 20, 30),
        makeValidPng(40, 50, 60),
        makeValidPng(70, 80, 90),
      ],
      duration: 8,
      aspectRatio: '9:16',
      resolution: '2k',
    });

    assert.equal(submittedCount, 1);
    assert.equal(res.estimatedCostUsd, 0);
    assert.equal(res.meta?.workflowCode, '06c');
    assert.equal(res.meta?.frames, 192);
    assert.equal(res.outputs.length, 1);
  });
});
