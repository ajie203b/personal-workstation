import type { PrivateToolsExtension } from './privateToolsContract'

export const privateTools: PrivateToolsExtension = {
  enabled: false,
  toolEntries: [],
  pageTitles: {},
  commandActions: [],
  presetSubscriptionMarkets: [],
  useToolBadges: () => ({}),
}
