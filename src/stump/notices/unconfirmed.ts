/** What is known of a post nobody confirmed, by the code its send ended with, so the mail, the tool and the post itself say the same. */
export function unconfirmedWords(network: string, code: string | null | undefined): string {
  switch (code) {
    case 'readback_failed':
    case 'published_not_listed': return `${network} took this post, but Stump could not read it back, so it is not confirmed.`
    case 'record_mismatch': return `${network} shows this post differently from what Stump sent, so it is not confirmed.`
    case 'send_interrupted':
    case 'interrupted': return `Stump was cut off while it sent this post to ${network}, so it may or may not be out.`
    default: return `${network} did not confirm this post, so it may or may not be out.`
  }
}
