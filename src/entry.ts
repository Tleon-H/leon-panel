import { loadLegacyCustomAssets } from './utils/studio/customCode'

loadLegacyCustomAssets(window.location).then(() => import('./main'))
