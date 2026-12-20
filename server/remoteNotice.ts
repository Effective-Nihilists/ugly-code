// A notice about phone access itself ("<name> is back online", and the offline
// notice): a push that opens the Phone access page, else an email through
// ugly.bot when no device took the push. Shared by the Node and Workers entries;
// each passes its own pushSend and sendEmailToUser.
import type { NoticeText } from './remoteRelay';

/** The fields of ugly-app's `SendEmailToUserOptions` a notice sets. */
export interface NoticeMail {
  subject: string;
  text: string;
  category: string;
  transactional?: boolean;
  links?: { label: string; url: string }[];
}

export interface NoticeDeps {
  /** Push to the user's devices, opening the `remote` page. */
  push(userId: string, text: NoticeText): Promise<{ sent: boolean }>;
  email(userId: string, mail: NoticeMail): Promise<{ accepted: boolean }>;
}

/** Email fields beyond the title and body. */
export type NoticeMailExtras = Omit<NoticeMail, 'subject' | 'text'>;

const DEFAULT_MAIL: NoticeMailExtras = { category: 'phone-access' };

/** The offline notice's email: transactional (no unsubscribe footer), one link. */
export const OFFLINE_MAIL: NoticeMailExtras = {
  category: 'code-offline',
  transactional: true,
  links: [{ label: 'Open phone access', url: 'https://code.ugly.bot/remote' }],
};

/** Says how the notice went out: push, email, or none. Never throws. */
export async function sendRemoteNotice(
  d: NoticeDeps,
  userId: string,
  text: NoticeText,
  mail: NoticeMailExtras = DEFAULT_MAIL,
): Promise<'push' | 'email' | 'none'> {
  try {
    if ((await d.push(userId, text)).sent) return 'push';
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
      ...mail,
    });
    return r.accepted ? 'email' : 'none';
  } catch (e) {
    console.error(
      '[remote] notice email failed',
      e instanceof Error ? e.message : String(e),
    );
    return 'none';
  }
}

/** Resolves to whether the notice went out by push or by email. Never throws. */
export function makeRemoteNotice(
  d: NoticeDeps,
): (userId: string, text: NoticeText) => Promise<boolean> {
  return async (userId, text) =>
    (await sendRemoteNotice(d, userId, text)) !== 'none';
}
