import { type FormEvent, useEffect, useState } from 'react';
import {
  CreateTransactionBodySchema,
  type BusinessRole,
  type CreateTransactionBody,
  type CustomerWithBalance,
} from '@hisabai/shared';
import { useI18n } from '../lib/i18n';

type CreatableTxType = 'CREDIT' | 'PAYMENT' | 'SALE' | 'ADJUSTMENT';

interface TransactionFormModalProps {
  open: boolean;
  role: BusinessRole | null;
  customers: CustomerWithBalance[];
  initialType?: CreatableTxType;
  initialCustomerId?: string;
  lockCustomer?: boolean;
  onClose: () => void;
  onSubmit: (body: CreateTransactionBody) => Promise<void>;
}

function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `web-${crypto.randomUUID()}`;
  }
  return `web-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function TransactionFormModal({
  open,
  role,
  customers,
  initialType = 'CREDIT',
  initialCustomerId = '',
  lockCustomer = false,
  onClose,
  onSubmit,
}: TransactionFormModalProps) {
  const { t } = useI18n();
  const canAdjust = role === 'owner' || role === 'manager';

  const [txType, setTxType] = useState<CreatableTxType>(initialType);
  const [customerId, setCustomerId] = useState(initialCustomerId);
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) {
      return;
    }
    const safeInitialType = initialType === 'ADJUSTMENT' && !canAdjust ? 'CREDIT' : initialType;
    setTxType(safeInitialType);
    setCustomerId(initialCustomerId);
    setAmount('');
    setDescription('');
    setError(null);
  }, [open, initialType, initialCustomerId, canAdjust]);

  if (!open) {
    return null;
  }

  const availableTypes: CreatableTxType[] = canAdjust
    ? ['CREDIT', 'PAYMENT', 'SALE', 'ADJUSTMENT']
    : ['CREDIT', 'PAYMENT', 'SALE'];

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    if (txType !== 'SALE' && !customerId) {
      setError(t.transactions.customerRequired);
      return;
    }

    if (txType === 'ADJUSTMENT' && !description.trim()) {
      setError(t.transactions.reasonRequired);
      return;
    }

    const parsed = CreateTransactionBodySchema.safeParse({
      customer_id: customerId || undefined,
      transaction_type: txType,
      amount: amount.trim(),
      description: description.trim() || undefined,
      idempotency_key: generateIdempotencyKey(),
    });

    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? t.transactions.amountInvalid);
      return;
    }

    setSubmitting(true);
    try {
      await onSubmit(parsed.data);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Transaction failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 p-0 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="tx-modal-title"
    >
      <div className="w-full max-w-md rounded-t-2xl bg-white p-6 shadow-xl sm:rounded-2xl">
        <div className="flex items-center justify-between">
          <h2 id="tx-modal-title" className="text-lg font-bold text-slate-900">
            {t.transactions.newTransaction}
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
            <label htmlFor="tx-type" className="block text-sm font-medium text-slate-700">
              {t.transactions.typeLabel}
            </label>
            <select
              id="tx-type"
              name="transaction_type"
              value={txType}
              onChange={(e) => setTxType(e.target.value as CreatableTxType)}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/20 focus:outline-none"
            >
              {availableTypes.map((typeOption) => (
                <option key={typeOption} value={typeOption}>
                  {t.transactions.types[typeOption]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="tx-customer" className="block text-sm font-medium text-slate-700">
              {t.transactions.customerLabel}
            </label>
            <select
              id="tx-customer"
              name="customer_id"
              value={customerId}
              disabled={lockCustomer}
              onChange={(e) => setCustomerId(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/20 focus:outline-none disabled:bg-slate-100"
            >
              <option value="">{t.transactions.selectCustomer}</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="tx-amount" className="block text-sm font-medium text-slate-700">
              {t.transactions.amountLabel}
            </label>
            <input
              id="tx-amount"
              name="amount"
              type="text"
              inputMode="decimal"
              required
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder={t.transactions.amountPlaceholder}
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-emerald-700 focus:ring-2 focus:ring-emerald-700/20 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="tx-description" className="block text-sm font-medium text-slate-700">
              {txType === 'ADJUSTMENT' ? t.transactions.reasonLabel : t.transactions.noteLabel}
            </label>
            <input
              id="tx-description"
              name="description"
              type="text"
              required={txType === 'ADJUSTMENT'}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t.transactions.notePlaceholder}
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
