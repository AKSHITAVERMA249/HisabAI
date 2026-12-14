import { describe, expect, it } from 'vitest';
import { ONBOARDING_MESSAGES } from '../modules/onboarding/messages.js';
import { SESSION_TTL_MS, transitionOnboarding } from '../modules/onboarding/stateMachine.js';

const PHONE = '+919876543210';
const NOW = new Date('2026-12-14T10:00:00.000Z');

describe('onboarding pure state machine', () => {
  it('completes happy path in 3 questions or fewer (NEW -> ASK_SHOP_NAME -> ASK_BUSINESS_TYPE -> ASK_FIRST_ENTRY -> COMPLETED)', () => {
    const s1 = transitionOnboarding(null, { phone_e164: PHONE, kind: 'text', value: 'Hi' }, NOW);
    expect(s1.nextState).toBe('ASK_SHOP_NAME');
    expect(s1.reply.type).toBe('text');

    const s2 = transitionOnboarding(
      {
        state: s1.nextState,
        collected: s1.collected,
        expiresAt: new Date(NOW.getTime() + SESSION_TTL_MS),
      },
      { phone_e164: PHONE, kind: 'text', value: '  Sharma Kirana  ' },
      NOW,
    );
    expect(s2.nextState).toBe('ASK_BUSINESS_TYPE');
    expect(s2.collected.shop_name).toBe('Sharma Kirana');
    expect(s2.reply.type).toBe('buttons');
    expect(s2.reply.buttons).toEqual([
      { id: 'shopkeeper', title: 'Kirana' },
      { id: 'dairy', title: 'Dairy' },
    ]);

    const s3 = transitionOnboarding(
      {
        state: s2.nextState,
        collected: s2.collected,
        expiresAt: new Date(NOW.getTime() + SESSION_TTL_MS),
      },
      { phone_e164: PHONE, kind: 'button', value: 'shopkeeper' },
      NOW,
    );
    expect(s3.nextState).toBe('ASK_FIRST_ENTRY');
    expect(s3.collected.business_type).toBe('shopkeeper');

    const s4 = transitionOnboarding(
      {
        state: s3.nextState,
        collected: s3.collected,
        expiresAt: new Date(NOW.getTime() + SESSION_TTL_MS),
      },
      { phone_e164: PHONE, kind: 'text', value: 'Ramesh 500 udhaar' },
      NOW,
    );
    expect(s4.nextState).toBe('COMPLETED');
    expect(s4.collected.first_entry_text).toBe('Ramesh 500 udhaar');
    expect(s4.effects.some((e) => e.type === 'complete_onboarding')).toBe(true);
  });

  it('supports skipping first entry via "skip" or "baad mein"', () => {
    const baseSession = {
      state: 'ASK_FIRST_ENTRY' as const,
      collected: { shop_name: 'Gopal Dairy', business_type: 'dairy' as const },
      expiresAt: new Date(NOW.getTime() + SESSION_TTL_MS),
    };

    const viaSkip = transitionOnboarding(
      baseSession,
      { phone_e164: PHONE, kind: 'text', value: 'skip' },
      NOW,
    );
    expect(viaSkip.nextState).toBe('COMPLETED');
    expect(viaSkip.collected.first_entry_text).toBeNull();

    const viaBaadMein = transitionOnboarding(
      baseSession,
      { phone_e164: PHONE, kind: 'text', value: '  Baad Mein  ' },
      NOW,
    );
    expect(viaBaadMein.nextState).toBe('COMPLETED');
    expect(viaBaadMein.collected.first_entry_text).toBeNull();
  });

  it('resumes an abandoned session from the stored state and collected fields', () => {
    const resumed = transitionOnboarding(
      {
        state: 'ASK_BUSINESS_TYPE',
        collected: { shop_name: 'Patel Dairy' },
        expiresAt: new Date(NOW.getTime() + 60_000),
      },
      { phone_e164: PHONE, kind: 'text', value: 'Dairy' },
      NOW,
    );

    expect(resumed.nextState).toBe('ASK_FIRST_ENTRY');
    expect(resumed.collected.shop_name).toBe('Patel Dairy');
    expect(resumed.collected.business_type).toBe('dairy');
  });

  it('restarts politely when an incomplete session is expired', () => {
    const expiredAt = new Date(NOW.getTime() - 1000);
    const restarted = transitionOnboarding(
      {
        state: 'ASK_BUSINESS_TYPE',
        collected: { shop_name: 'Old Shop' },
        expiresAt: expiredAt,
      },
      { phone_e164: PHONE, kind: 'text', value: 'Kirana' },
      NOW,
    );

    expect(restarted.nextState).toBe('ASK_SHOP_NAME');
    expect(restarted.collected).toEqual({});
    expect(restarted.reply.body).toBe(ONBOARDING_MESSAGES.expiredRestartAskShopName);
  });

  it('re-asks current question on duplicate "Hi" mid-flow without restarting', () => {
    const session = {
      state: 'ASK_BUSINESS_TYPE' as const,
      collected: { shop_name: 'Bhola Kirana' },
      expiresAt: new Date(NOW.getTime() + SESSION_TTL_MS),
    };

    const dupHi = transitionOnboarding(
      session,
      { phone_e164: PHONE, kind: 'text', value: 'Hi' },
      NOW,
    );
    expect(dupHi.nextState).toBe('ASK_BUSINESS_TYPE');
    expect(dupHi.collected.shop_name).toBe('Bhola Kirana');
    expect(dupHi.reply.type).toBe('buttons');
    expect(dupHi.reply.body).toBe(ONBOARDING_MESSAGES.askBusinessType);
  });

  it('rejects empty or >80-char shop names while staying in ASK_SHOP_NAME', () => {
    const session = {
      state: 'ASK_SHOP_NAME' as const,
      collected: {},
      expiresAt: new Date(NOW.getTime() + SESSION_TTL_MS),
    };

    const blank = transitionOnboarding(
      session,
      { phone_e164: PHONE, kind: 'text', value: '   ' },
      NOW,
    );
    expect(blank.nextState).toBe('ASK_SHOP_NAME');
    expect(blank.reply.body).toBe(ONBOARDING_MESSAGES.invalidShopName);

    const tooLong = transitionOnboarding(
      session,
      { phone_e164: PHONE, kind: 'text', value: 'a'.repeat(81) },
      NOW,
    );
    expect(tooLong.nextState).toBe('ASK_SHOP_NAME');
    expect(tooLong.reply.body).toBe(ONBOARDING_MESSAGES.invalidShopName);
  });

  it('handles both button and text inputs for business type and rejects invalid choices', () => {
    const session = {
      state: 'ASK_BUSINESS_TYPE' as const,
      collected: { shop_name: 'Kisan Store' },
      expiresAt: new Date(NOW.getTime() + SESSION_TTL_MS),
    };

    const invalid = transitionOnboarding(
      session,
      { phone_e164: PHONE, kind: 'text', value: 'Hardware' },
      NOW,
    );
    expect(invalid.nextState).toBe('ASK_BUSINESS_TYPE');
    expect(invalid.reply.body).toBe(ONBOARDING_MESSAGES.invalidBusinessType);

    const viaText = transitionOnboarding(
      session,
      { phone_e164: PHONE, kind: 'text', value: 'kirana' },
      NOW,
    );
    expect(viaText.nextState).toBe('ASK_FIRST_ENTRY');
    expect(viaText.collected.business_type).toBe('shopkeeper');

    const viaButton = transitionOnboarding(
      session,
      { phone_e164: PHONE, kind: 'button', value: 'dairy' },
      NOW,
    );
    expect(viaButton.nextState).toBe('ASK_FIRST_ENTRY');
    expect(viaButton.collected.business_type).toBe('dairy');
  });
});
