import React, { useMemo, useState } from 'react';
import RiAlertLine from 'open-design-ui/icons/alert-line';
import RiInformationLine from 'open-design-ui/icons/information-line';
import RiShieldCheckLine from 'open-design-ui/icons/shield-check-line';
import { Button } from 'open-design-ui/button';
import { cn } from 'open-design-ui/cn';
import { Slider } from 'open-design-ui/slider';
import {
  auditH3PromptRedlines,
  durationSecToH3Frames,
  isLocalH3ModelId,
  type H3WorkflowCode,
} from '@shared/h3-2k';
import { getModelPresentation } from '@shared/model-presentation';
import type { AspectRatio, CanvasNode, ModelDescriptor, NodeTake } from '@shared/types';
import { api } from '@/api/client';
import { RatioGlyph } from './RatioGlyph';

const H3_WF_OPTIONS: ReadonlyArray<{ code: H3WorkflowCode; labelZh: string; labelEn: string }> = [
  { code: 'auto', labelZh: '自动', labelEn: 'Auto' },
  { code: '06c', labelZh: '06c 8s', labelEn: '06c 8s' },
  { code: '06b', labelZh: '06b 10s', labelEn: '06b 10s' },
  { code: '06', labelZh: '06 15s', labelEn: '06 15s' },
  { code: '07', labelZh: '07 锚点', labelEn: '07 Guide' },
  { code: '08', labelZh: '08 续拍', labelEn: '08 Extend' },
  { code: '03', labelZh: '03 首尾帧', labelEn: '03 FL2VA' },
];

const IMAGE_RATIO_ORDER: ReadonlyArray<string> = [
  '1:1',
  '9:16',
  '16:9',
  '3:4',
  '4:3',
  '3:2',
  '2:3',
  '21:9',
  'auto',
];

const VIDEO_RATIO_ORDER: ReadonlyArray<string> = [
  'auto',
  '21:9',
  '16:9',
  '9:16',
  '4:3',
  '1:1',
  '3:4',
];

function buildRatioChoices(allowed: string[], preferredOrder: ReadonlyArray<string>): string[] {
  const unique = Array.from(new Set(allowed));
  const ordered = preferredOrder.filter((r) => unique.includes(r));
  const rest = unique.filter((r) => !preferredOrder.includes(r));
  return [...ordered, ...rest];
}

function durationTicks(allowed: number[]): number[] {
  if (allowed.length <= 5) return allowed;
  const min = allowed[0]!;
  const max = allowed[allowed.length - 1]!;
  const step = max - min > 20 ? 10 : 5;
  const ticks = [min];
  for (const val of allowed) {
    if (val > min && val < max && val % step === 0 && val - ticks[ticks.length - 1]! >= 3 && max - val >= 3) {
      ticks.push(val);
    }
  }
  ticks.push(max);
  return ticks;
}

interface SharedSpecProps {
  isZh: boolean;
  node: CanvasNode;
  effectiveModel?: ModelDescriptor;
  takes: NodeTake[];
  currentTake: number;
  cost?: number;
  isRunning: boolean;
  onSelectTake: (index: number) => void;
  allowedAspectRatios: string[];
  aspectLock?: { reason?: string; hint: string } | null;
  allowedResolutions: string[];
  scaleOptions?: number[] | null;
  invalidUpscale: boolean;
  upscaleWarning?: string;
  upscaler?: ModelDescriptor;
  takeSpecsContent?: React.ReactNode;
  onUpdateNode: (patch: Partial<CanvasNode['data']>) => void;
  onSelectAspectRatio: (ar: AspectRatio) => void;
}

export interface VideoSpecPopoverProps extends SharedSpecProps {
  allowedDurations: number[];
  projectId?: string;
}

