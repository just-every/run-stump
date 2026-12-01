// Discourse's public category, grouped search, latest topic and post stream payloads.
export function discourseEdge() {
  const url = 'https://forum.example.test'
  const at = new Date(Date.now() - 60_000).toISOString()
  const categories = [
    { id: 4, slug: 'community', name: 'Community', read_restricted: false, subcategory_list: [
      { id: 1, slug: 'support', name: 'Support', read_restricted: false },
    ] },
    { id: 2, slug: 'lounge', name: 'Lounge', read_restricted: false },
    { id: 3, slug: 'team-only', name: 'Team only', read_restricted: true },
  ]
  const topics = [
    { id: 30, slug: 'crm-setup', title: 'CRM setup', category_id: 1, tags: [{ id: 1, name: 'Integrations & setup', slug: 'integrations' }] },
    { id: 31, slug: 'crm-chat', title: 'CRM in the lounge', category_id: 2, tags: ['integrations'] },
    { id: 32, slug: 'crm-sales', title: 'CRM sales', category_id: 1, tags: ['sales'] },
    { id: 33, slug: 'summer-plans', title: 'Summer plans', category_id: 1, tags: ['integrations'] },
    { id: 34, slug: 'private-crm', title: 'Private CRM notes', category_id: 3, tags: ['integrations'] },
  ]
  const post = (id, topic_id, post_number, username, blurb) => ({ id, topic_id, post_number, username, blurb, created_at: at, like_count: 2 })
  const posts = [
    post(101, 30, 1, 'michelle', 'Which Orbit CRM integration works for a small team?'),
    post(102, 30, 4, 'sam', '<mark>Orbit CRM</mark> works for us.'),
    post(103, 31, 1, 'lounge-member', 'Orbit CRM outside Support.'),
    post(104, 32, 1, 'sales-member', 'Orbit CRM without the integrations tag.'),
    post(105, 33, 1, 'off-topic', 'Nothing about business software.'),
    post(106, 34, 1, 'team-member', 'Private notes for Orbit CRM.'),
    post(107, 30, 6, 'recruiter', 'Hiring for Orbit CRM support.'),
  ]
  const state = { requests: [], retryAfter: null, redirectToLogin: false }
  function edge(request) {
    const address = new URL(request.url)
    if (address.origin !== url) return null
    state.requests.push({ path: address.pathname, query: address.searchParams.get('q'), method: request.method,
      authenticated: ['cookie', 'authorization', 'api-key', 'api-username'].some(header => request.headers.has(header)) })
    if (state.redirectToLogin) return new Response(null, { status: 302, headers: { location: '/login' } })
    if (address.pathname === '/categories.json') return Response.json({ category_list: { categories } })
    if (address.pathname === '/search.json') {
      if (state.retryAfter) return Response.json({ error_type: 'rate_limit' }, { status: 429, headers: { 'retry-after': state.retryAfter } })
      if (address.searchParams.get('q').startsWith('no-such-match ')) {
        return Response.json({ posts: [], users: [], categories: [], tags: [], groups: [], grouped_search_result: {} })
      }
      // Return extra hits so the test has to exercise Stump's own category, tag and term checks.
      const blurbs = new Map([[102, 'Here is what worked for us...'], [107, '<mark>Orbit CRM</mark> support&hellip;']])
      return Response.json({ topics, posts: posts.map(item => ({ ...item, blurb: blurbs.get(item.id) ?? item.blurb })), grouped_search_result: { more_posts: false } })
    }
    if (address.pathname === '/c/support/1/l/latest.json') {
      return new Response(null, { status: 301, headers: { location: '/c/community/support/1/l/latest.json' } })
    }
    if (address.pathname === '/c/community/support/1/l/latest.json' || address.pathname === '/latest.json') {
      return Response.json({ topic_list: { topics } })
    }
    if (address.pathname === '/t/30.json' || address.pathname === '/t/33.json') {
      const topic = topics.find(item => address.pathname === `/t/${item.id}.json`)
      const topicPosts = posts.filter(item => item.topic_id === topic.id)
      return Response.json({ ...topic, post_stream: { posts: topicPosts.slice(0, 1).map(item => ({ ...item, cooked: `<p>${item.blurb}</p>` })),
        stream: topicPosts.map(item => item.id) } })
    }
    const stream = /^\/t\/(30|33)\/posts\.json$/.exec(address.pathname)
    if (stream) {
      const ids = address.searchParams.getAll('post_ids[]')
      return Response.json({ post_stream: { posts: posts.filter(item => item.topic_id === Number(stream[1]) && ids.includes(String(item.id)))
        .map(item => ({ ...item, cooked: `<p>${item.blurb}</p>` })) } })
    }
    return Response.json({ error_type: 'not_found' }, { status: 404 })
  }
  function movePost() {
    topics[0].slug = 'renamed-crm-setup'
    posts[1].post_number = 5
  }
  return { url, edge, state, movePost }
}
