export const isRuleWarning = (code: string) =>
  code === 'venue_rules_stale' || code === 'venue_rule_check_failed' || code === 'venue_rule_change_pending'
