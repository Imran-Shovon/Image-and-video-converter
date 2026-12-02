import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, FileText, RotateCcw, X } from 'lucide-react';
import { toolById } from '@/features/tools';
import { useFileHandoff } from '@/hooks/useFileHandoff';
import {
  Alert,
  Button,
  Card,
  Field,
  Select,
  NumberInput,
  Switch,
} from '@/components/ui/primitives';
import { ToolLayout } from '@/components/tool/ToolLayout';
import { UploadZone } from '@/components/tool/UploadZone';
import { ErrorAlert } from '@/components/tool/ErrorAlert';
import { ProgressBar } from '@/components/tool/ProgressBar';
import { downloadBlob } from '@/lib/download';
import { FORMATS, type DocumentFormatId } from '@/lib/media/formats';
import { getLimits } from '@/lib/media/limits';
import { formatBytes, sizeChange } from '@/lib/media/sizes';
import { validateFile } from '@/lib/media/validate';
import { MediaError } from '@/lib/media/errors';
import { readWord, validateDocument } from '@/lib/documents/word';
import { checkCancelled, documentError, pageNumbers, pdfTargetBytes } from '@/lib/documents/shared';
import {
  exportPdf,
  exportWord,
  pdfPreview,
  openPdf,
  type DocumentAction,
  type DocumentOptions,
  type DocumentResult,
} from '@/lib/documents/pdf';

const ACCEPT = ['pdf', 'doc', 'docx'] as const;
const DEFAULTS: DocumentOptions = {
  action: 'compress',
  pages: '',
  paper: 'original',
  compression: 'balanced',
  wordMode: 'text',
};
interface Input {
  file: File;
  format: DocumentFormatId;
  pages: number;
  text: string;
  preview: string | null;
}

