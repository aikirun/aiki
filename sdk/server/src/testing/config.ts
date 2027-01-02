import { asConfigProvider } from "@aikirun/lib/config";

import { defaultServerHandlerConfig } from "../config";

export const handlerConfigProvider = asConfigProvider(() => defaultServerHandlerConfig);
