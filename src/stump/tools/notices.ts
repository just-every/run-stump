import type { StumpTool } from '../actions/types.ts'
import { listNotices, setMail } from '../notices/list.ts'
import { EVERYONE } from '../people/roles.ts'

export const noticeTools: StumpTool[] = [{
  name: 'stump.calendar.notices', title: 'See what needs a person',
  description: 'List the posts that failed, are not confirmed or are held, the accounts that must be connected again while posts wait, and the requests to post that wait for a yes, each with what to press, a link and whether a mail already told the person. mail says whether anybody is told at all: when it is not_set_up, off_for_you or refused, tell the person you work for yourself. Reading changes nothing.',
  scope: 'stump:calendar', classes: ['standard'], clauses: ['STUMP-PUBLISH-006'],
  actions: {
    list: {
      roles: EVERYONE, read: true,
      classify: () => [{ class: 'standard', facts: { measure: 0 } }],
      run: (_args, ctx) => listNotices(ctx),
    },
    // Each person decides about their own mail; an agent that could switch it off could hide what it did.
    set_mail: {
      roles: EVERYONE, personOnly: true,
      properties: { on: { type: 'boolean' } }, required: ['on'],
      classify: () => [{ class: 'standard', facts: { measure: 1 } }],
      run: (args, ctx) => setMail(ctx, args.on === true),
    },
  },
}]
