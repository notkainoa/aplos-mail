/** The provider conformance suite against the Google provider on the emulator (`google.ts`). */
import { makeGoogle } from './google';
import { runProviderConformance } from './suite';

runProviderConformance(makeGoogle);
