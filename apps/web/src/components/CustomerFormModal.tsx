import { type FormEvent, useEffect, useState } from 'react';
import {
  CreateCustomerBodySchema,
  UpdateCustomerBodySchema,
  type CreateCustomerBody,
  type CustomerWithBalance,
  type UpdateCustomerBody,
} from '@hisabai/shared';
import { useI18n } from '../lib/i18n';

interface CustomerFormModalProps {
  open: boolean;
  mode: 'create' | 'edit';
  initialCustomer?: CustomerWithBalance | null;
  onClose: () => void;
  onSubmit: (payload: CreateCustomerBody | UpdateCustomerBody) => Promise<void>;
}

export function CustomerFormModal({
  open,
  mode,
  initialCustomer,
  onClose,
  onSubmit,
}: CustomerFormModalProps) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) {
      return;
    }
    setName(mode === 'edit' && initialCustomer ? initialCustomer.name : '');
    setPhone(mode === 'edit' && initialCustomer?.phone ? initialCustomer.phone : '');
    setError(null);
  }, [open, mode, initialCustomer]);

  if (!open) {
    return null;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    const trimmedName = name.trim();
    const trimmedPhone = phone.trim();
    if (!trimmedName) {
      setError(t.customers.nameRequired);
      return;
    }

    const rawPayload = {
      name: trimmedName,
      phone: trimmedPhone ? trimmedPhone : mode === 'edit' ? null : undefined,
    };

    const parsed =
      mode === 'create'
        ? CreateCustomerBodySchema.safeParse(rawPayload)
        : UpdateCustomerBodySchema.safeParse(rawPayload);

    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Invalid customer details');
      return;
    }

    setSubmitting(true);
    try {
      await onSubmit(parsed.data);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save customer');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 p-0 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="customer-modal-title"
    >
      <div className="w-full max-w-md rounded-t-2xl bg-white p-6 shadow-xl sm:rounded-2xl">
        <div className="flex items-center justify-between">
          <h2 id="customer-modal-title" className="text-lg font-bold text-slate-900">
            {mode === 'create' ? t.customers.addCustomer : t.customers.editCustomer}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-sm font-medium text-slate-600 hover:bg-slate-100"
          >
            {t.common.close}
          </button>
        </div>

        <form noValidate onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-4">
          <div>
            <label htmlFor="customer-name" className="block text-sm font-medium text-slate-700">
              {t.customers.nameLabel}
            </label>
            <input
              id="customer-name"
              name="name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t.customers.namePlaceholder}
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/20 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="customer-phone" className="block text-sm font-medium text-slate-700">
              {t.customers.phoneLabel}
            </label>
            <input
              id="customer-phone"
              name="phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder={t.customers.phonePlaceholder}
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/20 focus:outline-none"
            />
          </div>

          {error && (
            <p
              role="alert"
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800"
            >
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100"
            >
              {t.common.cancel}
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="cursor-pointer rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
            >
              {submitting ? t.common.saving : t.common.save}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