export default function DocumentPage() {
  const [input, setInput] = useState<Input | null>(null);
  const [options, setOptions] = useState<DocumentOptions>(DEFAULTS);
  const [result, setResult] = useState<DocumentResult | null>(null);
  const [error, setError] = useState<MediaError | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ fraction: number | null; label: string }>({
    fraction: null,
    label: 'Reading document',
  });
  const controller = useRef<AbortController | null>(null);
  const previewUrl = useRef<string | null>(null);
  const resultRef = useRef<HTMLElement>(null);
  useEffect(
    () => () => {
      controller.current?.abort();
      if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    },
    [],
  );

  const add = useCallback((files: File[]) => {
    if (!files[0]) return;
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setBusy(true);
    setError(null);
    setResult(null);
    setProgress({ fraction: null, label: 'Reading document' });
    void (async () => {
      try {
        if (files.length !== 1)
          throw new MediaError('INVALID_SETTINGS', 'Choose one PDF or Word document at a time.');
        const media = await validateFile(files[0]!, { accept: ACCEPT, limits: getLimits() });
        checkCancelled(current.signal);
        const format = media.format as DocumentFormatId;
        let pages = 0;
        let text = '';
        let preview: Blob | null = null;
        if (format === 'pdf') {
          const info = await pdfPreview(media.file, current.signal);
          pages = info.pages;
          preview = info.preview;
        } else text = await readWord(media.file, format);
        checkCancelled(current.signal);
        if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
        previewUrl.current = preview ? URL.createObjectURL(preview) : null;
        setInput({ file: media.file, format, pages, text, preview: previewUrl.current });
        setOptions({ ...DEFAULTS, action: format === 'pdf' ? 'compress' : 'pdf' });
      } catch (e) {
        if (controller.current === current)
          setError(current.signal.aborted ? new MediaError('CANCELLED') : documentError(e));
      } finally {
        if (controller.current === current) setBusy(false);
      }
    })();
  }, []);
  useFileHandoff(add);

  const update = (patch: Partial<DocumentOptions>) => {
    setOptions((value) => ({ ...value, ...patch }));
    setResult(null);
    setError(null);
  };
  const reset = () => {
    controller.current?.abort();
    controller.current = null;
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = null;
    setInput(null);
    setResult(null);
    setError(null);
    setBusy(false);
    setOptions(DEFAULTS);
  };
  const run = async (overrides?: Partial<DocumentOptions>) => {
    if (!input || busy) return;
    const settings = { ...options, ...overrides };
    if (overrides) setOptions(settings);
    const current = new AbortController();
    controller.current = current;
    setBusy(true);
    setError(null);
    setResult(null);
    setProgress({ fraction: 0, label: 'Preparing document' });
    try {
      const report = (fraction: number, label: string) => {
        if (controller.current === current) setProgress({ fraction, label });
      };
      const next =
        input.format === 'pdf'
          ? await exportPdf(input.file, settings, current.signal, report)
          : await exportWord(input.file, input.text, settings, current.signal, report);
      checkCancelled(current.signal);
      report(0.98, 'Checking output');
      if (!next.blob.size || next.blob.size > 100_000_000)
        throw new MediaError(
          'TOO_LARGE',
          'The generated document is empty or exceeds the 100 MB output limit. Try fewer pages or a smaller quality setting.',
        );
      if (next.filename.endsWith('.pdf')) {
        const verified = await openPdf(next.blob, current.signal);
        try {
          if (verified.numPages !== next.pages)
            throw new MediaError(
              'VALIDATION_FAILED',
              'The output page count did not match the selected pages.',
            );
        } finally {
          await verified.loadingTask.destroy();
        }
      } else if (next.filename.endsWith('.docx'))
        await validateDocument(
          new File([next.blob], next.filename, { type: next.blob.type }),
          'docx',
        );
      checkCancelled(current.signal);
      if (controller.current === current) {
        setResult(next);
        setProgress({ fraction: 1, label: 'Document ready' });
      }
    } catch (e) {
      if (controller.current === current)
        setError(current.signal.aborted ? new MediaError('CANCELLED') : documentError(e));
    } finally {
      if (controller.current === current) setBusy(false);
    }
  };
  useEffect(() => {
    if (result) resultRef.current?.focus({ preventScroll: true });
  }, [result]);

  const pdf = input?.format === 'pdf';
  const reduction =
    result && input && options.action === 'compress'
      ? sizeChange(input.file.size, result.blob.size)
      : null;
  const littleReduction = reduction !== null && reduction.reductionPercent < 1;
  const strongerCompression =
    options.compression === 'lossless'
      ? 'balanced'
      : options.compression === 'balanced'
        ? 'small'
        : null;
  let pageError: string | null = null;
  let targetError: string | null = null;
  if (options.action === 'compress') {
    try {
      pdfTargetBytes(options.targetSize);
    } catch (e) {
      targetError = e instanceof Error ? e.message : 'Invalid target size';
    }
  }
  if (pdf && input) {
    try {
      pageNumbers(options.pages, input.pages);
    } catch (e) {
      pageError = e instanceof Error ? e.message : 'Invalid pages';
    }
  }
  const actions: { value: DocumentAction; label: string }[] = pdf
    ? [
        { value: 'compress', label: 'Compress / resize PDF' },
        { value: 'word', label: 'Convert to Word (.docx)' },
        { value: 'text', label: 'Extract text (.txt)' },
      ]
    : [
        { value: 'pdf', label: 'Convert to PDF' },
        { value: 'word', label: 'Convert to Word (.docx)' },
        { value: 'text', label: 'Extract text (.txt)' },
      ];
  const aside = input && (
    <>
      <Card className="flex flex-col gap-5">
        <h2 className="font-semibold">Document settings</h2>
        <Select
          label="Action"
          value={options.action}
          options={actions}
          onChange={(action) => update({ action })}
          disabled={busy}
        />
        {pdf && (
          <Field
            label="Pages"
            htmlFor="document-pages"
            hint={`Leave blank for all ${input.pages} pages. Example: 1-3, 5.`}
          >
            <input
              id="document-pages"
              className="min-h-11 w-full rounded-lg border border-border bg-surface px-3 text-sm"
              value={options.pages}
              onChange={(e) => update({ pages: e.target.value })}
              placeholder="All pages"
              disabled={busy}
              aria-invalid={!!pageError}
            />
          </Field>
        )}
        {options.action === 'compress' && (
          <Switch
            label="Target file size"
            checked={!!options.targetSize}
            onChange={(enabled) =>
              update({ targetSize: enabled ? { value: 500, unit: 'KB' } : undefined })
            }
            disabled={busy}
            hint="Automatically adjust quality and resolution to try to stay under your limit."
          />
        )}
        {options.action === 'compress' && options.targetSize && (
          <div className="flex flex-col gap-3">
            <div className="grid grid-cols-[minmax(0,1fr)_100px] items-start gap-2">
              <NumberInput
                label="Target size"
                value={options.targetSize.value || ''}
                min={0}
                step={0.01}
                disabled={busy}
                invalid={!!targetError}
                onChange={(value) =>
                  update({
                    targetSize: { ...options.targetSize!, value: value === '' ? 0 : value },
                  })
                }
              />
              <Select
                label="Target unit"
                value={options.targetSize.unit}
                disabled={busy}
                options={[
                  { value: 'KB', label: 'KB' },
                  { value: 'MB', label: 'MB' },
                ]}
                onChange={(unit) =>
                  update({
                    targetSize: {
                      value:
                        (options.targetSize!.value *
                          (options.targetSize!.unit === 'MB' ? 1_000_000 : 1000)) /
                        (unit === 'MB' ? 1_000_000 : 1000),
                      unit,
                    },
                  })
                }
              />
            </div>
            <p className="text-xs text-muted">
              1 MB = 1,000 KB. Smaller targets may reduce readability. If the limit cannot be
              reached, the smallest result found is offered with a clear notice.
            </p>
          </div>
        )}
        {options.action === 'compress' && !options.targetSize && (
          <Select
            label="Compression"
            value={options.compression}
            onChange={(compression) => update({ compression })}
            disabled={busy}
            options={[
              { value: 'lossless', label: 'Lossless — keep text and artwork' },
              { value: 'balanced', label: 'Balanced — flatten pages at 130 DPI' },
              { value: 'small', label: 'Smallest — flatten pages at 90 DPI' },
            ]}
          />
        )}
        {options.action === 'compress' &&
          (options.targetSize || options.compression !== 'lossless') && (
            <Alert tone="warning">
              Pages become compressed images. Text search, selection, links and form fields are
              removed.
            </Alert>
          )}
        {pdf && options.action === 'word' && (
          <Select
            label="Word export"
            value={options.wordMode}
            onChange={(wordMode) => update({ wordMode })}
            disabled={busy}
            options={[
              { value: 'text', label: 'Editable text — reflowed layout' },
              { value: 'images', label: 'Page images — preserve appearance' },
            ]}
            hint="Scanned pages use images automatically. OCR is not included."
          />
        )}
        {options.action !== 'text' && (
          <Select
            label="Page size"
            value={options.paper}
            onChange={(paper) => update({ paper })}
            disabled={busy}
            options={[
              { value: 'original', label: pdf ? 'Keep original page size' : 'A4 (default)' },
              { value: 'a4', label: 'A4' },
              { value: 'letter', label: 'US Letter' },
            ]}
          />
        )}
        {options.action === 'word' && (
          <p className="text-xs text-muted">
            Exports modern Word DOCX. Editable text conversion may change columns, tables, fonts and
            spacing.
          </p>
        )}
        {!pdf && (
          <Alert tone="info">
            Word conversion keeps body text and paragraphs. Images, original styling, headers and
            footers are not retained. For the original layout, export to PDF from Word.
          </Alert>
        )}
        {pageError && <Alert tone="warning">{pageError}</Alert>}
        {targetError && <Alert tone="warning">{targetError}</Alert>}
      </Card>
      <Card>
        {busy ? (
          <Button
            variant="danger"
            className="w-full"
            onClick={() => controller.current?.abort()}
            icon={<X className="size-4" aria-hidden />}
          >
            Cancel
          </Button>
        ) : (
          <Button
            variant="primary"
            className="w-full"
            size="lg"
            data-testid="document-process"
            onClick={() => void run()}
            disabled={!!pageError || !!targetError}
          >
            {options.action === 'compress'
              ? options.targetSize
                ? 'Compress to target size'
                : options.compression === 'lossless'
                  ? 'Optimize PDF'
                  : 'Compress PDF'
              : options.action === 'text'
                ? 'Extract text'
                : 'Convert document'}
          </Button>
        )}
      </Card>
    </>
  );

  return (
    <ToolLayout
      tool={toolById('document-tools')!}
      aside={aside || undefined}
      step={result ? 3 : input ? 2 : 1}
      sourceFile={input?.file}
      upload={{ accept: ACCEPT, onFiles: add, disabled: busy }}
    >
      {error && <ErrorAlert error={error} />}
      {busy && <ProgressBar fraction={progress.fraction} label={progress.label} />}
      {!input && (
        <>
          <UploadZone
            accept={ACCEPT}
            onFiles={add}
            disabled={busy}
            title="Drop a PDF or Word document here"
          />
          <p className="text-sm text-muted">
            PDF, DOCX and Word 97–2003 DOC · Up to 25 MB and 100 PDF pages · One document at a time
          </p>
          {busy && (
            <Button onClick={() => controller.current?.abort()} variant="danger">
              Cancel
            </Button>
          )}
        </>
      )}
      {input && (
        <Card className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="break-all font-semibold">{input.file.name}</h2>
              <p className="mt-1 text-sm text-muted">
                {FORMATS[input.format].label} · {formatBytes(input.file.size)}
                {pdf ? ` · ${input.pages} page${input.pages === 1 ? '' : 's'}` : ''}
              </p>
            </div>
            <Button
              size="sm"
              variant="ghost"
              onClick={reset}
              disabled={busy}
              icon={<RotateCcw className="size-4" aria-hidden />}
            >
              Choose another document
            </Button>
          </div>
          {input.preview ? (
            <img
              src={input.preview}
              alt={`First page of ${input.file.name}`}
              className="mx-auto max-h-[65vh] max-w-full rounded-lg border border-border bg-white object-contain"
            />
          ) : (
            <div className="max-h-96 overflow-auto rounded-lg bg-surface-2 p-4">
              <FileText className="mb-3 size-6 text-accent" aria-hidden />
              <p
                className="whitespace-pre-wrap break-words text-sm"
                data-testid="document-text-preview"
              >
                {input.text.slice(0, 6000)}
                {input.text.length > 6000
                  ? '\n… Preview shortened; the full text will be converted.'
                  : ''}
              </p>
            </div>
          )}
        </Card>
      )}
      {result && input && (
        <section
          ref={resultRef}
          tabIndex={-1}
          className={`flex flex-col gap-4 rounded-xl border ${littleReduction || result.target?.met === false ? 'border-border' : 'border-success/30'} bg-surface p-5 outline-none`}
          data-testid="document-result"
          aria-label="Document ready"
        >
          <h2 className="text-lg font-semibold">
            {result.target
              ? result.target.met
                ? 'Target size reached'
                : 'Target size could not be reached'
              : littleReduction
                ? 'Little or no size reduction'
                : 'Your document is ready'}
          </h2>
          <p className="break-all text-sm">{result.filename}</p>
          <div className="flex flex-wrap gap-3 text-sm">
            <span>Original: {formatBytes(input.file.size)}</span>
            <span>Output: {formatBytes(result.blob.size)}</span>
            {reduction && (
              <span className={`font-medium ${littleReduction ? 'text-muted' : 'text-accent'}`}>
                {reduction.label}
              </span>
            )}
            {reduction && reduction.originalBytes > reduction.outputBytes && (
              <span>Saved {formatBytes(reduction.originalBytes - reduction.outputBytes)}</span>
            )}
            {result.pages > 0 && (
              <span>
                {result.pages} page{result.pages === 1 ? '' : 's'}
              </span>
            )}
          </div>
          {result.target && (
            <Alert tone={result.target.met ? 'success' : 'warning'}>
              Requested maximum: {formatBytes(result.target.bytes)} · Actual output:{' '}
              {formatBytes(result.blob.size)} ·{' '}
              {result.target.met ? 'Within target' : 'Over target — smallest result found'}
            </Alert>
          )}
          {result.notes.map((note) => (
            <p key={note} className="text-sm text-muted">
              {note}
            </p>
          ))}
          {littleReduction && !result.target && (
            <Alert tone="info">
              {strongerCompression
                ? 'This setting barely reduced the file size. Stronger compression reduces image quality and removes text search, links and form fields.'
                : 'The strongest setting produced little or no reduction. Try fewer pages, or keep the original.'}
              {strongerCompression && (
                <Button
                  className="mt-3"
                  onClick={() => void run({ compression: strongerCompression })}
                >
                  Try {strongerCompression === 'balanced' ? 'balanced' : 'stronger'} compression
                </Button>
              )}
            </Alert>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              data-testid="document-download"
              onClick={() => downloadBlob(result.blob, result.filename)}
              icon={<Download className="size-4" aria-hidden />}
            >
              Download {result.filename.split('.').pop()?.toUpperCase()}
            </Button>
            <Button onClick={() => downloadBlob(input.file, input.file.name)} variant="ghost">
              Download original
            </Button>
          </div>
        </section>
      )}
    </ToolLayout>
  );
}
