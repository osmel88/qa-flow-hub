import type { Invoice } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { buildPdf, formatMinorUnits, pdfString, renderInvoicePdf } from './invoice-pdf';

const invoice = (overrides: Partial<Invoice> = {}): Invoice => ({
  id: 'cminvoice0001',
  organizationId: 'org-1',
  provider: 'mock',
  externalInvoiceId: 'in_mock_abc',
  number: 'MOCK-000001',
  status: 'paid',
  plan: 'team',
  amountDueCents: 4900,
  amountPaidCents: 4900,
  currency: 'usd',
  periodStart: new Date('2026-12-01T00:00:00.000Z'),
  periodEnd: new Date('2026-12-31T00:00:00.000Z'),
  hostedUrl: 'https://provider.example/hosted',
  issuedAt: new Date('2026-12-01T10:00:00.000Z'),
  lastEventAt: null,
  createdAt: new Date('2026-12-01T10:00:00.000Z'),
  updatedAt: new Date('2026-12-01T10:00:00.000Z'),
  ...overrides,
});

const text = (body: Buffer): string => body.toString('latin1');

/** Every xref entry points at the start of its object, and the stream length is exact. */
function expectWellFormed(body: Buffer): void {
  const pdf = text(body);
  expect(pdf.startsWith('%PDF-1.4\n')).toBe(true);
  expect(pdf.endsWith('%%EOF\n')).toBe(true);
  const startxref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(pdf)?.[1]);
  expect(pdf.slice(startxref, startxref + 4)).toBe('xref');
  const entries = pdf
    .slice(startxref)
    .split('\n')
    .filter((line) => / 00000 n $/.test(line))
    .map((line) => Number(line.slice(0, 10)));
  expect(entries).toHaveLength(7);
  entries.forEach((offset, index) => {
    expect(pdf.slice(offset, offset + `${index + 1} 0 obj`.length)).toBe(`${index + 1} 0 obj`);
  });
  const stream = /<< \/Length (\d+) >>\nstream\n/.exec(pdf);
  const start = (stream?.index ?? 0) + (stream?.[0].length ?? 0);
  expect(pdf.slice(start + Number(stream?.[1]), start + Number(stream?.[1]) + 10)).toBe(
    '\nendstream',
  );
}

describe('simulated invoice PDF', () => {
  it('renders a paid invoice in English, clearly simulated, from the stored values', () => {
    const { body, fileName } = renderInvoicePdf(invoice(), 'en');
    expectWellFormed(body);
    const pdf = text(body);
    for (const expected of [
      'Veritest',
      'SIMULATION / NOT A TAX INVOICE',
      'Reference \\(not fiscal\\)',
      'cminvoice0001',
      '2026-12-01',
      '2026-12-01 - 2026-12-31',
      'Paid \\(simulated\\)',
      '49.00 USD',
      'No real charge was made.',
    ]) {
      expect(pdf).toContain(expected);
    }
    expect(pdf).not.toMatch(/MOCK-000001|in_mock_abc|https?:|org-1|VAT|IVA|NIF|ATCUD/);
    expect(fileName).toBe('veritest-simulated-invoice-cminvoice0001.pdf');
  });

  it('renders an open invoice in Spanish without claiming a payment', () => {
    const { body } = renderInvoicePdf(invoice({ status: 'open', amountPaidCents: 0 }), 'es');
    expectWellFormed(body);
    const pdf = text(body);
    expect(pdf).toContain('SIMULACIÓN / SIN VALIDEZ FISCAL');
    expect(pdf).toContain('Fecha de emisión');
    expect(pdf).toContain('Abierta \\(pendiente, simulada\\)');
    expect(pdf).toContain('Importe pagado');
    expect(pdf).toContain('49,00 USD');
    expect(pdf).toContain('0,00 USD');
    expect(pdf).toContain('No se solicita ningún pago real.');
    expect(pdf).not.toMatch(/Pagada|pagada por/);
  });

  it('keeps a missing plan and period as a dash', () => {
    const pdf = text(
      renderInvoicePdf(invoice({ plan: null, periodStart: null, periodEnd: null }), 'en').body,
    );
    expect(pdf).toContain('(Plan) Tj ET\nBT /F1 11 Tf 220');
    expect(pdf).not.toContain('null');
  });

  it('formats integer minor units in the currency decimals without floats', () => {
    expect(formatMinorUnits(1234567, 'usd', 'en')).toBe('12,345.67 USD');
    expect(formatMinorUnits(1234567, 'usd', 'es')).toBe('12.345,67 USD');
    expect(formatMinorUnits(5, 'eur', 'en')).toBe('0.05 EUR');
    expect(formatMinorUnits(1500, 'JPY', 'en')).toBe('1,500 JPY');
    expect(formatMinorUnits(1500, 'bhd', 'es')).toBe('1,500 BHD');
    expect(formatMinorUnits(100, 'x)y', 'en')).toBe('1.00 ???');
  });

  it('escapes and encodes untrusted text, and sanitizes the file name', () => {
    expect(pdfString('a(b)c\\d')).toBe('a\\(b\\)c\\\\d');
    expect(pdfString('x\ny\u0000z')).toBe('x?y?z');
    expect(pdfString('café € 😀')).toBe('caf\u00e9 \u0080 ?');
    const { fileName, body } = renderInvoicePdf(invoice({ id: '../evil"\r\nname' }), 'en');
    expect(fileName).toBe('veritest-simulated-invoice-_evil_name.pdf');
    expect(text(body)).not.toContain('\r');
    expectWellFormed(body);
  });

  it('builds a byte-exact PDF for any content', () => {
    expectWellFormed(buildPdf('BT /F1 12 Tf 10 10 Td (ñ) Tj ET', 'título'));
  });
});
