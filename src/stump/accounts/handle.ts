// An account's handle is stored as its network names it; people read it with
// the '@' each network shows (a LinkedIn member and a Facebook Page are named, not handled).

const NAMED = ['linkedin', 'facebook']

export const shownHandle = (account: { network: string; handle: string }) =>
  NAMED.includes(account.network) ? account.handle : `@${account.handle.replace(/^@/, '')}`
