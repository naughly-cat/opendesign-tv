import {
  computeH3SuperHdDimensions,
  durationSecToH3Frames,
  snapH3FramesTo17k5,
  type H3WorkflowCode,
} from '../../shared/h3-2k.ts';

/** Official Comfy-Org MiniMax-H3 int8_convrot weights pinned on single 96GB Colab G4 VRAM. */
export const H3_MODEL_REF2VA = 'minimax_h3_ref2va_int8_convrot.safetensors';
export const H3_MODEL_FL2VA = 'minimax_h3_fl2va_int8_convrot.safetensors';
export const H3_MODEL_CLIP = 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors';
export const H3_MODEL_VAE_VID = 'minimax_h3_video_vae_fp16.safetensors';
export const H3_MODEL_VAE_AUD = 'minimax_h3_audio_vae_fp32.safetensors';
export const H3_MODEL_SR_2K = '4xNomos2_realplksr_dysample.safetensors';

export type H3UnetFamily = 'ref' | 'fl';

export interface ComfyNodeGraph {
  [nodeId: string]: {
    class_type: string;
    inputs: Record<string, unknown>;
    _meta?: { title: string };
  };
}

export interface H3SaveVideoSchemaInfo {
  SaveVideo?: {
    input?: {
      required?: Record<string, unknown>;
      optional?: Record<string, unknown>;
    };
  };
}

export function buildH3SaveVideoNode(
  filenamePrefix: string,
  crf = 19,
  objInfo?: H3SaveVideoSchemaInfo | null,
): ComfyNodeGraph[string] {
  const inputs: Record<string, unknown> = {
    video: ['cv', 0],
    filename_prefix: filenamePrefix,
  };
  const svSpec = objInfo?.SaveVideo?.input;
  const svAll = { ...(svSpec?.required ?? {}), ...(svSpec?.optional ?? {}) };
  const hasDynamicCombo =
    !objInfo ||
    !svSpec ||
    'format.codec' in svAll ||
    JSON.stringify(svSpec).includes('COMFY_DYNAMICCOMBO_V3');

  if (hasDynamicCombo) {
    inputs.format = 'mp4';
    inputs['format.codec'] = 'h264';
    inputs['format.codec.encoding'] = 're-encode';
    inputs['format.codec.encoding.crf'] = Number(crf);
  } else {
    if ('format' in svAll) inputs.format = 'mp4';
    if ('codec' in svAll) inputs.codec = 'h264';
  }

  return {
    class_type: 'SaveVideo',
    inputs,
    _meta: { title: 'Save 2K MP4 (H.264)' },
  };
}

interface CommonBaseParams {
  unetName: string;
  prompt: string;
  steps: number;
  seed: number;
  samplerName?: string;
  scheduler?: string;
  ditWidth: number;
  ditHeight: number;
  outWidth: number;
  outHeight: number;
  visualCondNoiseAug?: number | null;
}

