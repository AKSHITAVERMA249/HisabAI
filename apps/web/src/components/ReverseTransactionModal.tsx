import { type FormEvent, useEffect, useState } from 'react';
import {
  ReverseTransactionBodySchema,
  type ReverseTransactionBody,
  type TransactionRecord,
} from '@hisabai/shared';
import { formatInr } from '../lib/format';
import { useI18n } from '../lib/i18n';

interface ReverseTransactionModalProps {
  open: boolean;
  transaction: TransactionRecord | null;
  onClose: () => void;
  onConfirm: (transactionId: string, body: ReverseTransactionBody) => Promise<void>;
}

function generateReverseIdempotencyKey(txId: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `rev-${txId.slice(0, 8)}-${rand}`;
}

export function ReverseTransactionModal({
  open,
  transaction,
  onClose,
  onConfirm,
}: ReverseTransactionModalProps) {
  const { t } = useI18n();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setReason('');
      setError(null);
    }
  }, [open, transaction?.id]);

  if (!open || !transaction) {
    return null;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!transaction) {
      return;
    }
    setError(null);

    if (!reason.trim()) {
      setError(t.transactions.reasonRequired);
      return;
    }

    const parsed = ReverseTransactionBodySchema.safeParse({
      idempotency_key: generateReverseIdempotencyKey(transaction.id),
      reason: reason.trim(),
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? t.transactions.reasonRequired);
      return;
    }

    setSubmitting(true);
    try {
      await onConfirm(transaction.id, parsed.data);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reversal failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 p-0 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="reverse-modal-title"
    >
      <div className="w-full max-w-md rounded-t-2xl bg-white p-6 shadow-xl sm:rounded-2xl">
        <div className="flex items-center justify-between">
          <h2 id="reverse-modal-title" className="text-lg font-bold text-slate-900">
            {t.transactions.reverseTitle}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-sm font-medium text-slate-600 hover:bg-slate-100"
          >
            {t.common.close}
          </button>
        </div>

        <p className="mt-2 text-sm text-slate-600">{t.transactions.reversePrompt}</p>
        <div className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-800">
          {t.transactions.types[transaction.transaction_type]} — {formatInr(transaction.amount)}
        </div>

        <form noValidate onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-4">
          <div>
            <label htmlFor="reverse-reason" className="block text-sm font-medium text-slate-700">
              {t.transactions.reverseReasonLabel}
            </label>
            <input
              id="reverse-reason"
              name="reason"
              type="text"
              required
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t.transactions.reverseReasonPlaceholder}
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-rose-700 focus:ring-2 focus:ring-rose-700/20 focus:outline-none"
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
              className="cursor-pointer rounded-lg bg-rose-700 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-800 disabled:opacity-60"
            >
              {submitting ? t.common.saving : t.transactions.reverseSubmit}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
