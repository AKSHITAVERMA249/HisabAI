import {
  parseDecimalToPaise,
  type BusinessSalesAnalysisResponse,
  type CustomerWithBalance,
  type DailySummary,
  type DairyDailySummary,
  type MilkSession,
} from '@hisabai/shared';
import type { CustomerStatementResult } from '../khata/ledgerService.js';

const IN_FORMATTER = new Intl.NumberFormat('en-IN');

export function formatInrAmount(rawAmount: string | number): string {
  const paise = parseDecimalToPaise(rawAmount, { allowNegative: true });
  if (paise === null) {
    return `₹${String(rawAmount)}`;
  }

  const isNegative = paise < 0n;
  const abs = isNegative ? -paise : paise;
  const whole = abs / 100n;
  const frac = abs % 100n;

  const formattedWhole = IN_FORMATTER.format(whole);
  const formattedFrac = frac === 0n ? '' : `.${frac.toString().padStart(2, '0')}`;
  return `${isNegative ? '-' : ''}₹${formattedWhole}${formattedFrac}`;
}

export const WHATSAPP_MESSAGES = {
  withTranscriptPreview(transcript: string, body: string): string {
    return `Aapka voice note: "${transcript}"\n\n${body}`;
  },

  menu(businessName: string, canSwitchBusiness: boolean): string {
    const switchHint = canSwitchBusiness ? '\n- "business badlo" — dukaan/dairy badlein' : '';
    return (
      [
        `*${businessName}* — HisabAI Menu`,
        'Aap natural Hindi/Hinglish mein text, voice note, ya khata ki photo bhej sakte hain:',
        '- "Ramesh ko 500 udhaar likho" — udhaar jodein',
        '- "Ramesh ne 300 jama kar diye" — payment darj karein',
        '- "Ramesh ka balance kitna hai" — baaki dekhein',
        '- "Ramesh ka khata dikhao" — statement dekhein',
        '- "aaj ka hisab" — aaj ki report dekhein',
        '- "sales analysis" ya "kaunsa product zyada bika" — AI report paayein',
        '- "dashboard dikhao" ya "magic link do" — web dashboard login link paayein',
        '- Khata register/parchi ki photo bhejein — entries scan karein',
      ].join('\n') + switchHint
    );
  },

  dashboardMagicLink(businessName: string, magicLinkUrl: string): string {
    return `*${businessName}* ka dashboard kholne ke liye yeh login link use karein (15 min valid, single-use):\n${magicLinkUrl}`;
  },

  chooseBusinessPrompt(): string {
    return 'Aapke paas ek se zyada businesses hain. Kripya neeche se chunein ki aap kis business ka hisab dekhna chahte hain:';
  },

  businessSelected(businessName: string): string {
    return `"${businessName}" select ho gaya! Ab aap Hindi/Hinglish mein hisab likh ya pooch sakte hain.`;
  },

  businessSuspended(businessName: string): string {
    return `*${businessName}* ka HisabAI account abhi temporarily suspend hai. Operations dubara chalu karne ke liye kripya HisabAI support se sampark karein.`;
  },

  userDisabled(): string {
    return 'Aapka HisabAI user account abhi disabled hai. Kripya support se sampark karein.';
  },

  customerNotFound(query: string): string {
    return `"${query}" naam ka koi customer is business mein nahi mila. Kripya sahi naam check karein ya pehle customer add karein.`;
  },

  offerCreateCustomerAndTx(params: {
    customerName: string;
    actionType: 'CREDIT' | 'PAYMENT';
    amount: string;
    businessName: string;
  }): string {
    const label = params.actionType === 'CREDIT' ? 'udhaar' : 'jama';
    return `*${params.businessName}*: "${params.customerName}" naam ka customer nahi mila. Kya naya customer banakar ${formatInrAmount(params.amount)} ${label} likh doon?`;
  },

  confirmAddCustomer(params: {
    customerName: string;
    phone?: string | null;
    businessName: string;
  }): string {
    const phoneNote = params.phone ? ` (${params.phone})` : '';
    return `*${params.businessName}*: Naya customer "${params.customerName}"${phoneNote} add karein?`;
  },

  customerCreated(customerName: string): string {
    return `Done! Naya customer "${customerName}" add ho gaya.`;
  },

  confirmUpdateCustomer(params: {
    currentName: string;
    newName?: string | null;
    phone?: string | null;
    businessName: string;
  }): string {
    const changes: string[] = [];
    if (params.newName) {
      changes.push(`naam -> "${params.newName}"`);
    }
    if (params.phone) {
      changes.push(`phone -> ${params.phone}`);
    }
    return `*${params.businessName}*: "${params.currentName}" ko update karein (${changes.join(', ')})?`;
  },

  customerUpdated(customerName: string): string {
    return `Done! "${customerName}" ki details update ho gayi hain.`;
  },

  balanceSingle(customerName: string, balance: string): string {
    const formatted = formatInrAmount(balance);
    const paise = parseDecimalToPaise(balance, { allowNegative: true }) ?? 0n;
    if (paise > 0n) {
      return `${customerName} par ${formatted} baaki hai.`;
    }
    if (paise < 0n) {
      const exactAbs = formatInrAmount(balance.replace(/^-/, ''));
      return `${customerName} ka ${exactAbs} advance jama hai.`;
    }
    return `${customerName} ka hisab clear hai (₹0).`;
  },

  balanceMultiple(query: string, matches: CustomerWithBalance[]): string {
    const lines = matches.map(
      (c, index) => `${index + 1}. ${c.name} — ${formatInrAmount(c.balance)}`,
    );
    return `"${query}" se milte-julte ${matches.length} customers mile:\n${lines.join('\n')}`;
  },

  customerHistory(customerName: string, statement: CustomerStatementResult): string {
    const recent = statement.entries.slice(-5);
    if (recent.length === 0) {
      return `${customerName} ka abhi koi khata transaction nahi hai. Current balance: ${formatInrAmount(statement.current_balance)}.`;
    }
    const lines = recent.map((entry) => {
      const dateOnly = entry.created_at.slice(0, 10);
      return `- ${dateOnly} [${entry.entry_type}] ${formatInrAmount(entry.amount)}${entry.description ? ` (${entry.description})` : ''}`;
    });
    return [
      `*${customerName}* — Khata History`,
      ...lines,
      `Current Balance: ${formatInrAmount(statement.current_balance)}`,
    ].join('\n');
  },

  selectCustomerForAction(params: { actionLabel: string; query: string }): string {
    return `"${params.query}" naam ke kai customers hain. ${params.actionLabel} ke liye sahi customer chunein:`;
  },

  confirmPendingAction(params: {
    actionType: 'CREDIT' | 'PAYMENT' | 'SALE' | 'ADJUSTMENT';
    customerName: string | null;
    amount: string;
    businessName: string;
    isLargeAmount?: boolean;
  }): string {
    const labelMap = {
      CREDIT: 'udhaar',
      PAYMENT: 'jama',
      SALE: 'cash bikri',
      ADJUSTMENT: 'adjustment',
    } as const;
    const prefix = params.isLargeAmount ? 'Dhyan dein (badi rakam): ' : '';
    const target = params.customerName ? `${params.customerName} ko ` : '';
    return `${prefix}*${params.businessName}*: ${target}${formatInrAmount(params.amount)} ${labelMap[params.actionType]} likhun?`;
  },

  transactionSaved(params: {
    actionType: 'CREDIT' | 'PAYMENT' | 'SALE' | 'ADJUSTMENT';
    customerName: string | null;
    amount: string;
    newBalance: string | null;
  }): string {
    const labelMap = {
      CREDIT: 'udhaar',
      PAYMENT: 'jama',
      SALE: 'cash bikri',
      ADJUSTMENT: 'adjustment',
    } as const;
    const target = params.customerName ? `${params.customerName} ka ` : '';
    const balPart =
      params.newBalance !== null ? ` Naya balance: ${formatInrAmount(params.newBalance)}.` : '';
    return `Done! ${target}${formatInrAmount(params.amount)} ${labelMap[params.actionType]} save ho gaya.${balPart}`;
  },

  actionCancelled(): string {
    return 'Theek hai, yeh entry cancel kar di gayi hai.';
  },

  actionExpired(): string {
    return 'Yeh confirmation request expire ho chuki hai (5 minute se zyada ho gaya). Koi badlav nahi hua — kripya dubara command bhejein.';
  },

  noPendingAction(): string {
    return 'Abhi koi pending confirmation nahi hai. Madad ke liye "menu" likhein.';
  },

  dailySummary(businessName: string, summary: DailySummary): string {
    return [
      `*${businessName}* — Aaj ka Hisab (${summary.date})`,
      `Kul Bikri (Sales): ${formatInrAmount(summary.total_sales)}`,
      `Naya Udhaar: ${formatInrAmount(summary.credit_added)}`,
      `Jama / Vasooli: ${formatInrAmount(summary.payments_collected)}`,
      `Kul Baaki (Outstanding): ${formatInrAmount(summary.total_outstanding)}`,
      `Total Entries: ${summary.transaction_count}`,
    ].join('\n');
  },

  reminderNotSupportedYet(): string {
    return 'Customer ko reminder bhejne ka feature agle update mein aayega. Abhi aap balance check ya udhaar/jama likh sakte hain.';
  },

  confirmSendReminder(params: {
    customerName: string;
    balance: string;
    businessName: string;
  }): string {
    return `*${params.businessName}*: ${params.customerName} ko ${formatInrAmount(params.balance)} baaki ka payment reminder bhejun?`;
  },

  reminderSent(params: {
    customerName: string;
    amount: string;
    paymentUrl: string | null;
  }): string {
    const linkPart = params.paymentUrl ? ` Payment link: ${params.paymentUrl}` : '';
    return `Done! ${params.customerName} ko ${formatInrAmount(params.amount)} ka payment reminder bhej diya gaya hai.${linkPart}`;
  },

  reminderIneligible(params: { customerName: string; reason: string; balance: string }): string {
    switch (params.reason) {
      case 'missing_phone':
        return `${params.customerName} ka phone number save nahi hai, isliye WhatsApp reminder nahi bhej sakte.`;
      case 'customer_opted_out':
        return `${params.customerName} ne WhatsApp reminders band (opt-out) kiye hue hain.`;
      case 'zero_or_negative_balance':
      case 'balance_cleared':
        return `${params.customerName} ka koi baaki (udhaar) nahi hai (Balance: ${formatInrAmount(params.balance)}).`;
      case 'duplicate_within_window':
        return `${params.customerName} ko abhi haal hi mein reminder bheja ja chuka hai.`;
      default:
        return `${params.customerName} ko abhi reminder nahi bheja ja sakta (${params.reason}).`;
    }
  },

  customerOptedOut(businessNames: string[]): string {
    const scope = businessNames.length > 0 ? ` (${businessNames.join(', ')})` : '';
    return `Aapka WhatsApp reminder opt-out save kar liya gaya hai${scope}. Ab aapko payment reminders nahi aayenge.`;
  },

  dairyOnlyFeature(): string {
    return 'Maaf kijiye, yeh doodh / dairy suvidha sirf Dairy business ke liye uplabdh hai.';
  },

  milkRateNotConfigured(): string {
    return 'Aaj ke liye doodh ka rate set nahi hai. Pehle dashboard par dairy rate set karein.';
  },

  confirmMilkRecords(params: {
    businessName: string;
    recordDate: string;
    items: Array<{
      customerName: string;
      session: MilkSession;
      quantityLitres: string;
      rate: string;
      totalAmount: string;
    }>;
  }): string {
    const lines = params.items.map((item) => {
      const sessionLabel = item.session === 'morning' ? 'Subah' : 'Shaam';
      return `- ${item.customerName} (${sessionLabel}): ${item.quantityLitres} L x ${formatInrAmount(item.rate)} = ${formatInrAmount(item.totalAmount)}`;
    });
    return [`*${params.businessName}* (${params.recordDate}) — Doodh Entry likhun?`, ...lines].join(
      '\n',
    );
  },

  milkRecordsSaved(
    items: Array<{
      customerName: string;
      session: MilkSession;
      quantityLitres: string;
      totalAmount: string;
    }>,
  ): string {
    if (items.length === 1 && items[0]) {
      const item = items[0];
      const sessionLabel = item.session === 'morning' ? 'subah' : 'shaam';
      return `Done! ${item.customerName} ka ${sessionLabel} ${item.quantityLitres} L doodh (${formatInrAmount(item.totalAmount)}) save ho gaya.`;
    }
    const lines = items.map((item) => {
      const sessionLabel = item.session === 'morning' ? 'subah' : 'shaam';
      return `- ${item.customerName} (${sessionLabel}): ${item.quantityLitres} L = ${formatInrAmount(item.totalAmount)}`;
    });
    return [`Done! ${items.length} doodh entries save ho gayi:`, ...lines].join('\n');
  },

  milkDailySummary(businessName: string, summary: DairyDailySummary): string {
    return [
      `*${businessName}* — Doodh Collection (${summary.date})`,
      `Subah (Morning): ${summary.morning_litres} L (${formatInrAmount(summary.morning_amount)})`,
      `Shaam (Evening): ${summary.evening_litres} L (${formatInrAmount(summary.evening_amount)})`,
      `Kul Doodh: ${summary.total_litres} L (${formatInrAmount(summary.total_amount)})`,
      `Customers: ${summary.customer_count} | Entries: ${summary.record_count}`,
    ].join('\n');
  },

  subscriptionExpiredWriteBlocked(businessName: string): string {
    return `*${businessName}* ka HisabAI plan/trial expire ho chuka hai. Aap purana balance dekh sakte hain, lekin nayi entry ke liye kripya dashboard par subscription renew karein.`;
  },

  subscriptionExpiredRenewalNotice(businessName: string): string {
    return `Note: *${businessName}* ka HisabAI subscription expire ho chuka hai (abhi sirf purana balance dekh sakte hain). Nayi entry jodne ke liye dashboard se plan renew karein.`;
  },

  customerLimitReached(limit: number): string {
    return `Aapke current plan ki customer limit (${limit}) poori ho gayi hai. Naye customers jodne ke liye kripya plan upgrade karein.`;
  },

  usageSoftWarning80(
    metric: 'whatsapp_messages' | 'ai_requests',
    current: number,
    limit: number,
  ): string {
    const label = metric === 'whatsapp_messages' ? 'WhatsApp messages' : 'AI requests';
    return `Alert: Aapne is mahine apni ${label} quota ka 80%+ (${current}/${limit}) use kar liya hai.`;
  },

  usageBlocked100(metric: 'whatsapp_messages' | 'ai_requests', limit: number): string {
    const label = metric === 'whatsapp_messages' ? 'WhatsApp messages' : 'AI requests';
    return `Aapki is mahine ki ${label} limit (${limit}) poori ho gayi hai. Bina rukawat jaari rakhne ke liye dashboard se apna plan upgrade karein.`;
  },

  lowConfidenceClarification(): string {
    return 'Aapka message thoda saaf nahi tha. Kripya dubara likhein (jaise: "Ramesh ko 500 udhaar likho" ya "Ramesh ne 300 diye").';
  },

  invalidAmount(maxInr: number): string {
    return `Kripya sahi rakam batayein (₹0 se zyada aur ${formatInrAmount(maxInr)} tak, maximum 2 decimal ke saath).`;
  },

  roleDeniedForAdjustment(): string {
    return 'Maaf kijiye, adjustment sirf owner ya manager hi kar sakte hain.';
  },

  aiOutageFallback(): string {
    return 'Maaf kijiye, abhi AI assistant thoda busy hai. Koi entry save nahi hui hai — kripya thodi der baad dubara message bhejein.';
  },

  unknownCommand(): string {
    return 'Yeh baat samajh nahi aayi. Aap likh sakte hain: "Ramesh ko 500 udhaar likho", "Ramesh ne 300 jama kiye", "Ramesh ka balance", ya "aaj ka hisab".';
  },

  friendlyFailure(): string {
    return 'Maaf kijiye, abhi hisab save karne mein dikkat aayi. Koi entry save nahi hui hai — kripya thodi der baad dubara koshish karein.';
  },

  magicLinkFailure(): string {
    return 'Maaf kijiye, abhi dashboard login link banane mein dikkat aayi. Kripya thodi der baad dubara koshish karein.';
  },

  photoUnreadable(): string {
    return 'Photo thodi dhundhli hai ya clear hisab nahi dikha. Kripya saaf roshni mein photo bhejein ya text mein likhein.';
  },

  confirmPhotoEntries(params: {
    businessName: string;
    source?: 'photo' | 'message';
    items: Array<{
      customerName: string | null;
      createCustomer: boolean;
      actionType: 'CREDIT' | 'PAYMENT' | 'SALE';
      amount: string;
      description?: string | null;
    }>;
  }): string {
    const labelMap = {
      CREDIT: 'udhaar',
      PAYMENT: 'jama',
      SALE: 'cash bikri',
    } as const;
    const lines = params.items.map((item, idx) => {
      const target = item.customerName
        ? `${item.customerName}${item.createCustomer ? ' (naya customer)' : ''}`
        : 'Cash Bikri';
      const note = item.description ? ` (${item.description})` : '';
      return `${idx + 1}. ${target}: ${formatInrAmount(item.amount)} ${labelMap[item.actionType]}${note}`;
    });
    const header =
      params.source === 'message' ? 'Yeh hisab entries mili:' : 'Photo se yeh hisab mila:';
    return [`*${params.businessName}* — ${header}`, ...lines, '', 'Save karun?'].join('\n');
  },

  photoEntriesSaved(
    items: Array<{
      customerName: string | null;
      actionType: 'CREDIT' | 'PAYMENT' | 'SALE';
      amount: string;
      newBalance: string | null;
    }>,
  ): string {
    const labelMap = {
      CREDIT: 'udhaar',
      PAYMENT: 'jama',
      SALE: 'cash bikri',
    } as const;
    if (items.length === 1 && items[0]) {
      const single = items[0];
      return this.transactionSaved({
        actionType: single.actionType,
        customerName: single.customerName,
        amount: single.amount,
        newBalance: single.newBalance,
      });
    }
    const lines = items.map((item, idx) => {
      const target = item.customerName ?? 'Cash Bikri';
      const bal = item.newBalance !== null ? ` (Baaki: ${formatInrAmount(item.newBalance)})` : '';
      return `${idx + 1}. ${target}: ${formatInrAmount(item.amount)} ${labelMap[item.actionType]}${bal}`;
    });
    return [`Done! Photo se ${items.length} entries save ho gayi:`, ...lines].join('\n');
  },

  salesAnalysisReport(businessName: string, analysis: BusinessSalesAnalysisResponse): string {
    const { metrics, insights } = analysis;
    const periodLabel =
      metrics.period === '7d' ? '7 din' : metrics.period === '30d' ? '30 din' : '90 din';
    const growthNote =
      metrics.volume_change_percent !== null
        ? ` (${metrics.volume_change_percent >= 0 ? '+' : ''}${metrics.volume_change_percent}% vs pichla period)`
        : '';

    const parts: string[] = [
      `*${businessName}* — AI Sales & Khata Analysis (${periodLabel})`,
      `Cash Bikri: ${formatInrAmount(metrics.total_sales)} | Udhaar: ${formatInrAmount(metrics.credit_added)}`,
      `Kul Volume: ${formatInrAmount(metrics.gross_business_volume)}${growthNote}`,
      `Vasooli: ${formatInrAmount(metrics.payments_collected)} | Kul Baaki: ${formatInrAmount(metrics.total_outstanding)}`,
    ];

    if (metrics.busiest_day_label && metrics.busiest_day_volume) {
      parts.push(
        `Sabse Busy Din: ${metrics.busiest_day_label} (${formatInrAmount(metrics.busiest_day_volume)})`,
      );
    }

    parts.push('', `*Summary:* ${insights.summary_headline}`);

    if (insights.top_products.length > 0) {
      parts.push('', '*High-Demand Products:*');
      for (const prod of insights.top_products.slice(0, 5)) {
        parts.push(
          `- ${prod.product_name} [${prod.demand_level.toUpperCase()}, ${prod.mention_count}x]: ${prod.approx_sales_note}`,
        );
      }
    }

    parts.push('', '*Sales Badhane ke Tips:*');
    for (const tip of insights.sales_improvement_tips.slice(0, 4)) {
      parts.push(`• ${tip}`);
    }

    if (insights.data_quality_note) {
      parts.push('', `_${insights.data_quality_note}_`);
    }

    return parts.join('\n');
  },
} as const;