function buildCommonBaseNodes(params: CommonBaseParams): ComfyNodeGraph {
  const wf: ComfyNodeGraph = {
    '19': {
      class_type: 'PrimitiveString',
      inputs: { value: params.prompt },
      _meta: { title: 'Prompt' },
    },
    dit_w: {
      class_type: 'PrimitiveInt',
      inputs: { value: params.ditWidth },
      _meta: { title: `H3 Native DiT Width (${params.ditWidth})` },
    },
    dit_h: {
      class_type: 'PrimitiveInt',
      inputs: { value: params.ditHeight },
      _meta: { title: `H3 Native DiT Height (${params.ditHeight})` },
    },
    out_2k_w: {
      class_type: 'PrimitiveInt',
      inputs: { value: params.outWidth },
      _meta: { title: `SuperHD Output Width (${params.outWidth})` },
    },
    out_2k_h: {
      class_type: 'PrimitiveInt',
      inputs: { value: params.outHeight },
      _meta: { title: `SuperHD Output Height (${params.outHeight})` },
    },
    vae_vid: {
      class_type: 'VAELoader',
      inputs: { vae_name: H3_MODEL_VAE_VID },
      _meta: { title: 'H3 Video VAE (FP16)' },
    },
    vae_aud: {
      class_type: 'VAELoader',
      inputs: { vae_name: H3_MODEL_VAE_AUD },
      _meta: { title: 'H3 Audio VAE (FP32)' },
    },
    clip: {
      class_type: 'CLIPLoader',
      inputs: { clip_name: H3_MODEL_CLIP, type: 'minimax', device: 'default' },
      _meta: { title: 'Qwen3-VL 32B Encoder' },
    },
    unet: {
      class_type: 'UNETLoader',
      inputs: { unet_name: params.unetName, weight_dtype: 'default' },
      _meta: { title: `H3 UNet (${params.unetName})` },
    },
    noise: {
      class_type: 'RandomNoise',
      inputs: { noise_seed: Math.trunc(params.seed) },
      _meta: { title: 'Seed' },
    },
    ksampler: {
      class_type: 'KSamplerSelect',
      inputs: { sampler_name: params.samplerName ?? 'res_multistep' },
      _meta: { title: 'Sampler' },
    },
    sigma_shift: {
      class_type: 'MiniMaxH3SigmaShift',
      inputs: { model: ['unet', 0], shift_video: 12.0, shift_audio: 3.0 },
      _meta: { title: 'H3 SigmaShift (12/3)' },
    },
  };

  const modelRef: [string, number] = ['sigma_shift', 0];
  let condRef: [string, number] = ['cond', 0];

  const noiseAug = params.visualCondNoiseAug === undefined ? 0.985 : params.visualCondNoiseAug;
  if (noiseAug !== null) {
    wf.vis_noise_aug = {
      class_type: 'MiniMaxH3VisualCondNoiseAug',
      inputs: {
        conditioning: ['cond', 0],
        minimax_visual_cond_noise_aug: Number(noiseAug),
      },
      _meta: { title: `Anti-Grain VisualCondNoiseAug (${noiseAug})` },
    };
    condRef = ['vis_noise_aug', 0];
  }

  wf.sched = {
    class_type: 'BasicScheduler',
    inputs: {
      scheduler: params.scheduler ?? 'simple',
      steps: Math.trunc(params.steps),
      denoise: 1.0,
      model: modelRef,
    },
    _meta: { title: `Scheduler (${params.steps} steps)` },
  };
  wf.guider = {
    class_type: 'BasicGuider',
    inputs: { model: modelRef, conditioning: condRef },
    _meta: { title: 'BasicGuider' },
  };
  wf.sampler = {
    class_type: 'SamplerCustomAdvanced',
    inputs: {
      noise: ['noise', 0],
      guider: ['guider', 0],
      sampler: ['ksampler', 0],
      sigmas: ['sched', 0],
      latent_image: ['cond', 1],
    },
    _meta: { title: 'SamplerCustomAdvanced' },
  };

  return wf;
}

function attach2kSuperHdAndSave(
  wf: ComfyNodeGraph,
  audioRef: [string, number],
  filenamePrefix: string,
  crf: number,
  objInfo?: H3SaveVideoSchemaInfo | null,
  videoRef: [string, number] = ['decode_vid', 0],
): void {
  wf.shd_2k = {
    class_type: 'MiniMaxH3FastSuperHDFP32',
    inputs: {
      image: videoRef,
      model_name: H3_MODEL_SR_2K,
      width: ['out_2k_w', 0],
      height: ['out_2k_h', 0],
    },
    _meta: { title: 'FP32 Neural SuperHD -> True 2K' },
  };
  wf.cv = {
    class_type: 'CreateVideo',
    inputs: { images: ['shd_2k', 0], audio: audioRef, fps: 24.0 },
    _meta: { title: 'Create 24fps 2K Video+Audio' },
  };
  wf.sv = buildH3SaveVideoNode(filenamePrefix, crf, objInfo);
}

export interface H3WorkflowBuildOptions {
  workflowCode: H3WorkflowCode;
  modelId: string;
  prompt: string;
  durationSec?: number;
  framesOverride?: number;
  aspectRatio?: string;
  resolution?: string;
  outWidthOverride?: number;
  outHeightOverride?: number;
  steps?: number;
  seed: number;
  crf?: number;
  useContextWindows?: boolean;
  blockId?: string;
  firstFrameName?: string;
  lastFrameName?: string;
  refImageNames: string[];
  guideImageName?: string;
  guideFrameIdx?: number;
  prevVideoName?: string;
  tailFrames?: number;
  dropPrefix?: boolean;
  objInfo?: H3SaveVideoSchemaInfo | null;
}

