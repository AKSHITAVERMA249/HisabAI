import type {
  OnboardingCollected,
  OnboardingInput,
  OnboardingReply,
  OnboardingState,
} from '@hisabai/shared';

export interface OnboardingSessionSnapshot {
  state: OnboardingState;
  collected: OnboardingCollected;
  expiresAt: Date | null;
}

export type OnboardingEffect =
  | {
      type: 'persist_session';
      state: OnboardingState;
      collected: OnboardingCollected;
      expiresAt: Date;
    }
  | {
      type: 'complete_onboarding';
      collected: OnboardingCollected;
    };

export interface OnboardingTransitionResult {
  reply: OnboardingReply;
  nextState: OnboardingState;
  collected: OnboardingCollected;
  effects: OnboardingEffect[];
}

export interface HandleOnboardingResult {
  reply: OnboardingReply;
  state: OnboardingState;
  magicLinkUrl?: string;
  businessId?: string;
  userId?: string;
  existingBusinesses?: Array<{ id: string; name: string }>;
}

export type { OnboardingInput };
