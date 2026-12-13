import type { API } from 'homebridge';

import { DeviRegPlatform } from './platform.js';
import { PLATFORM_NAME } from './settings.js';

export default (api: API): void => {
  api.registerPlatform(PLATFORM_NAME, DeviRegPlatform);
};
