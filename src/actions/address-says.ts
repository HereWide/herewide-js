/** What an address says of what was done. Used where your website runs (website.ts) and where the installer reads your code (discover-answers.ts): the same words. */

/** Names that say that it was done, whatever else the address says: ?booked=AB1&problem=no-phone-number. */
export const SAYS_DONE = /^(?:booked|done|success(?:ful)?|ok|saved|created|confirmed|placed|paid|sent|thanks|thank[-_]?you|(?:order|booking)(?:[-_]?(?:id|ref(?:erence)?|no|number))?|ref(?:erence)?)$/i;
/** Sent to sign in: usually not done, but a changed password ends there too. */
export const TO_SIGN_IN = /(?:^|\/)(?:log-?in|sign-?in|auth)(?:\/|$)/i;
