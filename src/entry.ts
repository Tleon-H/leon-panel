import { loadLegacyCustomAssets } from './utils/studio/customCode'
import { prefetchHomeRoute } from './router'
import { bootstrap } from './main'

void loadLegacyCustomAssets(window.location)
void prefetchHomeRoute(window.location)
void bootstrap()
