import { type FormEvent, useCallback, useEffect, useState } from 'react';
import {
  UpdateBusinessBodySchema,
  type BusinessMemberItem,
  type UserLanguage,
} from '@hisabai/shared';
import { ListSkeleton } from '../components/Skeleton';
import { apiClient } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';

export function SettingsPage() {
  const { accessToken, activeBusinessId, activeMembership, me, role, refreshMe } = useAuth();
  const { lang, setLang, t } = useI18n();

  const [businessName, setBusinessName] = useState('');
  const [members, setMembers] = useState<BusinessMemberItem[]>([]);
  const [loadingMembers, setLoadingMembers] = useState(true);
  const [savingBusiness, setSavingBusiness] = useState(false);
  const [savingLang, setSavingLang] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const isOwner = role === 'owner';

  useEffect(() => {
    if (activeMembership?.business.name) {
      setBusinessName(activeMembership.business.name);
    }
  }, [activeMembership?.business.name]);

  const loadMembers = useCallback(async () => {
    if (!accessToken || !activeBusinessId) {
      setLoadingMembers(false);
      return;
    }

    setLoadingMembers(true);
    try {
      const res = await apiClient.getBusinessMembers(accessToken, activeBusinessId);
      setMembers(res.members);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to load staff list');
    } finally {
      setLoadingMembers(false);
    }
  }, [accessToken, activeBusinessId]);

  useEffect(() => {
    void loadMembers();
  }, [loadMembers]);

  async function handleSaveBusinessName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!accessToken || !activeBusinessId || !isOwner) {
      return;
    }

    setErrorMessage(null);
    setStatusMessage(null);

    const parsed = UpdateBusinessBodySchema.safeParse({ name: businessName });
    if (!parsed.success) {
      setErrorMessage(parsed.error.issues[0]?.message ?? 'Invalid business name');
      return;
    }

    setSavingBusiness(true);
    try {
      await apiClient.updateBusiness(accessToken, activeBusinessId, parsed.data);
      await refreshMe();
      setStatusMessage(t.settings.savedSuccess);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to update business');
    } finally {
      setSavingBusiness(false);
    }
  }

  async function handleLanguageChange(nextLang: UserLanguage) {
    setLang(nextLang);
    if (!accessToken) {
      return;
    }
    setSavingLang(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await apiClient.updateMe(accessToken, { language: nextLang });
      await refreshMe();
      setStatusMessage(t.settings.savedSuccess);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to update language');
    } finally {
      setSavingLang(false);
    }
  }

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold text-slate-900 sm:text-2xl">{t.settings.title}</h1>

      {statusMessage && (
        <p
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-900"
        >
          {statusMessage}
        </p>
      )}

      {errorMessage && (
        <p
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800"
        >
          {errorMessage}
        </p>
      )}

      {/* Business Profile */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
        <h2 className="text-base font-bold text-slate-900">{t.settings.businessProfile}</h2>

        <form onSubmit={(e) => void handleSaveBusinessName(e)} className="mt-4 space-y-4">
          <div>
            <label
              htmlFor="settings-business-name"
              className="block text-sm font-medium text-slate-700"
            >
              {t.settings.businessNameLabel}
            </label>
            <input
              id="settings-business-name"
              type="text"
              value={businessName}
              disabled={!isOwner}
              onChange={(e) => setBusinessName(e.target.value)}
              className="mt-1 block w-full max-w-md rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900 disabled:bg-slate-100"
            />
            {!isOwner && (
              <p className="mt-1 text-xs text-slate-600">{t.settings.ownerOnlyEditNote}</p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-4 text-sm sm:max-w-md">
            <div>
              <span className="block text-xs text-slate-600">{t.settings.businessTypeLabel}</span>
              <span className="font-semibold capitalize text-slate-900">
                {activeMembership?.business.business_type ?? '-'}
              </span>
            </div>
            <div>
              <span className="block text-xs text-slate-600">{t.settings.businessStatusLabel}</span>
              <span className="font-semibold capitalize text-slate-900">
                {activeMembership?.business.status ?? '-'}
              </span>
            </div>
          </div>

          {isOwner && (
            <button
              type="submit"
              disabled={savingBusiness}
              className="cursor-pointer rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
            >
              {savingBusiness ? t.common.saving : t.common.save}
            </button>
          )}
        </form>
      </section>

      {/* WhatsApp & Language */}
      <div className="grid gap-4 sm:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <h2 className="text-base font-bold text-slate-900">{t.settings.whatsappSection}</h2>
          <p className="mt-2 text-xs text-slate-600">{t.settings.linkedPhoneLabel}</p>
          <p className="mt-1 text-base font-bold text-slate-900">
            {me?.profile?.phone_e164 ?? me?.user.phone ?? '—'}
          </p>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <h2 className="text-base font-bold text-slate-900">{t.settings.languageSection}</h2>
          <p className="mt-1 text-xs text-slate-600">{t.settings.languageHelp}</p>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              disabled={savingLang}
              onClick={() => void handleLanguageChange('hinglish')}
              className={`cursor-pointer rounded-lg px-3.5 py-2 text-xs font-semibold ${
                lang === 'hinglish'
                  ? 'bg-emerald-700 text-white'
                  : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
              }`}
            >
              {t.common.hinglish}
            </button>
            <button
              type="button"
              disabled={savingLang}
              onClick={() => void handleLanguageChange('en')}
              className={`cursor-pointer rounded-lg px-3.5 py-2 text-xs font-semibold ${
                lang === 'en'
                  ? 'bg-emerald-700 text-white'
                  : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
              }`}
            >
              {t.common.english}
            </button>
          </div>
        </section>
      </div>

      {/* Staff List */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
        <h2 className="text-base font-bold text-slate-900">{t.settings.staffSection}</h2>
        {loadingMembers ? (
          <div className="mt-4">
            <ListSkeleton rows={3} />
          </div>
        ) : members.length === 0 ? (
          <p className="mt-4 text-sm text-slate-600">{t.settings.noMembers}</p>
        ) : (
          <ul className="mt-4 divide-y divide-slate-100">
            {members.map((member) => (
              <li key={member.id} className="flex items-center justify-between gap-3 py-3">
                <div>
                  <p className="text-sm font-bold text-slate-900">
                    {member.name ?? member.phone_e164}
                  </p>
                  <p className="text-xs text-slate-600">{member.phone_e164}</p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-900">
                    {t.roles[member.role]}
                  </span>
                  <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium capitalize text-slate-700">
                    {member.status}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export default SettingsPage;
