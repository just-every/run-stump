import { toolSchema } from '../actions/runner.ts'
import type { StumpTool } from '../actions/types.ts'
import { accountTools } from './accounts.ts'
import { brandTools } from './brand.ts'
import { calendarTools } from './calendar.ts'
import { dataTools } from './data.ts'
import { deskTool } from './desk.ts'
import { draftTools } from './drafts.ts'
import { engagementTools } from './engagement.ts'
import { findingsTools } from './findings.ts'
import { handoffTools } from './handoffs.ts'
import { ideaTools } from './ideas.ts'
import { importTools } from './import.ts'
import { inboxTools } from './inbox.ts'
import { itemTools } from './items.ts'
import { launchTools } from './launches.ts'
import { ledgerTools } from './ledger.ts'
import { linksTools } from './links.ts'
import { noticeTools } from './notices.ts'
import { pressTools } from './press.ts'
import { resultsTools } from './results.ts'
import { setupTools } from './setup.ts'
import { stackTools } from './stack.ts'
import { teamTools } from './team.ts'
import { venueTools } from './venues.ts'
import { watchesTools } from './watches.ts'

// Every area's tools, one line per area (src/stump/README.md).
const areaTools: readonly StumpTool[] = [
  ...accountTools,
  ...brandTools,
  ...calendarTools,
  ...dataTools,
  ...draftTools,
  ...engagementTools,
  ...findingsTools,
  ...handoffTools,
  ...ideaTools,
  ...importTools,
  ...inboxTools,
  ...itemTools,
  ...launchTools,
  ...ledgerTools,
  ...linksTools,
  ...noticeTools,
  ...pressTools,
  ...resultsTools,
  ...setupTools,
  ...stackTools,
  ...teamTools,
  ...venueTools,
  ...watchesTools,
]

// Every Stump tool. The person door and the MCP door both read this list; nothing else registers tools.
export const stumpTools: readonly StumpTool[] = [...areaTools, deskTool(areaTools)]

// A tool that declares one argument two ways fails here, when the Worker starts.
for (const tool of stumpTools) toolSchema(tool)
