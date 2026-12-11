'use client';

import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import CopyButton from '@/components/ui/CopyButton';
import { qrFileName } from '@/lib/chargerQr';

interface Props {
  /** Text / URL encoded in the QR. */
  value: string;
  /** Charger head number (1-based) — used in the label and download file name. */
  head: number;
  /** Station internal name — used in the download file name. */
  stationName: string;
  /** Second caption line under the QR (the station name). */
  caption?: string;
  /** On-screen width in px. */
  size?: number;
  /** Plain QR without caption / buttons (e.g. live preview in the config form). */
  compact?: boolean;
}

// ── Sticker image ─────────────────────────────────────────────────────────────
// Layout follows the sticker template: white card, QR centred with a wide quiet
// zone, then the QR text in bold and the station name (Station.name) in bold underneath.
// Drawn at 1024 px wide (2× the 512 px template) so it prints sharply.
const STICKER_WIDTH = 1024;

const FONT_FAMILY   = 'Arial, Tahoma, "Leelawadee UI", sans-serif';  // Tahoma / Leelawadee for Thai on Windows

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > maxWidth) { lines.push(line); line = word; }
    else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

/** Fit text into maxWidth: wrap on spaces, then shrink the font if one word is still too wide. */
function layoutText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, fontPx: number) {
  let px = fontPx;
  for (;;) {
    ctx.font = `bold ${px}px ${FONT_FAMILY}`;
    const lines = wrapLines(ctx, text, maxWidth);
    const widest = Math.max(0, ...lines.map(l => ctx.measureText(l).width));
    if (widest <= maxWidth || px <= 14) return { lines, px };
    px -= 2;
  }
}

/** PNG data URL of the full sticker: QR + bold QR text + bold caption. */
export function renderQrSticker(value: string, caption?: string): string {
  const qr      = QRCode.create(value, { errorCorrectionLevel: 'M' });
  const n       = qr.modules.size;
  const W       = STICKER_WIDTH;
  const cell    = Math.floor((W * 0.8) / n);          // whole-pixel modules → crisp edges
  const qrPx    = cell * n;
  const side    = Math.floor((W - qrPx) / 2);
  const textMax = W - 2 * Math.round(W * 0.06);
  // Template @ 512 px: 17 px bold text, first line centre 81 px under the QR,
  // 32 px between lines, ~25 px below the last line. Scaled to W here.
  const k        = W / 512;
  const fontPx   = Math.round(17 * k);
  const lineStep = Math.round(32 * k);

  // Measure text first so the canvas height fits it.
  const measure = document.createElement('canvas').getContext('2d')!;
  const blocks = [value, caption?.trim() || '']
    .filter(Boolean)
    .map(t => layoutText(measure, t, textMax, fontPx));
  const lineCount = blocks.reduce((s, b) => s + b.lines.length, 0);

  const textTop = side + qrPx + Math.round(81 * k);
  const H = lineCount
    ? textTop + (lineCount - 1) * lineStep + Math.round(25 * k)
    : side * 2 + qrPx;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);

  ctx.fillStyle = '#000000';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.modules.get(r, c)) ctx.fillRect(side + c * cell, side + r * cell, cell, cell);
    }
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let y = textTop;
  for (const b of blocks) {
    ctx.font = `bold ${b.px}px ${FONT_FAMILY}`;
    for (const line of b.lines) {
      ctx.fillText(line, W / 2, y);
      y += lineStep;
    }
  }
  return canvas.toDataURL('image/png');
}

/**
 * Save the full sticker (QR + text + caption) as a PNG. Built on click, so callers
 * that only show a small plain preview still download the print-ready image.
 */
export function downloadQrSticker(value: string, caption: string | undefined, fileName: string): boolean {
  try {
    const a = document.createElement('a');
    a.href = renderQrSticker(value, caption);
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    return true;
  } catch (err) {
    console.error('[ChargerQrCode] download failed:', err);
    return false;
  }
}

/** Small "⬇ PNG" button that downloads the sticker for one head. */
export function QrDownloadButton({ value, head, stationName, caption, label = '⬇ PNG' }: {
  value: string; head: number; stationName: string; caption?: string; label?: string;
}) {
  const [failed, setFailed] = useState(false);
  if (!value) return null;
  return (
    <button type="button" className="btn btn-secondary btn-sm"
      style={{ fontSize: 10, padding: '2px 8px', flexShrink: 0, color: failed ? 'var(--error-text)' : undefined }}
      title={failed ? 'Download failed' : `Download QR sticker (PNG) — Head ${head}`}
      onClick={e => {
        e.preventDefault();
        e.stopPropagation();
        setFailed(!downloadQrSticker(value, caption, qrFileName(value, stationName, head)));
      }}>
      {label}
    </button>
  );
}

/**
 * Shows the QR sticker for one charger head (QR + text + station name), with a
 * PNG download ready to print and a copy button for the QR text.
 */
export default function ChargerQrCode({ value, head, stationName, caption, size = 160, compact = false }: Props) {
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    if (!value) { setSrc(null); return; }
    try {
      setSrc(compact ? renderQrSticker(value) : renderQrSticker(value, caption));
    } catch (err: any) {
      setSrc(null);
      setError(err?.message || 'Cannot create QR');
    }
  }, [value, caption, compact]);

  const label = `Head ${head}`;

  return (
    <div style={{
      display: 'inline-flex', flexDirection: 'column', alignItems: 'center', gap: 6,
      padding: compact ? 0 : 8, borderRadius: 'var(--radius-sm)',
      background: compact ? 'transparent' : 'var(--bg-elevated)',
      border: compact ? 'none' : '1px solid var(--border)', maxWidth: size + 18,
    }}>
      {!compact && (
        <div style={{ fontSize: 9, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
          QR · {label}
        </div>
      )}
      <div style={{ width: size, minHeight: compact ? size : undefined, display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#fff', borderRadius: 4, overflow: 'hidden' }}>
        {src
          ? <img src={src} alt={`QR code ${label}: ${value}`} width={size} style={{ display: 'block', width: size, height: 'auto' }} />
          : <span style={{ fontSize: 10, color: error ? 'var(--error-text)' : '#888', padding: 6, textAlign: 'center' }}>{error ?? '…'}</span>}
      </div>
      {!compact && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <CopyButton value={value} title={`Copy QR text — ${label}`} size={20} />
          {src && (
            <a href={src} download={qrFileName(value, stationName, head)} className="btn btn-secondary btn-sm"
              style={{ fontSize: 10, padding: '2px 8px', textDecoration: 'none' }} title="Download QR sticker (PNG) for printing">
              ⬇ PNG
            </a>
          )}
        </div>
      )}
    </div>
  );
}
