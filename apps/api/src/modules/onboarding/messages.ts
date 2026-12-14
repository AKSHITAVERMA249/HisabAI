import type { OnboardingReplyButton } from '@hisabai/shared';

export const BUSINESS_TYPE_BUTTONS: OnboardingReplyButton[] = [
  { id: 'shopkeeper', title: 'Kirana' },
  { id: 'dairy', title: 'Dairy' },
];

export const ONBOARDING_MESSAGES = {
  welcomeAskShopName:
    'Namaste! HisabAI mein aapka swagat hai ("Aapka Hisaab, Ab AI Ke Saath."). Aapki dukaan ya dairy ka naam kya hai?',
  expiredRestartAskShopName:
    'Aapka pichla session expire ho gaya tha, chaliye phir se shuru karte hain! Aapki dukaan ya dairy ka naam kya hai?',
  newBusinessAskShopName: 'Zaroor! Naye business ke liye aapki dukaan ya dairy ka naam kya hai?',
  invalidShopName: 'Kripya dukaan ka sahi naam likhein (1 se 80 aksharon ke beech).',
  askBusinessType: 'Aapka business kis type ka hai? Neeche se chunein:',
  invalidBusinessType: 'Kripya "Kirana" ya "Dairy" mein se ek chunein:',
  askFirstEntry(shopName: string, businessType?: 'shopkeeper' | 'dairy'): string {
    if (businessType === 'dairy') {
      return `Badhiya! "${shopName}" save ho gaya. Kya aap apna pehla doodh hisab likhna chahenge? (Jaise: "Ramesh ka subah 10 litre doodh likh do") Ya "skip" / "baad mein" likhein.`;
    }
    return `Badhiya! "${shopName}" save ho gaya. Kya aap apna pehla udhaar likhna chahenge? (Jaise: "Ramesh 500 udhaar") Ya "skip" / "baad mein" likhein.`;
  },
  completion(shopName: string, magicLinkUrl: string): string {
    return `Shabash! "${shopName}" HisabAI par tayyar hai. Dashboard kholne ke liye yeh link use karein (15 min valid): ${magicLinkUrl}`;
  },
  completionError:
    'Maaf kijiye, abhi account save karne mein dikkat aayi. Kripya thodi der baad dubara message bhejein.',
  existingSingleBusiness(businessName: string, magicLinkUrl: string): string {
    return `Namaste! Aapka business "${businessName}" pehle se registered hai. Dashboard kholne ke liye link: ${magicLinkUrl}\nNaya business jodne ke liye "naya business" likhein.`;
  },
  existingMultipleBusinesses(businessNames: string[]): string {
    const formatted = businessNames.map((name, idx) => `${idx + 1}. ${name}`).join('\n');
    return `Namaste! Aapke paas ${businessNames.length} businesses hain:\n${formatted}\nAap kis business par kaam karna chahte hain? (Naya business jodne ke liye "naya business" likhein.)`;
  },
} as const;
