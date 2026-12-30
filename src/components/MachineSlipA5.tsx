import { useMemo } from 'react';
import type { CompanySettings, MachineSlip } from '../types/erp';
import {
  computeMachineSlipLayout,
  SLIP_COLORS,
  type MachineSlipPageLayout,
  type SlipTextAlign,
} from '../lib/machineSlipLayout';
import { US_PRINTINGS_LOGO_DATA_URL } from '../assets/usPrintingsLogoData';

interface MachineSlipA5DocumentProps {
  slip: MachineSlip;
  settings: Partial<CompanySettings>;
  /**
   * - `preview`: Renders responsive A5 sheet cards (exact 148:210 aspect ratio)
   *   with subtle paper framing for on-screen inspection.
   * - `print`: Renders exact full-bleed 148 × 210 mm A5 portrait pages with
   *   automatic page breaks between sheets for native browser printing.
   */
  mode?: 'preview' | 'print';
}

function alignToTextAnchor(align: SlipTextAlign): 'start' | 'middle' | 'end' {
  if (align === 'center') return 'middle';
  if (align === 'right') return 'end';
  return 'start';
}

function MachineSlipPageSvg({
  page,
  widthPt,
  heightPt,
  mode,
}: {
  page: MachineSlipPageLayout;
  widthPt: number;
  heightPt: number;
  mode: 'preview' | 'print';
}) {
  return (
    <svg
      viewBox={`0 0 ${widthPt} ${heightPt}`}
      xmlns="http://www.w3.org/2000/svg"
      className={mode === 'print' ? 'machine-slip-a5-svg' : 'w-full h-auto block select-text'}
      style={{
        fontFamily: 'Helvetica, Arial, sans-serif',
        shapeRendering: 'geometricPrecision',
        textRendering: 'geometricPrecision',
        backgroundColor: SLIP_COLORS.white,
      }}
      data-testid={`machine-slip-page-${page.pageNumber}`}
      data-page-number={page.pageNumber}
      data-total-pages={page.totalPages}
      aria-label={`Machine Production Slip page ${page.pageNumber} of ${page.totalPages}`}
    >
      {/* White sheet background */}
      <rect x={0} y={0} width={widthPt} height={heightPt} fill={SLIP_COLORS.white} />

      {/* Background rects, panels, accent bars, checkboxes */}
      {page.rects.map((r, idx) => (
        <rect
          key={`rect-${idx}`}
          x={r.x}
          y={r.y}
          width={r.w}
          height={r.h}
          rx={r.radius || 0}
          ry={r.radius || 0}
          fill={r.fill ? SLIP_COLORS[r.fill] : 'none'}
          stroke={r.stroke ? SLIP_COLORS[r.stroke] : 'none'}
          strokeWidth={r.strokeWidth || 0}
        />
      ))}

      {/* Official US Printings logo (same embedded PNG & aspect ratio as jsPDF) */}
      <image
        href={US_PRINTINGS_LOGO_DATA_URL}
        x={page.logo.x}
        y={page.logo.y}
        width={page.logo.width}
        height={page.logo.height}
        preserveAspectRatio="xMidYMid meet"
      />

      {/* Production Items Table */}
      {page.tableRows.map((row, rIdx) => (
        <g key={`row-${rIdx}`}>
          {row.cells.map((cell, cIdx) => (
            <g key={`cell-${rIdx}-${cIdx}`}>
              <rect
                x={cell.x}
                y={cell.y}
                width={cell.w}
                height={cell.h}
                fill={SLIP_COLORS[cell.fill]}
                stroke={SLIP_COLORS[cell.stroke]}
                strokeWidth={cell.strokeWidth}
              />
              {cell.lines.map((ln, lIdx) => (
                <text
                  key={`ct-${rIdx}-${cIdx}-${lIdx}`}
                  x={ln.x}
                  y={ln.y}
                  fontSize={ln.fontSize}
                  fontWeight={ln.bold ? 700 : 400}
                  fill={SLIP_COLORS[ln.color]}
                  textAnchor={alignToTextAnchor(ln.align)}
                  fontFamily="Helvetica, Arial, sans-serif"
                >
                  {ln.text}
                </text>
              ))}
            </g>
          ))}
        </g>
      ))}

      {/* Rules, dividers, write-in lines, signature lines */}
      {page.lines.map((ln, idx) => (
        <line
          key={`line-${idx}`}
          x1={ln.x1}
          y1={ln.y1}
          x2={ln.x2}
          y2={ln.y2}
          stroke={SLIP_COLORS[ln.color]}
          strokeWidth={ln.width}
        />
      ))}

      {/* Header, panel, section, notes, checklist, wastage, signature, and footer text */}
      {page.texts.map((t, idx) => (
        <text
          key={`text-${idx}`}
          x={t.x}
          y={t.y}
          fontSize={t.fontSize}
          fontWeight={t.bold ? 700 : 400}
          fill={SLIP_COLORS[t.color]}
          textAnchor={alignToTextAnchor(t.align)}
          fontFamily="Helvetica, Arial, sans-serif"
        >
          {t.text}
        </text>
      ))}
    </svg>
  );
}

export function MachineSlipA5Document({
  slip,
  settings,
  mode = 'preview',
}: MachineSlipA5DocumentProps) {
  const layout = useMemo(() => computeMachineSlipLayout(slip, settings), [slip, settings]);

  if (mode === 'print') {
    return (
      <div
        className="print-standard-page print-machine-slip-a5"
        data-testid="machine-slip-print-root"
        data-slip-number={layout.model.slipNumber}
        data-page-count={layout.pages.length}
      >
        {layout.pages.map((page) => (
          <div key={page.pageNumber} className="machine-slip-a5-sheet">
            <MachineSlipPageSvg
              page={page}
              widthPt={layout.widthPt}
              heightPt={layout.heightPt}
              mode="print"
            />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div
      className="space-y-4 w-full"
      data-testid="machine-slip-preview-root"
      data-slip-number={layout.model.slipNumber}
      data-page-count={layout.pages.length}
    >
      {layout.pages.length > 1 && (
        <div className="flex items-center justify-between text-[11.5px] text-slate-600 dark:text-slate-300 px-1">
          <span className="font-medium">
            A5 Portrait Preview (148 × 210 mm)
          </span>
          <span className="font-mono font-semibold text-[#1D4ED8] dark:text-blue-400">
            {layout.pages.length} pages
          </span>
        </div>
      )}
      {layout.pages.map((page) => (
        <div
          key={page.pageNumber}
          className="mx-auto w-full max-w-[560px] bg-white border border-slate-300 shadow-[0_6px_24px_rgba(15,23,42,0.12)] overflow-hidden"
          style={{ aspectRatio: `${layout.widthPt} / ${layout.heightPt}` }}
        >
          <MachineSlipPageSvg
            page={page}
            widthPt={layout.widthPt}
            heightPt={layout.heightPt}
            mode="preview"
          />
        </div>
      ))}
    </div>
  );
}