export interface BuiltH3Workflow {
  workflow: ComfyNodeGraph;
  resolvedWorkflowCode: Exclude<H3WorkflowCode, 'auto'>;
  family: H3UnetFamily;
  frames: number;
  durationSec: number;
  ditWidth: number;
  ditHeight: number;
  outWidth: number;
  outHeight: number;
}

export function resolveH3WorkflowCode(opts: {
  requested: H3WorkflowCode;
  modelId: string;
  frames: number;
  hasPrevVideo: boolean;
  hasGuide: boolean;
  hasFirstFrame: boolean;
  refCount: number;
}): Exclude<H3WorkflowCode, 'auto'> {
  if (opts.requested !== 'auto') return opts.requested;
  if (opts.hasPrevVideo) return '08';
  if (opts.hasGuide) return '07';
  const modelLower = opts.modelId.toLowerCase();
  if ((modelLower.includes('fl2va') || opts.hasFirstFrame) && opts.refCount === 0) {
    return opts.frames > 400 ? '05' : '03';
  }
  if (opts.frames <= 141) return '01';
  if (opts.frames <= 209) return '06c';
  if (opts.frames <= 260) return '06b';
  return '06';
}

export function buildH3True2kWorkflow(opts: H3WorkflowBuildOptions): BuiltH3Workflow {
  const steps = Math.max(1, Math.min(50, Math.round(opts.steps ?? 20)));
  const crf = Number.isFinite(opts.crf) ? Math.max(10, Math.min(32, opts.crf!)) : 19.0;
  const allowLong30s = opts.workflowCode === '05';
  const frames =
    opts.framesOverride && opts.framesOverride > 0
      ? snapH3FramesTo17k5(opts.framesOverride, allowLong30s)
      : durationSecToH3Frames(opts.durationSec, allowLong30s);

  const dims = computeH3SuperHdDimensions(opts.aspectRatio, opts.resolution);
  const outWidth = opts.outWidthOverride && opts.outWidthOverride > 0 ? Math.round(opts.outWidthOverride) : dims.outWidth;
  const outHeight = opts.outHeightOverride && opts.outHeightOverride > 0 ? Math.round(opts.outHeightOverride) : dims.outHeight;

  const resolvedCode = resolveH3WorkflowCode({
    requested: opts.workflowCode,
    modelId: opts.modelId,
    frames,
    hasPrevVideo: Boolean(opts.prevVideoName),
    hasGuide: Boolean(opts.guideImageName),
    hasFirstFrame: Boolean(opts.firstFrameName),
    refCount: opts.refImageNames.length,
  });

  const safeBlock = (opts.blockId || `shot_${Date.now()}`).replace(/[^A-Za-z0-9_-]/g, '');
  const filenamePrefix = `opentv_2k/${safeBlock || 'h3_2k'}`;

  // ---- FL2VA / I2VA family (wf=03 & wf=05) ----
  if (resolvedCode === '03' || resolvedCode === '05') {
    const firstImg = opts.firstFrameName || opts.refImageNames[0];
    if (!firstImg) {
      throw new Error(`H3 workflow ${resolvedCode} (FL2VA) requires a first frame or reference image.`);
    }
    const wf = buildCommonBaseNodes({
      unetName: H3_MODEL_FL2VA,
      prompt: opts.prompt,
      steps,
      seed: opts.seed,
      scheduler: 'beta',
      ditWidth: dims.ditWidth,
      ditHeight: dims.ditHeight,
      outWidth,
      outHeight,
    });

    if (resolvedCode === '05' || opts.useContextWindows) {
      wf.ctx_win = {
        class_type: 'MiniMaxH3ContextWindows',
        inputs: {
          model: ['sigma_shift', 0],
          context_length: 158,
          context_overlap: 39,
          fuse_method: 'pyramid',
          sequential_steps: Math.max(1, Math.round(steps * 0.65)),
          carry_frames: 5,
          freenoise: false,
          split_conds_to_windows: false,
        },
        _meta: { title: 'MiniMaxH3ContextWindows' },
      };
      wf.sched.inputs.model = ['ctx_win', 0];
      wf.guider.inputs.model = ['ctx_win', 0];
    }

    wf['101'] = {
      class_type: 'LoadImage',
      inputs: { image: firstImg },
      _meta: { title: 'First Frame (<Picture 1>)' },
    };
    wf.ks0 = {
      class_type: 'ImageScale',
      inputs: {
        image: ['101', 0],
        upscale_method: 'lanczos',
        width: ['dit_w', 0],
        height: ['dit_h', 0],
        crop: 'center',
      },
      _meta: { title: 'Align First Frame to Native DiT Size' },
    };

    const condInputs: Record<string, unknown> = {
      clip: ['clip', 0],
      vae: ['vae_vid', 0],
      prompt: ['19', 0],
      width: ['dit_w', 0],
      height: ['dit_h', 0],
      length: frames,
      first_frame: ['ks0', 0],
    };

    if (resolvedCode === '03' && opts.lastFrameName) {
      wf['102'] = {
        class_type: 'LoadImage',
        inputs: { image: opts.lastFrameName },
        _meta: { title: 'Last Frame (<Picture 2>)' },
      };
      wf.ks1 = {
        class_type: 'ImageScale',
        inputs: {
          image: ['102', 0],
          upscale_method: 'lanczos',
          width: ['dit_w', 0],
          height: ['dit_h', 0],
          crop: 'center',
        },
        _meta: { title: 'Align Last Frame to Native DiT Size' },
      };
      condInputs.last_frame = ['ks1', 0];
    }

    wf.cond = {
      class_type: 'MiniMaxH3ImageToVideo',
      inputs: condInputs,
      _meta: { title: `MiniMax H3 FL2VA (${frames}f)` },
    };
    wf.decode_vid = {
      class_type: 'VAEDecode',
      inputs: { samples: ['sampler', 0], vae: ['vae_vid', 0] },
    };
    wf.decode_aud = {
      class_type: 'VAEDecodeAudio',
      inputs: { samples: ['sampler', 0], vae: ['vae_aud', 0] },
    };
    attach2kSuperHdAndSave(wf, ['decode_aud', 0], filenamePrefix, crf, opts.objInfo);

    return {
      workflow: wf,
      resolvedWorkflowCode: resolvedCode,
      family: 'fl',
      frames,
      durationSec: Number((frames / 24).toFixed(3)),
      ditWidth: dims.ditWidth,
      ditHeight: dims.ditHeight,
      outWidth,
      outHeight,
    };
  }

  // ---- Ref2VA family (01 / 06 / 06b / 06c / 07 AddGuide / 08 Extend) ----
  const wf = buildCommonBaseNodes({
    unetName: H3_MODEL_REF2VA,
    prompt: opts.prompt,
    steps,
    seed: opts.seed,
    scheduler: 'simple',
    ditWidth: dims.ditWidth,
    ditHeight: dims.ditHeight,
    outWidth,
    outHeight,
  });

  if (opts.useContextWindows) {
    wf.ctx_win = {
      class_type: 'MiniMaxH3ContextWindows',
      inputs: {
        model: ['sigma_shift', 0],
        context_length: 158,
        context_overlap: 39,
        fuse_method: 'pyramid',
        sequential_steps: Math.max(1, Math.round(steps * 0.65)),
        carry_frames: 5,
        freenoise: false,
        split_conds_to_windows: false,
      },
      _meta: { title: 'MiniMaxH3ContextWindows (OOM Guard)' },
    };
    wf.sched.inputs.model = ['ctx_win', 0];
    wf.guider.inputs.model = ['ctx_win', 0];
  }

  // ---- wf=08 Seamless Video+Audio Extension ----
  if (resolvedCode === '08') {
    if (!opts.prevVideoName) {
      throw new Error('H3 workflow 08 (Video Extend) requires a connected source video or prev_video directive.');
    }
    const tailFrames = snapH3FramesTo17k5(opts.tailFrames ?? 22, false);
    const clampedTail = [5, 22, 39].includes(opts.tailFrames ?? 22) ? (opts.tailFrames ?? 22) : Math.min(39, tailFrames);
    const dropPrefix = opts.dropPrefix !== false;

    wf['201'] = {
      class_type: 'LoadVideo',
      inputs: { file: opts.prevVideoName },
      _meta: { title: 'Previous Video MP4' },
    };
    wf.vcomp = {
      class_type: 'GetVideoComponents',
      inputs: { video: ['201', 0] },
    };
    wf.tail_slice = {
      class_type: 'MiniMaxH3ClipTailSlice',
      inputs: {
        images: ['vcomp', 0],
        audio: ['vcomp', 1],
        tail_frames: clampedTail,
        fps: ['vcomp', 2],
      },
      _meta: { title: `Slice Tail ${clampedTail}f Video+Audio` },
    };

    const refSlots: Record<string, [string, number]> = {};
    for (let i = 0; i < Math.min(3, opts.refImageNames.length); i++) {
      const nid = String(101 + i);
      wf[nid] = {
        class_type: 'LoadImage',
        inputs: { image: opts.refImageNames[i] },
        _meta: { title: `Identity Ref ${i + 1} (<Picture ${i + 1}>)` },
      };
      refSlots[`ref_images.ref_image_${i}`] = [nid, 0];
    }

    wf.cond = {
      class_type: 'MiniMaxH3ReferenceToVideo',
      inputs: {
        prompt: ['19', 0],
        width: ['dit_w', 0],
        height: ['dit_h', 0],
        length: frames,
        ref_image_size: 'match',
        clip: ['clip', 0],
        vae: ['vae_vid', 0],
        audio_vae: ['vae_aud', 0],
        ...refSlots,
      },
      _meta: { title: `MiniMax H3 Video Extend (${frames}f)` },
    };
    wf.tail_scl = {
      class_type: 'ImageScale',
      inputs: {
        image: ['tail_slice', 0],
        upscale_method: 'lanczos',
        width: ['dit_w', 0],
        height: ['dit_h', 0],
        crop: 'center',
      },
    };
    wf.add_guide_head = {
      class_type: 'MiniMaxH3AddGuide',
      inputs: {
        positive: ['cond', 0],
        vae: ['vae_vid', 0],
        audio_vae: ['vae_aud', 0],
        latent: ['cond', 1],
        image: ['tail_scl', 0],
        audio: ['tail_slice', 1],
        frame_idx: 0,
      },
    };
    if (wf.vis_noise_aug) {
      wf.vis_noise_aug.inputs.conditioning = ['add_guide_head', 0];
    } else {
      wf.guider.inputs.conditioning = ['add_guide_head', 0];
    }

    wf.decode_vid = {
      class_type: 'VAEDecode',
      inputs: { samples: ['sampler', 0], vae: ['vae_vid', 0] },
    };
    wf.decode_aud = {
      class_type: 'VAEDecodeAudio',
      inputs: { samples: ['sampler', 0], vae: ['vae_aud', 0] },
    };
    wf.drop_prefix = {
      class_type: 'MiniMaxH3DropPrefixAV',
      inputs: {
        images: ['decode_vid', 0],
        audio: ['decode_aud', 0],
        drop_frames: ['tail_slice', 2],
        fps: 24.0,
        enabled: dropPrefix,
      },
    };
    attach2kSuperHdAndSave(wf, ['drop_prefix', 1], filenamePrefix, crf, opts.objInfo, ['drop_prefix', 0]);

    return {
      workflow: wf,
      resolvedWorkflowCode: '08',
      family: 'ref',
      frames,
      durationSec: Number((frames / 24).toFixed(3)),
      ditWidth: dims.ditWidth,
      ditHeight: dims.ditHeight,
      outWidth,
      outHeight,
    };
  }

  // ---- Standard Ref2VA (01 / 06 / 06b / 06c) and Timed AddGuide (07) ----
  const cappedRefs = opts.refImageNames.slice(0, 4);
  const refSlots: Record<string, [string, number]> = {};
  for (let i = 0; i < cappedRefs.length; i++) {
    const nid = String(101 + i);
    wf[nid] = {
      class_type: 'LoadImage',
      inputs: { image: cappedRefs[i] },
      _meta: { title: `Ref Image ${i + 1} (<Picture ${i + 1}>)` },
    };
    refSlots[`ref_images.ref_image_${i}`] = [nid, 0];
  }

  wf.cond = {
    class_type: 'MiniMaxH3ReferenceToVideo',
    inputs: {
      prompt: ['19', 0],
      width: ['dit_w', 0],
      height: ['dit_h', 0],
      length: frames,
      ref_image_size: 'match',
      clip: ['clip', 0],
      vae: ['vae_vid', 0],
      audio_vae: ['vae_aud', 0],
      ...refSlots,
    },
    _meta: { title: `MiniMax H3 Ref2VA wf=${resolvedCode} (${frames}f)` },
  };

  if (resolvedCode === '07') {
    if (!opts.guideImageName) {
      throw new Error('H3 workflow 07 (AddGuide) requires a guide image.');
    }
    const frameIdx = Number.isFinite(opts.guideFrameIdx) ? Math.trunc(opts.guideFrameIdx!) : -1;
    wf['105'] = {
      class_type: 'LoadImage',
      inputs: { image: opts.guideImageName },
      _meta: { title: `AddGuide Anchor (frame_idx=${frameIdx})` },
    };
    wf.gscl_0 = {
      class_type: 'ImageScale',
      inputs: {
        image: ['105', 0],
        upscale_method: 'lanczos',
        width: ['dit_w', 0],
        height: ['dit_h', 0],
        crop: 'center',
      },
      _meta: { title: 'Align AddGuide Frame to DiT Size' },
    };
    wf.add_guide_0 = {
      class_type: 'MiniMaxH3AddGuide',
      inputs: {
        positive: ['cond', 0],
        vae: ['vae_vid', 0],
        latent: ['cond', 1],
        image: ['gscl_0', 0],
        frame_idx: frameIdx,
      },
      _meta: { title: `MiniMaxH3AddGuide @${frameIdx}` },
    };
    if (wf.vis_noise_aug) {
      wf.vis_noise_aug.inputs.conditioning = ['add_guide_0', 0];
    } else {
      wf.guider.inputs.conditioning = ['add_guide_0', 0];
    }
  }

  wf.decode_vid = {
    class_type: 'VAEDecode',
    inputs: { samples: ['sampler', 0], vae: ['vae_vid', 0] },
  };
  wf.decode_aud = {
    class_type: 'VAEDecodeAudio',
    inputs: { samples: ['sampler', 0], vae: ['vae_aud', 0] },
  };
  attach2kSuperHdAndSave(wf, ['decode_aud', 0], filenamePrefix, crf, opts.objInfo);

  return {
    workflow: wf,
    resolvedWorkflowCode: resolvedCode,
    family: 'ref',
    frames,
    durationSec: Number((frames / 24).toFixed(3)),
    ditWidth: dims.ditWidth,
    ditHeight: dims.ditHeight,
    outWidth,
    outHeight,
  };
}

