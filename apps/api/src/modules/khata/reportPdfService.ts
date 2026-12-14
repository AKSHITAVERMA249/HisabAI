import PDFDocument from 'pdfkit';
import type {
  CustomerWithBalance,
  DailySummary,
  MonthlyReport,
  OutstandingReport,
} from '@hisabai/shared';
import type { CustomerStatementResult } from './ledgerService.js';
import { formatIstDateTime } from './normalize.js';

export function formatIndianCurrencyText(amountStr: string, prefix = 'Rs. '): string {
  const trimmed = amountStr.trim();
  const isNegative = trimmed.startsWith('-');
  const unsigned = isNegative ? trimmed.slice(1) : trimmed;
  const [wholeRaw = '0', fracRaw = '00'] = unsigned.split('.');
  const frac = fracRaw.padEnd(2, '0').slice(0, 2);

  let formattedWhole = wholeRaw;
  if (wholeRaw.length > 3) {
    const lastThree = wholeRaw.slice(-3);
    const rest = wholeRaw.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    formattedWhole = `${rest},${lastThree}`;
  }

  return `${isNegative ? '-' : ''}${prefix}${formattedWhole}.${frac}`;
}

function renderPdfBuffer(build: (doc: PDFKit.PDFDocument) => void): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 42,
      info: {
        Producer: 'HisabAI',
        Creator: 'HisabAI Digital Khata',
      },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    build(doc);
    doc.end();
  });
}

function drawHeader(
  doc: PDFKit.PDFDocument,
  businessName: string,
  title: string,
  subtitle: string,
) {
  doc.font('Helvetica-Bold').fontSize(18).fillColor('#0f172a').text(businessName);
  doc.moveDown(0.2);
  doc.font('Helvetica-Bold').fontSize(13).fillColor('#047857').text(title);
  doc.font('Helvetica').fontSize(9.5).fillColor('#475569').text(subtitle);
  doc.moveDown(0.6);
  doc
    .moveTo(doc.page.margins.left, doc.y)
    .lineTo(doc.page.width - doc.page.margins.right, doc.y)
    .strokeColor('#cbd5e1')
    .lineWidth(1)
    .stroke();
  doc.moveDown(0.8);
}

function drawFooter(doc: PDFKit.PDFDocument) {
  doc.moveDown(1.5);
  doc
    .font('Helvetica')
    .fontSize(8.5)
    .fillColor('#64748b')
    .text('HisabAI - Aapka Hisaab, Ab AI Ke Saath. | Timezone: Asia/Kolkata (IST)', {
      align: 'center',
    });
}

export async function generateCustomerStatementPdf(params: {
  businessName: string;
  customer: CustomerWithBalance;
  statement: CustomerStatementResult;
}): Promise<Buffer> {
  const { businessName, customer, statement } = params;

  return renderPdfBuffer((doc) => {
    const rangeLabel =
      statement.from || statement.to
        ? `${statement.from ?? 'Beginning'} to ${statement.to ?? 'Today'}`
        : 'All Entries';

    drawHeader(
      doc,
      businessName,
      'Customer Khata Statement',
      `Period: ${rangeLabel} | Timezone: Asia/Kolkata`,
    );

    doc.font('Helvetica-Bold').fontSize(11).fillColor('#0f172a').text(`Customer: ${customer.name}`);
    doc
      .font('Helvetica')
      .fontSize(10)
      .fillColor('#334155')
      .text(`Phone: ${customer.phone ?? 'Not provided'}`);
    doc.moveDown(0.6);

    doc.font('Helvetica-Bold').fontSize(10).fillColor('#0f172a');
    doc.text(`Opening Balance: ${formatIndianCurrencyText(statement.opening_balance)}`);
    doc.text(`Closing Balance: ${formatIndianCurrencyText(statement.closing_balance)}`);
    doc.text(`Current Outstanding: ${formatIndianCurrencyText(statement.current_balance)}`);
    doc.moveDown(0.9);

    doc.font('Helvetica-Bold').fontSize(10).fillColor('#0f172a').text('Ledger Entries');
    doc.moveDown(0.4);

    if (statement.entries.length === 0) {
      doc
        .font('Helvetica')
        .fontSize(10)
        .fillColor('#64748b')
        .text('No ledger entries found for the selected period.');
    } else {
      for (const entry of statement.entries) {
        if (doc.y > doc.page.height - 90) {
          doc.addPage();
        }
        const dateLabel = formatIstDateTime(entry.created_at);
        const signedPrefix = entry.amount.startsWith('-') ? '' : '+';
        const formattedAmt = `${signedPrefix}${formatIndianCurrencyText(entry.amount)}`;
        const desc = entry.description ? ` - ${entry.description}` : '';

        doc
          .font('Helvetica-Bold')
          .fontSize(9.5)
          .fillColor('#0f172a')
          .text(`${dateLabel} | ${entry.entry_type} | ${formattedAmt}`);
        if (desc) {
          doc.font('Helvetica').fontSize(9).fillColor('#475569').text(`  Note:${desc}`);
        }
        doc.moveDown(0.35);
      }
    }

    drawFooter(doc);
  });
}

