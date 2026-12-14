import {
  OnboardingInputSchema,
  ShopNameSchema,
  type BusinessType,
  type OnboardingCollected,
  type OnboardingInput,
  type OnboardingState,
} from '@hisabai/shared';
import { BUSINESS_TYPE_BUTTONS, ONBOARDING_MESSAGES } from './messages.js';
import type { OnboardingSessionSnapshot, OnboardingTransitionResult } from './types.js';

export const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

function nextExpiry(now: Date): Date {
  return new Date(now.getTime() + SESSION_TTL_MS);
}

function isGreeting(value: string): boolean {
  return /^(hi|hello|hey|namaste|namaskar|start)$/i.test(value.trim());
}

function isSkip(value: string): boolean {
  return /^(skip|baad\s*mein|baad\s*me|later)$/i.test(value.trim());
}

function parseBusinessType(value: string): BusinessType | null {
  const normalized = value.trim().toLowerCase();
  if (normalized === 'shopkeeper' || normalized === 'kirana' || normalized === 'dukaan') {
    return 'shopkeeper';
  }
  if (normalized === 'dairy' || normalized === 'doodh') {
    return 'dairy';
  }
  return null;
}

function promptForState(
  state: OnboardingState,
  collected: OnboardingCollected,
): OnboardingTransitionResult['reply'] {
  switch (state) {
    case 'NEW':
    case 'ASK_SHOP_NAME':
      return {
        type: 'text',
        body: ONBOARDING_MESSAGES.welcomeAskShopName,
      };
    case 'ASK_BUSINESS_TYPE':
      return {
        type: 'buttons',
        body: ONBOARDING_MESSAGES.askBusinessType,
        buttons: BUSINESS_TYPE_BUTTONS,
      };
    case 'ASK_FIRST_ENTRY':
      return {
        type: 'text',
        body: ONBOARDING_MESSAGES.askFirstEntry(
          collected.shop_name ?? 'Aapki dukaan',
          collected.business_type,
        ),
      };
    case 'COMPLETED':
      return {
        type: 'text',
        body: ONBOARDING_MESSAGES.welcomeAskShopName,
      };
  }
}

