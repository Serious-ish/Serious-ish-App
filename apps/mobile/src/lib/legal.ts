import { Linking } from 'react-native';

// The Terms and Privacy Policy (PRD A02 and C08). They open in the phone's browser. The pages
// themselves are the founder's to publish after legal review (PRD 13) and must be live at these
// addresses before release.
export const legalUrls = {
  terms: 'https://serious-ish.com/terms',
  privacy: 'https://serious-ish.com/privacy',
} as const;

export const openLegal = (page: keyof typeof legalUrls) =>
  Linking.openURL(legalUrls[page]).catch(() => {});
