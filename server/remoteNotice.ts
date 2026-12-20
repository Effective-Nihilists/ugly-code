// A notice about phone access itself ("<name> is back online", and the offline
// notice): a push that opens the Phone access page, else an email through
// ugly.bot when no device took the push. Shared by the Node and Workers entries;
// each passes its own pushSend and sendEmailToUser.
import type { NoticeText } from './remoteRelay';

export interface NoticeDeps {
  /** Push to the user's devices, opening the `remote` page. */
  push(userId: string, text: NoticeText): Promise<{ sent: boolean }>;
  email(
    userId: string,
    mail: { subject: string; text: string; category: string },
  ): Promise<{ accepted: boolean }>;
}

/** Resolves to whether the notice went out by push or by email. Never throws. */
export function makeRemoteNotice(
  d: NoticeDeps,
): (userId: string, text: NoticeText) => Promise<boolean> {
  return async (userId, text) => {
    try {
      if ((await d.push(userId, text)).sent) return true;
    } catch (e) {
      console.error(
        '[remote] notice push failed',
        e instanceof Error ? e.message : String(e),
      );
    }
    try {
      const r = await d.email(userId, {
        subject: text.title,
        text: text.body,
        category: 'phone-access',
      });
      return r.accepted;
    } catch (e) {
      console.error(
        '[remote] notice email failed',
        e instanceof Error ? e.message : String(e),
      );
      return false;
    }
  };
}
