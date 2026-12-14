import { parseDecimalToPaise, type CustomerWithBalance, type DailySummary } from '@hisabai/shared';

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
  menu(businessName: string, canSwitchBusiness: boolean): string {
    const switchHint = canSwitchBusiness ? '\n- "business badlo" — dukaan/dairy badlein' : '';
    return (
      [
        `*${businessName}* — HisabAI Menu`,
        'Aap yeh commands likh sakte hain:',
        '- "udhaar <naam> <amount>" — udhaar jodein',
        '- "jama <naam> <amount>" — payment darj karein',
        '- "balance <naam>" — customer ka baaki dekhein',
        '- "aaj ka hisab" / "hisab" — aaj ki report dekhein',
        '- "menu" — yeh madad dubara dekhein',
      ].join('\n') + switchHint
    );
  },

  chooseBusinessPrompt(): string {
    return 'Aapke paas ek se zyada businesses hain. Kripya neeche se chunein ki aap kis business ka hisab dekhna chahte hain:';
  },

  businessSelected(businessName: string): string {
    return `"${businessName}" select ho gaya! Ab aap udhaar, jama, ya balance likh sakte hain. ("menu" likhein madad ke liye.)`;
  },

  customerNotFound(query: string): string {
    return `"${query}" naam ka koi customer is business mein nahi mila. Kripya sahi naam check karein ya pehle customer jodein.`;
  },

  balanceSingle(customerName: string, balance: string): string {
    const formatted = formatInrAmount(balance);
    const paise = parseDecimalToPaise(balance, { allowNegative: true }) ?? 0n;
    if (paise > 0n) {
      return `${customerName} par ${formatted} baaki hai.`;
    }
    if (paise < 0n) {
      const absFormatted = formatInrAmount((-paise).toString().slice(0, -2) || '0');
      const exactAbs = formatInrAmount(balance.replace(/^-/, ''));
      void absFormatted;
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

  selectCustomerForEntry(params: {
    actionLabel: 'udhaar' | 'jama';
    amount: string;
    query: string;
  }): string {
    return `"${params.query}" naam ke kai customers hain. ${formatInrAmount(params.amount)} ka ${params.actionLabel} kis customer ke naam likhna hai?`;
  },

  confirmPendingAction(params: {
    actionType: 'CREDIT' | 'PAYMENT';
    customerName: string;
    amount: string;
    businessName: string;
  }): string {
    const label = params.actionType === 'CREDIT' ? 'udhaar' : 'jama';
    return `*${params.businessName}*: ${params.customerName} ke khate mein ${formatInrAmount(params.amount)} ${label} likhein? (5 min mein confirm karein)`;
  },

  transactionSaved(params: {
    actionType: 'CREDIT' | 'PAYMENT';
    customerName: string;
    amount: string;
    newBalance: string;
  }): string {
    const label = params.actionType === 'CREDIT' ? 'udhaar' : 'jama';
    return `Done! ${params.customerName} ka ${formatInrAmount(params.amount)} ${label} save ho gaya. Naya balance: ${formatInrAmount(params.newBalance)}.`;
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

  audioNotSupportedYet(): string {
    return 'Voice note mil gaya hai! Voice samajhne ka AI feature jaldi aayega — filhaal text mein likhein, jaise "udhaar Ramesh 500" ya "menu".';
  },

  unknownCommand(): string {
    return 'Yeh command samajh nahi aayi. Sahi tarike ke liye "menu" likhein (jaise: "udhaar Ramesh 500", "jama Ramesh 300", "balance Ramesh", "hisab").';
  },

  friendlyFailure(): string {
    return 'Maaf kijiye, abhi hisab save karne mein dikkat aayi. Koi entry save nahi hui hai — kripya thodi der baad dubara koshish karein.';
  },
} as const;