/**
 * Zero-VRAM-eviction FP32 4x neural super-resolution (`4xNomos2_realplksr_dysample`)
 * for 9:16 2K stills (1440x2560) and 3:4 covers (1080x1440) without unloading pinned H3 weights.
 */
export function buildH3Wf09StillSuperHd2k(opts: {
  imageName: string;
  aspectRatio?: string;
  resolution?: string;
  filenamePrefix?: string;
}): { workflow: ComfyNodeGraph; outWidth: number; outHeight: number } {
  const { outWidth, outHeight } = computeH3SuperHdDimensions(opts.aspectRatio, opts.resolution ?? '2k');
  const prefix = opts.filenamePrefix || 'opentv_2k/still_fp32';
  return {
    outWidth,
    outHeight,
    workflow: {
      '101': {
        class_type: 'LoadImage',
        inputs: { image: opts.imageName },
        _meta: { title: 'Source Still Image' },
      },
      out_2k_w: {
        class_type: 'PrimitiveInt',
        inputs: { value: outWidth },
        _meta: { title: `Output Width (${outWidth})` },
      },
      out_2k_h: {
        class_type: 'PrimitiveInt',
        inputs: { value: outHeight },
        _meta: { title: `Output Height (${outHeight})` },
      },
      shd_2k: {
        class_type: 'MiniMaxH3FastSuperHDFP32',
        inputs: {
          image: ['101', 0],
          model_name: H3_MODEL_SR_2K,
          width: ['out_2k_w', 0],
          height: ['out_2k_h', 0],
        },
        _meta: { title: `FP32 Neural SuperHD -> ${outWidth}x${outHeight}` },
      },
      save_img: {
        class_type: 'SaveImage',
        inputs: {
          images: ['shd_2k', 0],
          filename_prefix: prefix,
        },
        _meta: { title: `Save Lossless PNG (${outWidth}x${outHeight})` },
      },
    },
  };
}