export function transitionOnboarding(
  session: OnboardingSessionSnapshot | null,
  rawInput: OnboardingInput,
  now: Date = new Date(),
): OnboardingTransitionResult {
  const input = OnboardingInputSchema.parse(rawInput);
  const value = input.value.trim();
  const expiresAt = nextExpiry(now);

  const isExpired =
    session !== null &&
    session.expiresAt !== null &&
    session.expiresAt.getTime() <= now.getTime() &&
    session.state !== 'COMPLETED';

  if (isExpired) {
    const resetCollected: OnboardingCollected = {};
    return {
      reply: {
        type: 'text',
        body: ONBOARDING_MESSAGES.expiredRestartAskShopName,
      },
      nextState: 'ASK_SHOP_NAME',
      collected: resetCollected,
      effects: [
        {
          type: 'persist_session',
          state: 'ASK_SHOP_NAME',
          collected: resetCollected,
          expiresAt,
        },
      ],
    };
  }

  const currentState: OnboardingState = session?.state ?? 'NEW';
  const collected: OnboardingCollected = { ...(session?.collected ?? {}) };

  if (currentState === 'NEW') {
    return {
      reply: {
        type: 'text',
        body: ONBOARDING_MESSAGES.welcomeAskShopName,
      },
      nextState: 'ASK_SHOP_NAME',
      collected,
      effects: [
        {
          type: 'persist_session',
          state: 'ASK_SHOP_NAME',
          collected,
          expiresAt,
        },
      ],
    };
  }

  if (currentState === 'ASK_SHOP_NAME') {
    if (isGreeting(value)) {
      return {
        reply: promptForState('ASK_SHOP_NAME', collected),
        nextState: 'ASK_SHOP_NAME',
        collected,
        effects: [
          {
            type: 'persist_session',
            state: 'ASK_SHOP_NAME',
            collected,
            expiresAt,
          },
        ],
      };
    }

    const parsedShop = ShopNameSchema.safeParse(value);
    if (!parsedShop.success) {
      return {
        reply: {
          type: 'text',
          body: ONBOARDING_MESSAGES.invalidShopName,
        },
        nextState: 'ASK_SHOP_NAME',
        collected,
        effects: [
          {
            type: 'persist_session',
            state: 'ASK_SHOP_NAME',
            collected,
            expiresAt,
          },
        ],
      };
    }

    const updatedCollected: OnboardingCollected = {
      ...collected,
      shop_name: parsedShop.data,
    };

    return {
      reply: {
        type: 'buttons',
        body: ONBOARDING_MESSAGES.askBusinessType,
        buttons: BUSINESS_TYPE_BUTTONS,
      },
      nextState: 'ASK_BUSINESS_TYPE',
      collected: updatedCollected,
      effects: [
        {
          type: 'persist_session',
          state: 'ASK_BUSINESS_TYPE',
          collected: updatedCollected,
          expiresAt,
        },
      ],
    };
  }

  if (currentState === 'ASK_BUSINESS_TYPE') {
    if (isGreeting(value)) {
      return {
        reply: promptForState('ASK_BUSINESS_TYPE', collected),
        nextState: 'ASK_BUSINESS_TYPE',
        collected,
        effects: [
          {
            type: 'persist_session',
            state: 'ASK_BUSINESS_TYPE',
            collected,
            expiresAt,
          },
        ],
      };
    }

    const businessType = parseBusinessType(value);
    if (!businessType) {
      return {
        reply: {
          type: 'buttons',
          body: ONBOARDING_MESSAGES.invalidBusinessType,
          buttons: BUSINESS_TYPE_BUTTONS,
        },
        nextState: 'ASK_BUSINESS_TYPE',
        collected,
        effects: [
          {
            type: 'persist_session',
            state: 'ASK_BUSINESS_TYPE',
            collected,
            expiresAt,
          },
        ],
      };
    }

    const updatedCollected: OnboardingCollected = {
      ...collected,
      business_type: businessType,
    };

    return {
      reply: {
        type: 'text',
        body: ONBOARDING_MESSAGES.askFirstEntry(
          updatedCollected.shop_name ?? 'Aapki dukaan',
          updatedCollected.business_type,
        ),
      },
      nextState: 'ASK_FIRST_ENTRY',
      collected: updatedCollected,
      effects: [
        {
          type: 'persist_session',
          state: 'ASK_FIRST_ENTRY',
          collected: updatedCollected,
          expiresAt,
        },
      ],
    };
  }

  if (currentState === 'ASK_FIRST_ENTRY') {
    if (isGreeting(value)) {
      return {
        reply: promptForState('ASK_FIRST_ENTRY', collected),
        nextState: 'ASK_FIRST_ENTRY',
        collected,
        effects: [
          {
            type: 'persist_session',
            state: 'ASK_FIRST_ENTRY',
            collected,
            expiresAt,
          },
        ],
      };
    }

    const updatedCollected: OnboardingCollected = {
      ...collected,
      first_entry_text: isSkip(value) ? null : value,
    };

    return {
      reply: {
        type: 'text',
        body: 'Processing...',
      },
      nextState: 'COMPLETED',
      collected: updatedCollected,
      effects: [
        {
          type: 'persist_session',
          state: 'COMPLETED',
          collected: updatedCollected,
          expiresAt,
        },
        {
          type: 'complete_onboarding',
          collected: updatedCollected,
        },
      ],
    };
  }

  // Fallback for COMPLETED state if reached directly in pure state machine
  return {
    reply: promptForState('ASK_SHOP_NAME', {}),
    nextState: 'ASK_SHOP_NAME',
    collected: {},
    effects: [
      {
        type: 'persist_session',
        state: 'ASK_SHOP_NAME',
        collected: {},
        expiresAt,
      },
    ],
  };
}