export async function generateDailyReportPdf(params: {
  businessName: string;
  report: DailySummary;
}): Promise<Buffer> {
  const { businessName, report } = params;
  return renderPdfBuffer((doc) => {
    drawHeader(
      doc,
      businessName,
      `Daily Khata Summary (${report.date})`,
      `Timezone: ${report.timezone}`,
    );

    doc.font('Helvetica-Bold').fontSize(11).fillColor('#0f172a');
    doc.text(`Total Cash Sales: ${formatIndianCurrencyText(report.total_sales)}`);
    doc.moveDown(0.3);
    doc.text(`Udhaar / Credit Added: ${formatIndianCurrencyText(report.credit_added)}`);
    doc.moveDown(0.3);
    doc.text(`Payments Collected: ${formatIndianCurrencyText(report.payments_collected)}`);
    doc.moveDown(0.3);
    doc.text(`Total Business Outstanding: ${formatIndianCurrencyText(report.total_outstanding)}`);
    doc.moveDown(0.3);
    doc.text(`Total Transactions: ${report.transaction_count}`);

    drawFooter(doc);
  });
}

export async function generateMonthlyReportPdf(params: {
  businessName: string;
  report: MonthlyReport;
}): Promise<Buffer> {
  const { businessName, report } = params;
  return renderPdfBuffer((doc) => {
    drawHeader(
      doc,
      businessName,
      `Monthly Khata Report (${report.month})`,
      `Timezone: ${report.timezone}`,
    );

    doc.font('Helvetica-Bold').fontSize(11).fillColor('#0f172a');
    doc.text(`Total Cash Sales: ${formatIndianCurrencyText(report.total_sales)}`);
    doc.text(`Udhaar / Credit Added: ${formatIndianCurrencyText(report.credit_added)}`);
    doc.text(`Payments Collected: ${formatIndianCurrencyText(report.payments_collected)}`);
    doc.text(`Net Adjustments: ${formatIndianCurrencyText(report.net_adjustments)}`);
    doc.text(`Total Outstanding: ${formatIndianCurrencyText(report.total_outstanding)}`);
    doc.text(`Transactions: ${report.transaction_count}`);
    doc.moveDown(0.8);

    const activeDays = report.days.filter((d) => d.transaction_count > 0);
    doc.font('Helvetica-Bold').fontSize(10.5).text('Active Day Breakdown');
    doc.moveDown(0.4);

    if (activeDays.length === 0) {
      doc
        .font('Helvetica')
        .fontSize(10)
        .fillColor('#64748b')
        .text('No activity recorded this month.');
    } else {
      for (const day of activeDays) {
        if (doc.y > doc.page.height - 80) {
          doc.addPage();
        }
        doc
          .font('Helvetica')
          .fontSize(9.5)
          .fillColor('#0f172a')
          .text(
            `${day.date} | Sales: ${formatIndianCurrencyText(day.total_sales)} | Credit: ${formatIndianCurrencyText(day.credit_added)} | Payments: ${formatIndianCurrencyText(day.payments_collected)} (${day.transaction_count} tx)`,
          );
        doc.moveDown(0.25);
      }
    }

    drawFooter(doc);
  });
}

export async function generateOutstandingReportPdf(params: {
  businessName: string;
  report: OutstandingReport;
}): Promise<Buffer> {
  const { businessName, report } = params;
  return renderPdfBuffer((doc) => {
    drawHeader(
      doc,
      businessName,
      'Outstanding Balances Report',
      'Active Customers with Non-Zero Balance',
    );

    doc.font('Helvetica-Bold').fontSize(11).fillColor('#0f172a');
    doc.text(`Net Total Outstanding: ${formatIndianCurrencyText(report.total_outstanding)}`);
    doc.text(`Total Customer Advance: ${formatIndianCurrencyText(report.total_advance)}`);
    doc.moveDown(0.8);

    if (report.customers.length === 0) {
      doc
        .font('Helvetica')
        .fontSize(10)
        .fillColor('#64748b')
        .text('All customers are currently settled (Rs. 0.00).');
    } else {
      for (const customer of report.customers) {
        if (doc.y > doc.page.height - 80) {
          doc.addPage();
        }
        doc
          .font('Helvetica-Bold')
          .fontSize(10)
          .fillColor('#0f172a')
          .text(`${customer.name}: ${formatIndianCurrencyText(customer.balance)}`);
        if (customer.phone) {
          doc.font('Helvetica').fontSize(9).fillColor('#475569').text(`  Phone: ${customer.phone}`);
        }
        doc.moveDown(0.3);
      }
    }

    drawFooter(doc);
  });
}
