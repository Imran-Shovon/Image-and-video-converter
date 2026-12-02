import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  Image as ImageIcon,
  Film,
  FileText,
  LockKeyhole,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { toolsForKind, type ToolInfo } from '@/features/tools';
import { acceptedImageFormats, acceptedVideoFormats } from '@/lib/media/capabilities';
import { MediaError, toMediaError } from '@/lib/media/errors';
import { FORMATS } from '@/lib/media/formats';
import { getLimits, MAX_IMAGE_BATCH_FILES } from '@/lib/media/limits';
import { formatBytes } from '@/lib/media/sizes';
import { validateFile, type ValidatedFile } from '@/lib/media/validate';
import { useHandoff } from '@/stores/handoff';
import { Button } from '@/components/ui/primitives';
import { ErrorAlert } from '@/components/tool/ErrorAlert';
import { UploadZone } from '@/components/tool/UploadZone';
import { WorkflowSteps } from '@/components/tool/WorkflowSteps';

function FilePreview({ media, compact = false }: { media: ValidatedFile; compact?: boolean }) {
  const imageRef = useRef<HTMLImageElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (media.kind === 'document') return;
    const next = URL.createObjectURL(new Blob([media.file], { type: FORMATS[media.format].mime }));
    (imageRef.current ?? videoRef.current)?.setAttribute('src', next);
    return () => URL.revokeObjectURL(next);
  }, [media.file, media.format, media.kind]);
  const Icon = media.kind === 'image' ? ImageIcon : Film;
  return (
    <div className="file-preview checkerboard" style={compact ? { height: 96 } : undefined}>
      {media.kind === 'document' ? (
        <div className="flex flex-col items-center gap-3 p-6 text-center text-muted">
          <FileText className="size-12 text-accent" aria-hidden />
          <p className="text-sm">{FORMATS[media.format].label} document ready</p>
        </div>
      ) : failed ? (
        <div className="flex flex-col items-center gap-3 p-6 text-center text-muted">
          <Icon className="size-10" aria-hidden />
          <p className="text-sm">Preview unavailable. Your file is ready to edit.</p>
        </div>
      ) : media.kind === 'image' ? (
        <img ref={imageRef} alt={`Preview of ${media.file.name}`} onError={() => setFailed(true)} />
      ) : (
        <video
          ref={videoRef}
          controls
          playsInline
          preload="metadata"
          aria-label={`Preview of ${media.file.name}`}
          onError={() => setFailed(true)}
        />
      )}
    </div>
  );
}

