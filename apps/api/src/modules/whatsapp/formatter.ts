import { parseDecimalToPaise, type CustomerWithBalance, type DailySummary } from '@hisabai/shared';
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
        'Aap natural Hindi/Hinglish mein text ya voice note bhej sakte hain:',
        '- "Ramesh ko 500 udhaar likho" — udhaar jodein',
        '- "Ramesh ne 300 jama kar diye" — payment darj karein',
        '- "Ramesh ka balance kitna hai" — baaki dekhein',
        '- "Ramesh ka khata dikhao" — statement dekhein',
        '- "aaj ka hisab" — aaj ki report dekhein',
      ].join('\n') + switchHint
    );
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
} as const;
