export const siteFonts = [
  ['@fontsource/instrument-sans', 'instrument-sans-latin-400-normal.woff2'],
  ['@fontsource/instrument-sans', 'instrument-sans-latin-600-normal.woff2'],
  ['@fontsource/instrument-serif', 'instrument-serif-latin-400-normal.woff2'],
  ['@fontsource-variable/montserrat', 'montserrat-latin-wght-normal.woff2'],
  ['@fontsource/cormorant-garamond', 'cormorant-garamond-latin-500-normal.woff2'],
] as const;
export const fontLicenses = [
  ['@fontsource/instrument-sans', 'instrument-sans-OFL.txt'],
  ['@fontsource/instrument-serif', 'instrument-serif-OFL.txt'],
  ['@fontsource-variable/montserrat', 'montserrat-OFL.txt'],
  ['@fontsource/cormorant-garamond', 'cormorant-garamond-OFL.txt'],
] as const;
export const staticSiteAssets = ['site.css', 'consent.js', 'navigation.js', ...siteFonts.map(([, file]) => file), ...fontLicenses.map(([, file]) => file)];