export default function HomePage() {
  const navigate = useNavigate();
  const give = useHandoff((s) => s.give);
  const take = useHandoff((s) => s.take);
  const [detectedFiles, setDetectedFiles] = useState<ValidatedFile[]>([]);
  const detected = detectedFiles[0];
  const isBatch = detectedFiles.length > 1;
  const [error, setError] = useState<MediaError | null>(null);
  const [checking, setChecking] = useState(false);
  const [selectedStep, setSelectedStep] = useState<1 | 2>(2);
  const showActions = !!detected && selectedStep === 2;
  const request = useRef(0);
  const choiceRef = useRef<HTMLHeadingElement>(null);
  const accept = useMemo(
    () => [...acceptedImageFormats(), ...acceptedVideoFormats(), 'pdf', 'doc', 'docx'] as const,
    [],
  );
  const limits = useMemo(() => getLimits(), []);
  const batchLimit = Math.min(MAX_IMAGE_BATCH_FILES, limits.batchFiles);

  useEffect(() => {
    document.title = 'Media Toolkit — Image, Video & Document Tools';
  }, []);
  useEffect(() => {
    if (showActions) choiceRef.current?.focus({ preventScroll: true });
  }, [showActions]);

  const onFiles = useCallback(
    async (files: File[]) => {
      if (!files[0]) return;
      const id = ++request.current;
      setError(null);
      setChecking(true);
      try {
        if (files.length > batchLimit) {
          throw new MediaError(
            'INVALID_SETTINGS',
            `Choose up to ${batchLimit} images at a time. Your selection has ${files.length} files.`,
          );
        }
        const media = await Promise.all(
          files.map((file) => validateFile(file, { accept, limits })),
        );
        if (media.length > 1 && media.some((item) => item.kind !== 'image')) {
          throw new MediaError(
            'INVALID_SETTINGS',
            `Choose up to ${batchLimit} images together, or one video or document at a time. Images and videos cannot be combined in a batch. Documents must be selected individually.`,
          );
        }
        if (id === request.current) {
          setDetectedFiles(media);
          setSelectedStep(2);
        }
      } catch (e) {
        if (id === request.current) setError(toMediaError(e));
      } finally {
        if (id === request.current) setChecking(false);
      }
    },
    [accept, limits, batchLimit],
  );

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      const file = take();
      if (file) void onFiles(Array.isArray(file) ? file : [file]);
    });
    return () => {
      active = false;
    };
  }, [onFiles, take]);

  const openWith = (tool: ToolInfo) => {
    if (!detected) return;
    give(
      detectedFiles.map((media) => media.file),
      'home',
    );
    navigate(tool.path);
  };

  return (
    <div className="home-page mx-auto w-full max-w-6xl px-4 sm:px-6">
      <section className="home-intro">
        <p className="home-step-label">Step {showActions ? '2' : '1'} of 3</p>
        <h1>
          {showActions
            ? `Choose an action for your ${isBatch ? 'images' : 'file'}`
            : 'Upload images, video or documents'}
        </h1>
        <p className="max-w-2xl text-sm leading-relaxed text-muted sm:text-base">
          {showActions
            ? 'Select a tool below, adjust its settings, then download your finished file.'
            : `Start with up to ${batchLimit} images, one video, or a PDF/Word document. Then choose what to do.`}
        </p>
      </section>
      <div className="mx-auto max-w-4xl">
        <WorkflowSteps
          current={showActions ? 2 : 1}
          availableThrough={detected ? 2 : 1}
          onSelect={(step) => {
            if (step !== 3 && (step === 1 || detected)) setSelectedStep(step);
          }}
        />
        <section
          className="upload-workspace"
          aria-label={showActions ? 'Choose an action for your file' : 'Upload your media'}
        >
          {!showActions ? (
            <>
              {detected && (
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-accent-soft p-3 text-sm">
                  <span className="min-w-0 break-all">
                    Selected: {isBatch ? `${detectedFiles.length} images` : detected.file.name}
                  </span>
                  <Button size="sm" onClick={() => setSelectedStep(2)}>
                    {isBatch ? 'Continue with these images' : 'Continue with this file'}
                  </Button>
                </div>
              )}
              <div className="workspace-caption">
                <span>Select files to get started</span>
                <LockKeyhole className="size-4" aria-label="Private processing" />
              </div>
              <UploadZone
                accept={accept}
                multiple
                onFiles={onFiles}
                title={checking ? 'Checking your files…' : 'Drop images, video, PDF or Word here'}
                allowPaste
                disabled={checking}
                simplified
              />
              <div className="upload-limits">
                <span>
                  Up to {batchLimit} images · {formatBytes(limits.imageBytes)} each
                </span>
                <span>Videos up to {formatBytes(limits.videoBytes)}</span>
                <span>PDF & Word up to 25 MB</span>
              </div>
            </>
          ) : (
            <div className="selected-workspace">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-5">
                <span className="inline-flex items-center gap-2 text-sm font-medium text-success">
                  <Check className="size-4" aria-hidden />{' '}
                  {isBatch ? `${detectedFiles.length} images ready` : 'File ready'}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<RotateCcw className="size-4" aria-hidden />}
                  onClick={() => {
                    ++request.current;
                    setDetectedFiles([]);
                    setError(null);
                    setChecking(false);
                  }}
                >
                  {isBatch ? 'Choose other files' : 'Choose another file'}
                </Button>
              </div>
              <div className="mt-6 grid gap-7 md:grid-cols-[240px_minmax(0,1fr)]">
                <div
                  className={
                    isBatch
                      ? 'grid max-h-[480px] min-w-0 grid-cols-2 gap-4 overflow-y-auto p-1 md:grid-cols-1'
                      : 'min-w-0'
                  }
                >
                  {detectedFiles.map((media, index) => (
                    <div key={`${index}-${media.file.name}`} className="min-w-0">
                      <FilePreview media={media} compact={isBatch} />
                      <p className="mt-4 break-all text-sm font-semibold">{media.file.name}</p>
                      <p className="mt-1 text-xs text-muted">
                        {FORMATS[media.format].label} {media.kind}, {formatBytes(media.file.size)}
                      </p>
                      {media.header && (
                        <p className="mt-1 text-xs text-muted">
                          {media.header.width} × {media.header.height} px
                        </p>
                      )}
                      {isBatch && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="mt-2"
                          aria-label={`Remove ${media.file.name}`}
                          onClick={() =>
                            setDetectedFiles((list) => list.filter((_, i) => i !== index))
                          }
                        >
                          Remove
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
                <div className="min-w-0">
                  <h2
                    ref={choiceRef}
                    tabIndex={-1}
                    className="mb-1 text-xl font-semibold tracking-tight outline-none"
                  >
                    What would you like to do?
                  </h2>
                  <p className="mb-5 text-sm text-muted">
                    {isBatch
                      ? 'Settings apply to all selected images. To crop, select one image at a time.'
                      : 'Choose an action to see its settings.'}
                  </p>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {toolsForKind(detected.kind).map((tool) => (
                      <button
                        key={tool.id}
                        type="button"
                        disabled={isBatch && tool.id === 'image-crop'}
                        onClick={() => openWith(tool)}
                        className="action-tile group disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <tool.icon className="size-5 shrink-0 text-accent" aria-hidden />
                        <span className="min-w-0">
                          <span className="block text-sm font-semibold">{tool.title}</span>
                          <span className="mt-1 block text-xs leading-relaxed text-muted">
                            {tool.short}
                          </span>
                        </span>
                        <ArrowRight
                          className="ml-auto size-4 shrink-0 text-muted transition-transform group-hover:translate-x-1"
                          aria-hidden
                        />
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>
        {error && (
          <div className="mt-4">
            <ErrorAlert error={error} />
          </div>
        )}
        {checking && (
          <p role="status" className="mt-4 text-center text-sm text-muted">
            Reading your files and finding the available tools…
          </p>
        )}
        <div className="trust-line">
          <ShieldCheck className="size-4 text-accent" aria-hidden />
          <span>Your files stay on your device.</span>
          <span className="hidden sm:inline">No uploads. No sign-ups. Just done.</span>
        </div>
      </div>
      <section
        className="how-it-works mx-auto grid max-w-4xl gap-6 sm:grid-cols-3"
        aria-label="How it works"
      >
        {[
          {
            number: '01',
            title: 'Start with a file',
            text: `Drop up to ${batchLimit} images, one video, or a PDF/Word document from your device.`,
          },
          {
            number: '02',
            title: 'Make it yours',
            text: 'Pick an action, then adjust the settings to get it just right.',
          },
          {
            number: '03',
            title: 'Save and go',
            text: 'Download your finished file. It’s that simple.',
          },
        ].map((item) => (
          <div key={item.number}>
            <span className="text-xs font-semibold text-accent">{item.number}</span>
            <h2 className="mt-3 text-sm font-semibold">{item.title}</h2>
            <p className="mt-2 text-sm leading-relaxed text-muted">{item.text}</p>
          </div>
        ))}
      </section>
      <p className="pb-8 text-center text-xs text-muted">
        JPG, PNG, WebP, SVG, MP4, PDF, Word, and more.{' '}
        <Link to="/formats" className="underline underline-offset-4 hover:text-accent">
          See supported formats
        </Link>
      </p>
    </div>
  );
}