export const VideoSpecPopoverContent: React.FC<VideoSpecPopoverProps> = ({
  isZh,
  node,
  effectiveModel,
  takes,
  currentTake,
  cost,
  isRunning,
  onSelectTake,
  allowedAspectRatios,
  aspectLock,
  allowedResolutions,
  scaleOptions,
  invalidUpscale,
  upscaleWarning,
  upscaler,
  takeSpecsContent,
  allowedDurations,
  projectId,
  onUpdateNode,
  onSelectAspectRatio,
}) => {
  const [durPreview, setDurPreview] = useState<number | null>(null);
  const ratioChoices = useMemo(
    () => buildRatioChoices(allowedAspectRatios, VIDEO_RATIO_ORDER),
    [allowedAspectRatios],
  );
  const resChoices = (scaleOptions ?? allowedResolutions) as Array<string | number>;
  const currentRes = (node.data.resolution ?? upscaler?.capabilities?.defaultResolution ?? allowedResolutions[0] ?? '720p')
    .trim()
    .toLowerCase();
  const minDur = allowedDurations[0] ?? 5;
  const maxDur = allowedDurations[allowedDurations.length - 1] ?? 10;
  const activeDur = durPreview ?? node.data.durationSec ?? effectiveModel?.capabilities?.defaultDuration ?? minDur;
  const isContiguousRange =
    allowedDurations.length > 8 &&
    allowedDurations.every((val, idx) => idx === 0 || val === allowedDurations[idx - 1]! + 1);
  const ticks = useMemo(() => durationTicks(allowedDurations), [allowedDurations]);

  const audioCap = effectiveModel ? getModelPresentation(effectiveModel).audioCapability : 'toggle';
  const effectiveAudioOn = audioCap === 'always-on' ? true : audioCap === 'unsupported' ? false : Boolean(node.data.generateAudio);
  const batchCount = Math.max(1, Math.min(4, Math.round(node.data.batchCount ?? 1)));
  const isLocalH3 =
    effectiveModel?.providerKind === 'local-video' ||
    isLocalH3ModelId(effectiveModel?.id ?? node.data.model);
  const activeH3Wf: H3WorkflowCode = node.data.h3Workflow ?? 'auto';
  const h3SnappedFrames = useMemo(
    () =>
      node.data.h3Frames && node.data.h3Frames > 0
        ? node.data.h3Frames
        : durationSecToH3Frames(activeDur, activeH3Wf === '05'),
    [node.data.h3Frames, activeDur, activeH3Wf],
  );
  const h3RedlineIssues = useMemo(
    () => (isLocalH3 && node.data.prompt?.trim() ? auditH3PromptRedlines(node.data.prompt) : []),
    [isLocalH3, node.data.prompt],
  );
  const activeQaAudit = takes[currentTake]?.qaAudit;

  return (
    <div className="otv-spec-panel">
      {takes.length > 1 && (
        <div className="otv-spec-inline-row">
          <span className="otv-spec-label">{isZh ? '生成版本' : 'Takes'}</span>
          <div className="otv-node-takes">
            {takes.map((take, index) => (
              <Button
                key={take.id}
                type="button"
                variant="plain"
                className={cn('otv-chip', currentTake === index && 'active')}
                aria-pressed={currentTake === index}
                disabled={isRunning}
                onClick={() => onSelectTake(index)}
              >
                v{index + 1}
              </Button>
            ))}
          </div>
        </div>
      )}

      {takeSpecsContent}

      {cost != null && cost > 0 && (
        <div className="otv-spec-inline-row">
          <span className="otv-spec-label">{isZh ? '当前版本费用' : 'Current take cost'}</span>
          <span className="otv-spec-value">${cost.toFixed(4)}</span>
        </div>
      )}

      {!upscaler && (
        <div className="otv-spec-section">
          <div className="otv-spec-label">{isZh ? '比例' : 'Aspect Ratio'}</div>
          {aspectLock ? (
            <div className="otv-spec-note">{aspectLock.hint}</div>
          ) : (
            <div className="otv-ratio-grid">
              {ratioChoices.map((ar) => {
                const active = (node.data.aspectRatio ?? 'auto') === ar;
                return (
                  <Button
                    key={ar}
                    type="button"
                    variant="plain"
                    className={cn('otv-chip otv-ratio-tile', active && 'active')}
                    data-active={active ? 'true' : undefined}
                    onClick={() => onSelectAspectRatio(ar as AspectRatio)}
                  >
                    <RatioGlyph ratio={ar} size={14} />
                    <span>{ar === 'auto' ? (isZh ? '自适应' : 'Auto') : ar}</span>
                  </Button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {invalidUpscale && <div className="otv-spec-note">{upscaleWarning}</div>}
      {resChoices.length > 0 && (
        <div className="otv-spec-section">
          <div className="otv-spec-label">
            {scaleOptions ? (isZh ? '放大倍率' : 'Scale') : isZh ? '清晰度' : 'Resolution'}
          </div>
          <div className="otv-seg-row">
            {resChoices.map((res) => {
              const active =
                typeof res === 'number'
                  ? !invalidUpscale && (node.data.outscale ?? 2) === res
                  : currentRes === res.toLowerCase();
              return (
                <Button
                  key={String(res)}
                  type="button"
                  variant="plain"
                  className={cn('otv-chip otv-seg-btn', active && 'active')}
                  data-active={active ? 'true' : undefined}
                  onClick={() =>
                    onUpdateNode(
                      typeof res === 'number'
                        ? { outscale: res, resolution: undefined }
                        : { resolution: res },
                    )
                  }
                >
                  {typeof res === 'number' ? `${res}×` : res.toUpperCase()}
                </Button>
              );
            })}
          </div>
        </div>
      )}

      {!upscaler && (
        <>
          <div className="otv-spec-section">
            <div className="otv-spec-label-row">
              <span className="otv-spec-label">{isZh ? '视频时长' : 'Duration'}</span>
              <span className="otv-spec-readout">{activeDur}s</span>
            </div>
            {isContiguousRange ? (
              <div className="otv-duration-slider-wrap">
                <Slider
                  label={isZh ? '视频时长' : 'Duration'}
                  min={minDur}
                  max={maxDur}
                  step={1}
                  value={Math.min(maxDur, Math.max(minDur, activeDur))}
                  onPreview={setDurPreview}
                  onCommit={(val) => {
                    setDurPreview(null);
                    onUpdateNode({ durationSec: val });
                  }}
                />
                <div className="otv-duration-ticks">
                  {ticks.map((tick) => (
                    <Button
                      key={tick}
                      type="button"
                      variant="plain"
                      className={cn('otv-chip otv-duration-tick-btn', activeDur === tick && 'active')}
                      data-active={activeDur === tick ? 'true' : undefined}
                      onClick={() => {
                        setDurPreview(null);
                        onUpdateNode({ durationSec: tick });
                      }}
                    >
                      {tick}s
                    </Button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="otv-seg-row">
                {allowedDurations.map((sec) => (
                  <Button
                    key={sec}
                    type="button"
                    variant="plain"
                    className={cn('otv-chip otv-seg-btn', activeDur === sec && 'active')}
                    data-active={activeDur === sec ? 'true' : undefined}
                    onClick={() => onUpdateNode({ durationSec: sec })}
                  >
                    {sec}s
                  </Button>
                ))}
              </div>
            )}
          </div>

          <div className="otv-spec-section">
            <div className="otv-spec-label-row">
              <span className="otv-spec-label otv-spec-label-with-info">
                <span>{isZh ? '生成音频' : 'Generate Audio'}</span>
                <span
                  className="otv-spec-info-icon"
                  title={
                    audioCap === 'always-on'
                      ? isZh
                        ? '当前模型默认生成内置同步音频'
                        : 'This model always generates synchronized native audio'
                      : audioCap === 'unsupported'
                        ? isZh
                          ? '当前模型暂不支持原生音频生成'
                          : 'This model does not support native audio output'
                        : isZh
                          ? '开启后将同步生成与画面匹配的环境声效或对白'
                          : 'Generate synchronized ambient audio & speech with video'
                  }
                >
                  <RiInformationLine size={12} aria-hidden="true" />
                </span>
              </span>
            </div>
            <div className="otv-seg-row">
              <Button
                type="button"
                variant="plain"
                className="otv-seg-btn"
                disabled={audioCap === 'unsupported'}
                data-active={effectiveAudioOn ? 'true' : undefined}
                onClick={() => {
                  if (audioCap === 'toggle') onUpdateNode({ generateAudio: true });
                }}
              >
                {isZh ? '开启' : 'On'}
              </Button>
              <Button
                type="button"
                variant="plain"
                className="otv-seg-btn"
                disabled={audioCap === 'always-on'}
                data-active={!effectiveAudioOn ? 'true' : undefined}
                onClick={() => {
                  if (audioCap === 'toggle') onUpdateNode({ generateAudio: false });
                }}
              >
                {isZh ? '关闭' : 'Off'}
              </Button>
            </div>
          </div>

          <div className="otv-spec-section">
            <div className="otv-spec-label">{isZh ? '生成数量' : 'Batch Count'}</div>
            <div className="otv-seg-row">
              {[1, 2, 4].map((count) => (
                <Button
                  key={count}
                  type="button"
                  variant="plain"
                  className="otv-seg-btn"
                  data-active={batchCount === count ? 'true' : undefined}
                  onClick={() => onUpdateNode({ batchCount: count })}
                >
                  {isZh ? `${count}个` : `${count}`}
                </Button>
              ))}
            </div>
          </div>

          {isLocalH3 && (
            <>
              <div className="otv-spec-section" data-testid="h3-2k-workflow-section">
                <div className="otv-spec-label-row">
                  <span className="otv-spec-label">
                    {isZh ? 'G4 真2K H3 工作流' : 'G4 True-2K H3 Workflow'}
                  </span>
                  <span className="otv-spec-readout">
                    {h3SnappedFrames}f ({(h3SnappedFrames / 24).toFixed(2)}s)
                  </span>
                </div>
                <div className="otv-seg-row otv-seg-row-wrap">
                  {H3_WF_OPTIONS.map((opt) => (
                    <Button
                      key={opt.code}
                      type="button"
                      variant="plain"
                      className={cn('otv-chip otv-seg-btn', activeH3Wf === opt.code && 'active')}
                      data-active={activeH3Wf === opt.code ? 'true' : undefined}
                      onClick={() => onUpdateNode({ h3Workflow: opt.code })}
                    >
                      {isZh ? opt.labelZh : opt.labelEn}
                    </Button>
                  ))}
                </div>
              </div>

              {activeH3Wf === '07' && (
                <div className="otv-spec-section" data-testid="h3-addguide-section">
                  <div className="otv-spec-label-row">
                    <span className="otv-spec-label">
                      {isZh ? 'AddGuide 锚点帧 (frame_idx)' : 'AddGuide Frame Index'}
                    </span>
                    <input
                      type="number"
                      className="otv-input otv-h3-frame-input"
                      value={node.data.h3GuideFrameIdx ?? -1}
                      onChange={(e) => {
                        const raw = e.target.value.trim();
                        if (raw === '' || raw === '-') return;
                        const num = Number(raw);
                        if (Number.isFinite(num)) {
                          onUpdateNode({ h3GuideFrameIdx: Math.trunc(num) });
                        }
                      }}
                    />
                  </div>
                  <div className="otv-seg-row">
                    {(['last', '1', '2', '3', '4'] as const).map((slot) => {
                      const active = (node.data.h3GuideRef ?? 'last') === slot;
                      return (
                        <Button
                          key={slot}
                          type="button"
                          variant="plain"
                          className={cn('otv-chip otv-seg-btn', active && 'active')}
                          data-active={active ? 'true' : undefined}
                          onClick={() => onUpdateNode({ h3GuideRef: slot })}
                        >
                          {slot === 'last' ? (isZh ? '末图' : 'Last') : `#${slot}`}
                        </Button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="otv-spec-section">
                <div className="otv-spec-label-row">
                  <span className="otv-spec-label">
                    {isZh ? 'ContextWindows 显存保护' : 'ContextWindows OOM Guard'}
                  </span>
                  <div className="otv-seg-row">
                    <Button
                      type="button"
                      variant="plain"
                      className="otv-seg-btn"
                      data-active={!node.data.h3UseContextWindows ? 'true' : undefined}
                      onClick={() => onUpdateNode({ h3UseContextWindows: false })}
                    >
                      {isZh ? '关闭' : 'Off'}
                    </Button>
                    <Button
                      type="button"
                      variant="plain"
                      className="otv-seg-btn"
                      data-active={Boolean(node.data.h3UseContextWindows) ? 'true' : undefined}
                      onClick={() => onUpdateNode({ h3UseContextWindows: true })}
                    >
                      {isZh ? '开启' : 'On'}
                    </Button>
                  </div>
                </div>
              </div>

              {node.data.prompt?.trim() && (
                <div
                  className={cn(
                    'otv-h3-redline-box',
                    h3RedlineIssues.length > 0 ? 'otv-h3-redline-warn' : 'otv-h3-redline-ok',
                  )}
                  data-testid="h3-redline-status"
                >
                  {h3RedlineIssues.length === 0 ? (
                    <div className="otv-h3-redline-head">
                      <RiShieldCheckLine size={13} aria-hidden="true" />
                      <span>
                        {isZh
                          ? 'H3 v4 红线检查通过（无粉红大象词 / 无非台词中文泄漏）'
                          : 'H3 v4 redline check passed'}
                      </span>
                    </div>
                  ) : (
                    <>
                      <div className="otv-h3-redline-head">
                        <RiAlertLine size={13} aria-hidden="true" />
                        <span>
                          {isZh
                            ? `检测到 ${h3RedlineIssues.length} 项 H3 v4 红线风险`
                            : `${h3RedlineIssues.length} H3 v4 redline issue(s)`}
                        </span>
                      </div>
                      <ul className="otv-h3-redline-list">
                        {h3RedlineIssues.map((issue) => (
                          <li key={issue.code}>{isZh ? issue.messageZh : issue.message}</li>
                        ))}
                      </ul>
                    </>
                  )}
                </div>
              )}

              {activeQaAudit && (
                <div className="otv-spec-section" data-testid="h3-qa-sidecar">
                  <div className="otv-spec-label-row">
                    <span className="otv-spec-label">{isZh ? '成片 QA 巡检侧车' : 'Take QA Sidecars'}</span>
                    <span className="otv-spec-readout">
                      {[
                        activeQaAudit.workflowCode ? `wf=${activeQaAudit.workflowCode}` : null,
                        activeQaAudit.frames ? `${activeQaAudit.frames}f` : null,
                        activeQaAudit.audioSampleRate ? `${Math.round(activeQaAudit.audioSampleRate / 1000)}kHz` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </div>
                  {projectId && activeQaAudit.filmstripPath && (
                    <img
                      className="otv-h3-qa-strip"
                      src={api.getAssetFileUrl(projectId, activeQaAudit.filmstripPath)}
                      alt={isZh ? '10帧巡检胶片条' : '10-frame QA filmstrip'}
                      loading="lazy"
                    />
                  )}
                  {projectId && activeQaAudit.audioWavPath && (
                    <audio
                      className="otv-h3-qa-audio"
                      controls
                      preload="none"
                      src={api.getAssetFileUrl(projectId, activeQaAudit.audioWavPath)}
                    />
                  )}
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
};

export const ImageSpecPopoverContent: React.FC<SharedSpecProps> = ({
  isZh,
  node,
  effectiveModel,
  takes,
  currentTake,
  cost,
  isRunning,
  onSelectTake,
  allowedAspectRatios,
  aspectLock,
  allowedResolutions,
  scaleOptions,
  invalidUpscale,
  upscaleWarning,
  upscaler,
  takeSpecsContent,
  onUpdateNode,
  onSelectAspectRatio,
}) => {
  const ratioChoices = useMemo(
    () => buildRatioChoices(allowedAspectRatios, IMAGE_RATIO_ORDER),
    [allowedAspectRatios],
  );
  const resChoices = (scaleOptions ?? allowedResolutions) as Array<string | number>;
  const currentRes = (node.data.resolution ?? upscaler?.capabilities?.defaultResolution ?? allowedResolutions[0] ?? '2K')
    .trim()
    .toLowerCase();
  const bgValue = node.data.imageBackground ?? 'auto';
  const batchCount = Math.max(1, Math.min(4, Math.round(node.data.batchCount ?? 1)));
  const supportsNativeAlpha = effectiveModel
    ? getModelPresentation(effectiveModel).supportsTransparentBg
    : false;

  return (
    <div className="otv-spec-panel">
      {takes.length > 1 && (
        <div className="otv-spec-inline-row">
          <span className="otv-spec-label">{isZh ? '生成版本' : 'Takes'}</span>
          <div className="otv-node-takes">
            {takes.map((take, index) => (
              <Button
                key={take.id}
                type="button"
                variant="plain"
                className={cn('otv-chip', currentTake === index && 'active')}
                aria-pressed={currentTake === index}
                disabled={isRunning}
                onClick={() => onSelectTake(index)}
              >
                v{index + 1}
              </Button>
            ))}
          </div>
        </div>
      )}

      {takeSpecsContent}

      {cost != null && cost > 0 && (
        <div className="otv-spec-inline-row">
          <span className="otv-spec-label">{isZh ? '当前版本费用' : 'Current take cost'}</span>
          <span className="otv-spec-value">${cost.toFixed(4)}</span>
        </div>
      )}

      {invalidUpscale && <div className="otv-spec-note">{upscaleWarning}</div>}
      {resChoices.length > 0 && (
        <div className="otv-spec-section">
          <div className="otv-spec-label">
            {scaleOptions ? (isZh ? '放大倍率' : 'Scale') : isZh ? '分辨率' : 'Resolution'}
          </div>
          <div className="otv-seg-row">
            {resChoices.map((res) => {
              const active =
                typeof res === 'number'
                  ? !invalidUpscale && (node.data.outscale ?? 2) === res
                  : currentRes === res.toLowerCase();
              return (
                <Button
                  key={String(res)}
                  type="button"
                  variant="plain"
                  className={cn('otv-chip otv-seg-btn', active && 'active')}
                  data-active={active ? 'true' : undefined}
                  onClick={() =>
                    onUpdateNode(
                      typeof res === 'number'
                        ? { outscale: res, resolution: undefined }
                        : { resolution: res },
                    )
                  }
                >
                  {typeof res === 'number' ? `${res}×` : res.toUpperCase()}
                </Button>
              );
            })}
          </div>
        </div>
      )}

      {!upscaler && (
        <>
          <div className="otv-spec-section">
            <div className="otv-spec-label">{isZh ? '比例' : 'Aspect Ratio'}</div>
            {aspectLock ? (
              <div className="otv-spec-note">{aspectLock.hint}</div>
            ) : (
              <div className="otv-ratio-grid">
                {ratioChoices.map((ar) => {
                  const active = (node.data.aspectRatio ?? '16:9') === ar;
                  return (
                    <Button
                      key={ar}
                      type="button"
                      variant="plain"
                      className={cn('otv-chip otv-ratio-tile', active && 'active')}
                      data-active={active ? 'true' : undefined}
                      onClick={() => onSelectAspectRatio(ar as AspectRatio)}
                    >
                      <RatioGlyph ratio={ar} size={14} />
                      <span>{ar === 'auto' ? (isZh ? '自适应' : 'Auto') : ar}</span>
                    </Button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="otv-spec-section">
            <div className="otv-spec-label-row">
              <span className="otv-spec-label">{isZh ? '背景' : 'Background'}</span>
              {!supportsNativeAlpha && bgValue === 'transparent' && (
                <span className="otv-spec-hint">
                  {isZh ? '将通过提示词约束背景' : 'Applied via prompt'}
                </span>
              )}
            </div>
            <div className="otv-seg-row">
              {(
                [
                  { id: 'auto', zh: '自动', en: 'Auto' },
                  { id: 'opaque', zh: '保留背景', en: 'Keep BG' },
                  { id: 'transparent', zh: '透明背景', en: 'Transparent' },
                ] as const
              ).map((bg) => (
                <Button
                  key={bg.id}
                  type="button"
                  variant="plain"
                  className="otv-seg-btn"
                  data-active={bgValue === bg.id ? 'true' : undefined}
                  onClick={() => onUpdateNode({ imageBackground: bg.id })}
                >
                  {isZh ? bg.zh : bg.en}
                </Button>
              ))}
            </div>
          </div>

          <div className="otv-spec-section">
            <div className="otv-spec-label">{isZh ? '生成数量' : 'Batch Count'}</div>
            <div className="otv-seg-row">
              {[1, 2, 4].map((count) => (
                <Button
                  key={count}
                  type="button"
                  variant="plain"
                  className="otv-seg-btn"
                  data-active={batchCount === count ? 'true' : undefined}
                  onClick={() => onUpdateNode({ batchCount: count })}
                >
                  {isZh ? `${count}张` : `${count}`}
                </Button>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
