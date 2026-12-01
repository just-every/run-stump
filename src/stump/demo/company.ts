import { CAMPAIGN, CLAIM, CLAIM_TEXT, COMPETITORS, DAY, DISCLOSURE, PRODUCT, PROOF, SITE, TEAMMATE, type Sample } from './types.ts'

export async function seedCompany({ add, owner, now, stamp }: Sample, ownerEmail: string) {
  const team = [
    { id: owner, email: ownerEmail, name: 'Elena Park', role: 'owner', connection: 'founder', joined: now - 45 * DAY },
    { id: TEAMMATE, email: 'nadia@juniper-fieldwork.example', name: 'Nadia Flores', role: 'editor', connection: 'employee', joined: now - 21 * DAY },
    { id: 'demo-jamie-ellis', email: 'jamie@juniper-fieldwork.example', name: 'Jamie Ellis', role: 'viewer', connection: 'contractor', joined: now - 8 * DAY },
  ]
  for (const person of team) {
    if (person.id !== owner) {
      add('oa_operators', {
        id: person.id, email: person.email, display_name: person.name, role: 'member', status: 'active',
        created_at: person.joined, last_signin_at: person.joined,
      })
    }
    add('stump_people', {
      id: person.id, email: person.email, display_name: person.name, role: person.role, connection: person.connection,
      disclosure_lines: JSON.stringify(person.role === 'owner' ? [DISCLOSURE] : []), joined_at: person.joined,
    })
    add('stump_team_history', {
      id: `demo-team-${person.role}`, action: person.role === 'owner' ? 'owner_setup' : 'accepted',
      person_id: person.id, email: person.email, actor_id: person.id, at: person.joined,
    })
  }

  add('stump_products', {
    id: PRODUCT, name: 'Juniper Calendar', description: 'A shared booking calendar for small field-service teams.',
    audience: 'Operations leads at repair, inspection and installation companies.',
    urls: JSON.stringify([SITE]), names: JSON.stringify(['Juniper Calendar']), competitors: JSON.stringify(COMPETITORS), url: SITE,
    use_words: JSON.stringify(['visit', 'crew', 'booking']), avoid_words: JSON.stringify(['effortless', 'guaranteed']),
    tone: JSON.stringify('Plainspoken and specific. Describe the work the crew does.'),
    ...stamp,
  })
  add('stump_claims', {
    id: CLAIM, product_id: PRODUCT, kind: 'allowed', text: CLAIM_TEXT,
    proof: JSON.stringify(PROOF), owner_id: owner, review_on: new Date(now + 45 * DAY).toISOString().slice(0, 10), ...stamp,
  })
  add('stump_campaigns', {
    id: 'demo-calendar-export', product_id: PRODUCT, name: 'Calendar export', goal: 'Help field crews take tomorrow’s bookings with them.',
    starts_on: new Date(now - 7 * DAY).toISOString().slice(0, 10), ends_on: new Date(now + 7 * DAY).toISOString().slice(0, 10),
    utm_campaign: CAMPAIGN, created_by: owner, created_at: now,
  }, ['utm_campaign'])
  add('stump_claims', {
    id: 'demo-no-show-guarantee', product_id: PRODUCT, kind: 'banned', text: 'Never miss a visit again',
    reason: 'Reminders cannot guarantee that a customer or crew will show up.', owner_id: owner, ...stamp,
  })
  add('stump_voice_guides', {
    id: 'demo-elena-voice', person_id: owner, state: 'active',
    samples: JSON.stringify(['A crew lead asked for one printable view of tomorrow’s visits. Here’s what we changed.']),
    do_list: JSON.stringify(['Start with the task someone is trying to finish.']),
    dont_list: JSON.stringify(['Promise outcomes we have not measured.']), ...stamp,
  })

  add('stump_link_rules', {
    id: 'rules', own_domains: JSON.stringify([new URL(SITE).hostname]),
    mediums: JSON.stringify({ published: 'social', handoff: 'community' }), updated_by: owner, updated_at: now,
  })
  // Keep a revocable demonstration entry without issuing or disclosing a bearer token.
  const hash = await crypto.subtle.digest('SHA-256', crypto.getRandomValues(new Uint8Array(32)))
  add('stump_agent_credentials', {
    client_id: 'demo-release-notes-assistant', person_id: owner, name: 'Release notes assistant (sample)',
    token_hash: Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join(''), created_at: now - 3 * DAY,
  }, ['client_id'])
}
