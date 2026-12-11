import type { BotCtx } from '../bot.js';
import { PaymentModel } from '../db/payments.js';
import type { UsersRepo } from '../db/users.js';

const STARS_AMOUNT = 199;
const PAYLOAD = 'sub:monthly';

export async function subscribeCommand(ctx: BotCtx): Promise<void> {
  if (!ctx.chat) return;
  await ctx.api.sendInvoice(
    ctx.chat.id,
    'Indonesian Bot — Monthly',
    'Unlimited scenarios for 30 days. One-time payment — it does not renew automatically.',
    PAYLOAD,
    'XTR',
    [{ label: 'Monthly', amount: STARS_AMOUNT }],
  );
}

export interface RecordPaymentInput {
  telegramId: number;
  telegramChargeId: string;
  starsAmount: number;
  payload: string;
  usersRepo: UsersRepo;
  now?: Date;
}

export async function recordSuccessfulPayment(input: RecordPaymentInput): Promise<boolean> {
  // idempotent: a redelivered update must not extend the period twice
  if (await PaymentModel.exists({ telegramChargeId: input.telegramChargeId })) return false;

  // paying again before the period ends extends it instead of discarding the remainder
  const now = input.now ?? new Date();
  const user = await input.usersRepo.getByTelegramId(input.telegramId);
  const paidUntil = user?.plan === 'paid' ? user.subscriptionPeriodEnd?.getTime() ?? 0 : 0;
  const periodEnd = new Date(Math.max(now.getTime(), paidUntil) + 30 * 24 * 60 * 60 * 1000);
  // promote first: if the payment row then fails to save, the user still has what they paid for
  await input.usersRepo.setPlanPaid(input.telegramId, {
    periodEnd,
    telegramStarsSubscriptionId: input.telegramChargeId,
  });
  try {
    await PaymentModel.create({
      telegramId: input.telegramId,
      telegramChargeId: input.telegramChargeId,
      starsAmount: input.starsAmount,
      payload: input.payload,
    });
  } catch (err: unknown) {
    // lost a race with a duplicate delivery: the other one recorded it
    if (!(typeof err === 'object' && err !== null && (err as { code?: number }).code === 11000)) throw err;
  }
  return true;
}
