import { describe, expect, it, mock } from 'bun:test';
import { type Mailer, dispatchEmail, drainBackgroundEmails, maskEmail } from '@/lib/mailer';

describe('mailer queue and masking', () => {
  it('masks email addresses safely for logs', () => {
    expect(maskEmail('ada@example.com')).toBe('a***@example.com');
    expect(maskEmail('invalid')).toBe('***');
  });

  it('drains async background emails and invokes onFailure compensation when send fails', async () => {
    let delivered = false;
    const okMailer: Mailer = {
      async send() {
        await new Promise((resolve) => setTimeout(resolve, 15));
        delivered = true;
      },
    };
    await dispatchEmail(
      okMailer,
      { to: 'a@example.com', subject: 'hi', text: 'hi', html: '<p>hi</p>' },
      { sync: false },
    );
    await drainBackgroundEmails(1000);
    expect(delivered).toBe(true);

    const onFailure = mock();
    const failMailer: Mailer = {
      async send() {
        throw new Error('smtp down');
      },
    };
    await dispatchEmail(
      failMailer,
      { to: 'a@example.com', subject: 'hi', text: 'hi', html: '<p>hi</p>' },
      { sync: false, onFailure },
    );
    await drainBackgroundEmails(1000);
    expect(onFailure).toHaveBeenCalledTimes(1);
  });
});
