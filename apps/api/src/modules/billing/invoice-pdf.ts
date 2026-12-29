import type { Invoice } from '@prisma/client';
import { InvoicePdfLocale, currencyMinorUnits, isIsoCurrency } from '@qa-flow-hub/shared';

/**
 * The simulated invoice as a one-page PDF, written by hand: an uncompressed
 * PDF 1.4 with the two standard Helvetica fonts needs no dependency, no font
 * file and no network. Everything printed comes from the persisted row, as
 * stored: no taxes, tax ids, fiscal series, QR codes or personal data.
 *
 * The reference is `Invoice.id`, stable for the row's lifetime. The provider's
 * `number` is not printed: the mock's sequence lives in memory and restarts.
 */
export interface RenderedInvoicePdf {
  fileName: string;
  body: Buffer;
}

const BRAND = 'Veritest';

type StatusName = Invoice['status'];

const COPY = {
  en: {
    banner: 'SIMULATION / NOT A TAX INVOICE',
    subtitle: 'Simulated billing document',
    notice: [
      'Generated from simulated billing data. It is not a tax document,',
      'and no real charge or payment is involved.',
    ],
    reference: 'Reference (not fiscal)',
    issued: 'Issue date',
    period: 'Period',
    plan: 'Plan',
    status: 'Status',
    due: 'Amount due',
    paid: 'Amount paid',
    statuses: {
      paid: 'Paid (simulated)',
      open: 'Open (pending, simulated)',
      draft: 'Draft (simulated)',
      void: 'Void (simulated)',
      uncollectible: 'Uncollectible (simulated)',
    } satisfies Record<StatusName, string>,
    explanation: {
      paid: 'Marked as paid by the simulated provider. No real charge was made.',
      open: 'Pending in the simulated provider. No real payment is requested.',
      other: 'Status recorded by the simulated provider. No real charge was made.',
    },
    footer: `${BRAND} - simulated billing. Not valid for tax purposes.`,
  },
  es: {
    banner: 'SIMULACIÓN / SIN VALIDEZ FISCAL',
    subtitle: 'Documento de facturación simulado',
    notice: [
      'Generado a partir de datos de facturación simulados. No es un documento',
      'fiscal ni implica ningún cobro o pago real.',
    ],
    reference: 'Referencia (no fiscal)',
    issued: 'Fecha de emisión',
    period: 'Periodo',
    plan: 'Plan',
    status: 'Estado',
    due: 'Importe',
    paid: 'Importe pagado',
    statuses: {
      paid: 'Pagada (simulada)',
      open: 'Abierta (pendiente, simulada)',
      draft: 'Borrador (simulada)',
      void: 'Anulada (simulada)',
      uncollectible: 'Incobrable (simulada)',
    } satisfies Record<StatusName, string>,
    explanation: {
      paid: 'Marcada como pagada por el proveedor simulado. No se ha realizado ningún cobro real.',
      open: 'Pendiente en el proveedor simulado. No se solicita ningún pago real.',
      other: 'Estado registrado por el proveedor simulado. No se ha realizado ningún cobro real.',
    },
    footer: `${BRAND} - facturación simulada. Sin validez fiscal.`,
  },
} as const;

const day = (value: Date | null): string =>
  value === null ? '-' : value.toISOString().slice(0, 10);

/** Integer minor units to text, in the currency's decimals, without floats. */
export function formatMinorUnits(
  amount: number,
  currency: string,
  locale: InvoicePdfLocale,
): string {
  const code = currency.trim().toUpperCase();
  const valid = isIsoCurrency(code);
  const decimals = valid ? currencyMinorUnits(code) : 2;
  const digits = String(Math.abs(Math.trunc(amount))).padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals);
  const separator = locale === 'es' ? ',' : '.';
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, locale === 'es' ? '.' : ',');
  const sign = amount < 0 ? '-' : '';
  return `${sign}${grouped}${decimals > 0 ? separator + fraction : ''} ${valid ? code : '???'}`;
}

export function renderInvoicePdf(invoice: Invoice, locale: InvoicePdfLocale): RenderedInvoicePdf {
  const copy = COPY[locale];
  const explanation =
    invoice.status === 'paid'
      ? copy.explanation.paid
      : invoice.status === 'open'
        ? copy.explanation.open
        : copy.explanation.other;
  const rows: Array<[string, string]> = [
    [copy.reference, invoice.id],
    [copy.issued, day(invoice.issuedAt)],
    [
      copy.period,
      invoice.periodStart === null && invoice.periodEnd === null
        ? '-'
        : `${day(invoice.periodStart)} - ${day(invoice.periodEnd)}`,
    ],
    [copy.plan, invoice.plan ?? '-'],
    [copy.status, copy.statuses[invoice.status]],
    [copy.due, formatMinorUnits(invoice.amountDueCents, invoice.currency, locale)],
    [copy.paid, formatMinorUnits(invoice.amountPaidCents, invoice.currency, locale)],
  ];

  const ops: string[] = [];
  const text = (font: 'F1' | 'F2', size: number, x: number, y: number, value: string): void => {
    ops.push(`BT /${font} ${size} Tf ${x} ${y} Td (${pdfString(value)}) Tj ET`);
  };
  text('F2', 22, 50, 780, BRAND);
  text('F1', 11, 50, 762, copy.subtitle);
  ops.push('0.75 0 0 RG 2 w 50 700 495 44 re S');
  text('F2', 16, 64, 716, copy.banner);
  let y = 676;
  for (const line of copy.notice) {
    text('F1', 10, 50, y, line);
    y -= 14;
  }
  y -= 18;
  for (const [label, value] of rows) {
    text('F2', 11, 50, y, label);
    text('F1', 11, 220, y, value);
    y -= 20;
  }
  y -= 10;
  text('F1', 10, 50, y, explanation);
  text('F1', 9, 50, 60, copy.footer);

  return {
    fileName: `veritest-simulated-invoice-${invoice.id.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 64)}.pdf`,
    body: buildPdf(ops.join('\n'), `${BRAND} - ${copy.banner}`),
  };
}

/**
 * A PDF literal string in WinAnsi: Latin-1 as is, a few typographic marks
 * mapped, control characters and anything unencodable replaced by `?`.
 */
export function pdfString(value: string): string {
  let out = '';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0x3f;
    let byte: number;
    if (char === '€') byte = 0x80;
    else if (char === '–') byte = 0x96;
    else if (char === '—') byte = 0x97;
    else if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) byte = code;
    else byte = 0x3f;
    if (byte === 0x5c || byte === 0x28 || byte === 0x29) out += '\\';
    out += String.fromCharCode(byte);
  }
  return out;
}

/** One A4 page, two standard fonts, an uncompressed content stream and a byte-exact xref. */
export function buildPdf(content: string, title: string): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    `<< /Title (${pdfString(title)}) /Producer (${BRAND}) >>`,
  ];
  let pdf = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${objects.length} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}
