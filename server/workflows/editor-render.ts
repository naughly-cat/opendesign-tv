import type { AspectRatio, CanvasNodeData } from '../../shared/types.ts';

export function editorDimensions(
  aspectRatio: AspectRatio,
  resolution: string,
  masteringProfile?: CanvasNodeData['masteringProfile'],
): { width: number; height: number } {
  const resLower = resolution.trim().toLowerCase();
  const is2k = resLower === '2k' || resLower === '4k';
  const is1080 = resLower === '1080p';
  switch (aspectRatio) {
    case '16:9':
      return is2k
        ? { width: 2560, height: 1440 }
        : is1080
          ? { width: 1920, height: 1080 }
          : { width: 1280, height: 720 };
    case '1:1':
      return is2k && masteringProfile === 'douyin-2k-48k'
        ? { width: 2048, height: 2048 }
        : is2k || is1080
          ? { width: 1080, height: 1080 }
          : { width: 720, height: 720 };
    case '4:3':
      return is2k || is1080 ? { width: 1440, height: 1080 } : { width: 960, height: 720 };
    case '3:4':
      return is2k || is1080 ? { width: 1080, height: 1440 } : { width: 720, height: 960 };
    case '9:16':
    case 'auto':
    default:
      return is2k
        ? { width: 1440, height: 2560 }
        : is1080
          ? { width: 1080, height: 1920 }
          : { width: 720, height: 1280 };
  }
}

/** A node run and a card re-stitch render the same canvas settings. */
export function editorRenderSettings(data: CanvasNodeData, projectAspect: AspectRatio) {
  const aspectRatio = data.aspectRatio ?? projectAspect;
  const effectiveRes =
    data.resolution ?? (data.masteringProfile === 'douyin-2k-48k' ? '2k' : '1080p');
  const dims = editorDimensions(aspectRatio, effectiveRes, data.masteringProfile);
  return {
    aspectRatio,
    width: data.width ?? dims.width,
    height: data.height ?? dims.height,
    fps: data.fps ?? 24,
    masteringProfile: data.masteringProfile,
  };
}
