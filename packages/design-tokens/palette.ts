// The ONLY place colour values may appear (TRD 2.6 and 3.2, Frontend Specification v1.5 8.1).
// Values are Frontend Specification v1.5 sections 02 to 04 and the final Colour Palette.
// Mobile reads this through apps/mobile/src/theme; the moderation page reads the CSS variables
// that build-css.ts generates from it.

export type ThemeMode = 'light' | 'dark';
export type ThemePreference = ThemeMode | 'system';

// 02: 20 colour tokens, 6 glass and overlay tokens, and depth, in both themes.
export const palette = {
  light: {
    brand: '#A62625',
    brandh: '#721918',
    brandink: '#A62625',
    onbrand: '#FBF4F4',
    secondary: '#C16867',
    accent: '#F5D8D5',
    bg: '#FFFFFF',
    raise: '#FFFFFF',
    elev: '#FBF4F4',
    surf: '#F5D8D5',
    skel: '#F1DDDD',
    ink: '#361616',
    muted: '#886363',
    line: '#E9D2D2',
    ok: '#2F9E44',
    okink: '#16682A',
    ver: '#2F80ED',
    verink: '#175FBD',
    warn: '#D9822B',
    err: '#B3261E',
    glass: 'rgba(251,244,244,.86)',
    glassdeep: 'rgba(251,244,244,.95)',
    glassline: 'rgba(54,22,22,.14)',
    glasstext: '#361616',
    scrim: 'rgba(54,22,22,.55)',
    sheen: 'rgba(43,23,18,.05)',
    shc: '54 22 22',
    shk: 1,
    raiseline: 'none',
  },
  dark: {
    brand: '#CE4746',
    brandh: '#CA7372',
    brandink: '#E58A89',
    onbrand: '#FFFFFF',
    secondary: '#CA7372',
    accent: '#D49B9B',
    bg: '#141010',
    raise: '#2B2121',
    elev: '#211C1C',
    surf: '#302221',
    skel: '#2A2222',
    ink: '#F3F1F1',
    muted: '#A59797',
    line: '#3D3333',
    ok: '#46C15D',
    okink: '#46C15D',
    ver: '#5B9BF5',
    verink: '#5B9BF5',
    warn: '#E8974A',
    err: '#E0453A',
    glass: 'rgba(48,34,33,.62)',
    glassdeep: 'rgba(20,16,16,.93)',
    glassline: 'rgba(255,255,255,.14)',
    glasstext: '#F3E9E6',
    scrim: 'rgba(0,0,0,.66)',
    sheen: 'rgba(255,255,255,.05)',
    shc: '0 0 0',
    shk: 5.5,
    raiseline: 'inset 0 1px 0 rgba(255,255,255,.07)',
  },
} as const;

export type Theme = (typeof palette)[ThemeMode];
export type ColourToken = keyof Theme;

// 2.5: fixed photo constants, the same in both themes.
export const photo = {
  offWhite: '#FFF6F4',
  chip: 'rgba(255,255,255,.16)',
  chipBlur: 16,
  chipEdge: 'rgba(255,255,255,.26)',
  // 2.8 (FE-23): the solid tint over the photo shade where blur is off or slow.
  chipFallback: 'rgba(255,255,255,.24)',
  tag: 'rgba(255,255,255,.9)',
  remove: 'rgba(255,255,255,.88)',
  shade: 'rgba(16,8,6,.28)',
  splashRed: '#A62625',
} as const;

// The deck's words on a photo card, and its shadows there: the same in both themes.
export const onPhotoWhite = '#FFFFFF';
export const photoDepth = {
  card: '0 20px 44px rgba(16,8,6,.3)',
  tag: 'inset 0 1px 0 rgba(255,255,255,.22)',
  round: '0 6px 16px rgba(16,8,6,.18)',
  // Discover's stack: the top card, the two behind it, and the buttons on it.
  top: '0 20px 44px rgba(16,8,6,.34)',
  behind: '0 18px 40px rgba(20,10,8,.28)',
  action: 'inset 0 1px 0 rgba(255,255,255,.28), 0 10px 24px rgba(16,8,6,.18)',
  superLike: '0 12px 28px rgba(16,8,6,.3)',
} as const;

// What Discover draws on a card besides the words: the red New here tag, and the stamps that fade in
// as it is dragged.
export const onCard = {
  // The round buttons, a little brighter than the tags.
  button: 'rgba(255,255,255,.18)',
  buttonEdge: 'rgba(255,255,255,.3)',
  newHere: 'rgba(166,38,37,.94)',
  like: { edge: '#FFFFFF', fill: 'rgba(166,38,37,.55)' },
  pass: { edge: 'rgba(255,255,255,.85)', fill: 'rgba(54,22,22,.45)' },
  superLike: { edge: '#FFFFFF', fill: 'rgba(166,38,37,.88)' },
  // The shadow the cross and the heart cast on their buttons.
  passShadow: 'rgba(54,22,22,.45)',
  likeShadow: 'rgba(114,25,24,.3)',
  shine: '#FFFFFF',
  // Under the band, over the whole card.
  shade: 'linear-gradient(to top, rgba(16,8,6,.28) 0%, rgba(16,8,6,0) 45%)',
} as const;

// The bar of buttons over a full profile.
export const profileBar = {
  shadow: '0 14px 38px rgba(16,8,6,.18)',
  superLike: `0 10px 24px rgba(166,38,37,.3)`,
  passShadow: 'rgba(54,22,22,.18)',
  likeShadow: 'rgba(114,25,24,.4)',
} as const;

// The red ball behind the logo on Discover's empty card.
export const logoBall = {
  fill: 'radial-gradient(circle at 32% 28%, #D46B6A 0%, #A62625 58%, #721918 100%)',
  glow: '0 12px 26px rgba(166,38,37,.28)',
} as const;

// The red ball at the top of the contact screens, and the glow behind them.
export const contactBall = {
  fill: 'radial-gradient(circle at 32% 28%, #D46B6A 0%, #A62625 55%, #721918 100%)',
  glow: '0 14px 30px rgba(166,38,37,.32), inset 0 1px 1px rgba(255,255,255,.35)',
} as const;
export const contactGlow = (surf: string, clear: string) =>
  `radial-gradient(120% 44% at 50% -6%, ${surf} 0%, ${clear} 70%)`;

// Behind the two hearts on the match screen.
export const matchGlow = (surf: string, clear: string) =>
  `radial-gradient(120% 55% at 50% 30%, ${surf} 0%, ${clear} 70%)`;

// The deck's frosted band over the bottom of a photo card, under the words. height is its part of the
// card; layers are blurs in points, one over the other, each with how it fades in; tint is [position,
// alpha] of a colour taken from the photo itself, which fades in with the blur unless it is over it
// (tintOver). dark is the colour until the photo is read.
const fadeIn = [
  [0, 0],
  [0.12, 0.35],
  [0.34, 1],
] as const;
export const photoBand = {
  dark: [38, 20, 19],
  card: {
    height: 0.34,
    layers: [{ blur: 22, fade: fadeIn }],
    saturate: 1.5,
    tint: [
      [0, 0],
      [0.34, 0.24],
      [1, 0.58],
    ],
  },
  profile: {
    height: 0.34,
    layers: [{ blur: 24, fade: fadeIn }],
    saturate: 1.45,
    tint: [
      [0, 0],
      [0.3, 0.52],
      [1, 0.86],
    ],
  },
  // Over a review tile, which has no photo to darken it.
  tile: {
    height: 0.34,
    layers: [{ blur: 0, fade: fadeIn }],
    saturate: 1,
    tint: [
      [0, 0],
      [0.34, 0.5],
      [1, 0.86],
    ],
  },
  // Discover: taller, and the blur grows on the way down. The deck's two lightest blurs are too fine for
  // the band, so the photo itself is softened there, in steps from these places down.
  stack: {
    height: 0.5,
    soft: { blur: 6, steps: [0.1, 0.2, 0.3], opacity: 0.6 },
    layers: [
      {
        blur: 14,
        fade: [
          [0.36, 0],
          [0.66, 1],
        ],
      },
      {
        blur: 28,
        fade: [
          [0.54, 0],
          [0.82, 1],
        ],
      },
    ],
    // The deck brightens each layer, which here would only bring out the rounding of the photo's colours.
    saturate: 1,
    // onCard.shade, which the deck blurs along with the photo.
    shade: { colour: [16, 8, 6], alpha: 0.28, height: 0.45 },
    tint: [
      [0, 0],
      [0.22, 0.08],
      [0.48, 0.34],
      [0.74, 0.62],
      [1, 0.74],
    ],
    tintOver: true,
  },
} as const;

// The deck's red glow under brand buttons, selected chips and plus badges, the same in both themes.
const redGlow = (alpha: number) => `rgba(166,38,37,${alpha})`;

// The shadows of the illustration on Welcome (deck 01).
export const artShadow = { phone: '#361616', heart: '#A62625' } as const;

// Google's four-colour "G" (FT-015), as the deck draws it. Not part of our palette.
export const googleLogo = {
  yellow: '#FFC107',
  red: '#FF3D00',
  green: '#4CAF50',
  blue: '#1976D2',
} as const;

// Colour Palette: glass panels (--glass, --glassdeep) blur by 18 points.
export const glassBlur = 18;

// 2.5: gradients. Locations are 0 to 1; the like heart's middle stop sits at 55%.
export const gradient = {
  likeHeart: { colors: ['#EDA5A3', '#D46B6A', '#B23B3A'], locations: [0, 0.55, 1] },
  passCross: { colors: ['#FFFFFF', '#EDE4E3'], locations: [0, 1] },
  // On the full profile's bar.
  profileHeart: { colors: ['#E9AFAD', '#C16867'], locations: [0, 1] },
} as const;

// 2.5: the blush glow at the top of every screen. Pass the theme's --surf (or 'var(--surf)').
export const screenGlow = (surf: string, clear = 'rgba(245,216,213,0)', height = 42) =>
  `radial-gradient(130% ${height}% at 50% -4%, ${surf} 0%, ${clear} 72%)`;

// On a full profile it lies behind the words instead.
export const profileGlow = (surf: string, clear: string) =>
  `radial-gradient(130% 40% at 50% 62%, ${surf} 0%, ${clear} 70%)`;

// Behind Edit profile's Save button, over the answers as they scroll by.
// Filters: a slider's track. It takes the deck's picture, where the empty part is a neutral grey.
export const sliderTrack = {
  light: { empty: '#EFEFEF', edge: '#B2B2B2', filledEdge: '#564646' },
  dark: { empty: '#3B3B3B', edge: '#858585', filledEdge: '#858585' },
} as const;

export const footerFade = (bg: string) => `linear-gradient(to top, ${bg} 55%, ${bg}00)`;

// The soft light behind the illustration on Welcome (deck 01).
export const screenHalo = (surf: string, clear: string) =>
  `radial-gradient(circle, ${surf} 0%, ${clear} 68%)`;

// 2.8: a phone that reports no scheme falls back to light.
export const resolveMode = (pref: ThemePreference, system?: ThemeMode | null): ThemeMode =>
  pref === 'system' ? (system ?? 'light') : pref;

// 2.5: shadow = rgb(shc / (alpha x shk)). Write each shadow once with its light-theme alpha.
export const shadow = (t: Theme, alpha: number) =>
  `rgba(${t.shc.split(' ').join(',')},${Math.min(1, alpha * t.shk)})`;

// The deck's own shadows, one name per kind of surface. Outlines are inset shadows, as in the deck,
// so a focused field never changes size.
export const depth = (t: Theme) => {
  const drop = (y: number, blur: number, alpha: number) => `0 ${y}px ${blur}px ${shadow(t, alpha)}`;
  const edge = t.raiseline === 'none' ? '' : `${t.raiseline}, `;
  const outline = (width: number, colour: string) => `inset 0 0 0 ${width}px ${colour}`;
  return {
    chip: `${drop(1, 2, 0.06)}, ${drop(4, 12, 0.07)}`,
    counter: `${drop(1, 2, 0.06)}, ${drop(6, 14, 0.08)}`,
    pill: `${edge}${drop(1, 2, 0.06)}, ${drop(8, 20, 0.08)}`,
    empty: `${edge}${drop(1, 2, 0.05)}, ${drop(14, 34, 0.08)}`,
    dialog: `${edge}${drop(2, 4, 0.08)}, ${drop(24, 60, 0.22)}`,
    glass: `${edge}${drop(1, 2, 0.05)}, ${drop(10, 28, 0.07)}`,
    photo: `${edge}${drop(1, 2, 0.06)}, ${drop(10, 24, 0.14)}`,
    hero: `${edge}${drop(2, 4, 0.06)}, ${drop(20, 44, 0.16)}`,
    picture: `${edge}${drop(2, 4, 0.05)}, ${drop(16, 36, 0.12)}`,
    section: `${edge}${drop(1, 2, 0.05)}, ${drop(10, 28, 0.06)}`,
    tag: `${edge}${drop(1, 2, 0.06)}, ${drop(4, 12, 0.06)}`,
    action: `${edge}${drop(1, 2, 0.08)}, ${drop(6, 16, 0.1)}`,
    lifted: `${edge}${drop(18, 36, 0.28)}`,
    digit: `${drop(1, 2, 0.06)}, ${drop(8, 20, 0.1)}`,
    field: outline(1, t.line),
    pillField: `${edge}${drop(1, 2, 0.05)}, ${drop(8, 22, 0.06)}`,
    status: `${edge}${drop(1, 2, 0.05)}, ${drop(6, 14, 0.05)}`,
    country: `${outline(1, t.line)}, ${drop(4, 12, 0.05)}`,
    focus: `${outline(1.5, t.brand)}, ${drop(6, 16, 0.08)}`,
    error: outline(1.5, t.err),
    // Edit profile and the Profile tab.
    smallChip: `${drop(1, 2, 0.06)}, ${drop(4, 12, 0.06)}`,
    tile: `${edge}${drop(1, 2, 0.05)}, ${drop(8, 20, 0.07)}`,
    portrait: `${edge}${drop(14, 34, 0.16)}`,
    edit: `0 10px 22px ${redGlow(0.28)}`,
    save: `0 12px 26px ${redGlow(0.28)}`,
    button: `0 12px 26px ${redGlow(0.3)}`,
    small: `0 6px 14px ${redGlow(0.28)}`,
    knob: '0 1px 3px rgba(0,0,0,.28)',
    // The chosen length on the plans sheet: the same in both themes, as the deck has it.
    choice: '0 8px 22px rgba(54,22,22,.12)',
  };
};

// 03: typefaces. Names are the keys the mobile app loads from the @expo-google-fonts packages.
export const font = {
  display: 'Prata_400Regular',
  head: 'Sora_600SemiBold',
  headBold: 'Sora_700Bold',
  headMedium: 'Sora_500Medium',
  headRegular: 'Sora_400Regular',
  bodyLight: 'Outfit_300Light',
  body: 'Outfit_400Regular',
  bodyMedium: 'Outfit_500Medium',
  bodyBold: 'Outfit_600SemiBold',
} as const;

// Type (mobile), in points. Where the deck draws a style, these are the deck's numbers: section 05
// of the specification makes the picture the standard. The rest is 3.1 and 3.2.
export const typography = {
  displayL: { fontFamily: font.headMedium, fontSize: 36, lineHeight: 39.6, letterSpacing: -1.44 },
  display: { fontFamily: font.display, fontSize: 28, lineHeight: 36 },
  h1: { fontFamily: font.headMedium, fontSize: 30, lineHeight: 33, letterSpacing: -1.2 },
  // The contact screens: a grey line, then a black one.
  pageTitle: { fontFamily: font.headMedium, fontSize: 28, lineHeight: 31.92, letterSpacing: -0.98 },
  pageLead: { fontFamily: font.headRegular, fontSize: 28, lineHeight: 31.92, letterSpacing: -0.98 },
  pageIntro: { fontFamily: font.body, fontSize: 13.5, lineHeight: 20.925 },
  h2: { fontFamily: font.head, fontSize: 20, lineHeight: 26 },
  h3: { fontFamily: font.headMedium, fontSize: 16, lineHeight: 19.2, letterSpacing: -0.24 },
  title: { fontFamily: font.headMedium, fontSize: 22, lineHeight: 28, letterSpacing: -0.66 },
  intro: { fontFamily: font.body, fontSize: 14.5, lineHeight: 21.5 },
  // The deck sets field labels on a 12.5 line; the margins give that back without clipping.
  fieldLabel: { fontFamily: font.body, fontSize: 12.5, lineHeight: 16, marginVertical: -2 },
  input: { fontFamily: font.body, fontSize: 15, lineHeight: 20.25 },
  chip: { fontFamily: font.body, fontSize: 13.5, lineHeight: 18 },
  hint: { fontFamily: font.body, fontSize: 12, lineHeight: 17.4 },
  note: { fontFamily: font.body, fontSize: 12.5, lineHeight: 18.125 },
  noteL: { fontFamily: font.body, fontSize: 13, lineHeight: 19.5 },
  noteLink: { fontFamily: font.bodyMedium, fontSize: 13, lineHeight: 19.5 },
  edit: { fontFamily: font.bodyMedium, fontSize: 12.5, lineHeight: 16.25 },
  legal: { fontFamily: font.body, fontSize: 11.5, lineHeight: 17.25 },
  row: { fontFamily: font.body, fontSize: 14.5, lineHeight: 19.575 },
  setting: { fontFamily: font.body, fontSize: 15, lineHeight: 19.5 },
  settingNote: { fontFamily: font.body, fontSize: 12.5, lineHeight: 16.875, marginTop: 2 },
  settingValue: {
    fontFamily: font.headMedium,
    fontSize: 15,
    lineHeight: 19.5,
    marginVertical: -2,
    letterSpacing: -0.15,
  },
  rowStrong: { fontFamily: font.bodyMedium, fontSize: 15, lineHeight: 19.5 },
  promptQuestion: { fontFamily: font.body, fontSize: 12.5, lineHeight: 16.25 },
  promptAnswer: {
    fontFamily: font.headMedium,
    fontSize: 18,
    lineHeight: 24.1,
    letterSpacing: -0.36,
  },
  // The card preview and the full profile.
  // On the deck's 27.54 line; the margins give the rest back, as for the age beside it, so both sit where the deck has them.
  cardTitle: {
    fontFamily: font.head,
    fontSize: 27,
    lineHeight: 34.02,
    marginVertical: -3.24,
    letterSpacing: -0.945,
  },
  cardAge: { fontFamily: font.bodyLight, fontSize: 24, lineHeight: 30.24, marginVertical: -2.88 },
  cardLine: { fontFamily: font.body, fontSize: 13.5, lineHeight: 18.225 },
  cardTag: { fontFamily: font.body, fontSize: 12, lineHeight: 16 },
  // Discover's cards, set as the card preview's words are.
  wordmark: { fontFamily: font.display, fontSize: 28, lineHeight: 38, letterSpacing: -0.14 },
  stackName: {
    fontFamily: font.head,
    fontSize: 29,
    lineHeight: 36.54,
    marginVertical: -3.48,
    letterSpacing: -1.015,
  },
  stackAge: { fontFamily: font.bodyLight, fontSize: 26, lineHeight: 32.76, marginVertical: -3.12 },
  stackLine: { fontFamily: font.body, fontSize: 14, lineHeight: 18.2 },
  stackTag: { fontFamily: font.body, fontSize: 12.5, lineHeight: 16 },
  newHere: { fontFamily: font.bodyBold, fontSize: 11.5, lineHeight: 15 },
  allowance: { fontFamily: font.bodyBold, fontSize: 9, lineHeight: 14 },
  stamp: { fontFamily: font.headBold, fontSize: 26, lineHeight: 26, letterSpacing: 1.56 },
  stampSuper: { fontFamily: font.headBold, fontSize: 24, lineHeight: 24, letterSpacing: 1.44 },
  heroName: { fontFamily: font.headMedium, fontSize: 34, lineHeight: 34.68, letterSpacing: -1.36 },
  // The match screen.
  matchTitle: { fontFamily: font.headMedium, fontSize: 38, lineHeight: 39.9, letterSpacing: -1.52 },
  matchLead: { fontFamily: font.headRegular, fontSize: 38, lineHeight: 39.9, letterSpacing: -1.52 },
  matchLine: { fontFamily: font.body, fontSize: 14.5, lineHeight: 20.3 },
  matchQuote: { fontFamily: font.body, fontSize: 15, lineHeight: 22.5 },
  matchWindow: { fontFamily: font.body, fontSize: 12.5, lineHeight: 17.5 },
  dialogTitle: {
    fontFamily: font.headMedium,
    fontSize: 23,
    lineHeight: 27.6,
    letterSpacing: -0.69,
  },
  dialogBody: { fontFamily: font.body, fontSize: 14.5, lineHeight: 21.75 },
  emptyBody: { fontFamily: font.body, fontSize: 14, lineHeight: 21 },
  heroAge: { fontFamily: font.headRegular },
  heroLine: { fontFamily: font.body, fontSize: 14, lineHeight: 19.6 },
  report: { fontFamily: font.body, fontSize: 13.5, lineHeight: 18 },
  sectionLabel: { fontFamily: font.body, fontSize: 12.5, lineHeight: 15 },
  about: { fontFamily: font.body, fontSize: 15.5, lineHeight: 24.025 },
  profileTag: { fontFamily: font.body, fontSize: 13, lineHeight: 17 },
  profileAnswer: {
    fontFamily: font.headMedium,
    fontSize: 21,
    lineHeight: 27.72,
    letterSpacing: -0.525,
  },
  // Edit profile and the Profile tab.
  promptField: {
    fontFamily: font.headMedium,
    fontSize: 19,
    lineHeight: 25.65,
    letterSpacing: -0.38,
  },
  memberName: { fontFamily: font.headMedium, fontSize: 28, lineHeight: 30.8, letterSpacing: -0.98 },
  buttonSave: { fontFamily: font.bodyMedium, fontSize: 15.5, lineHeight: 20 },
  counter: { fontFamily: font.bodyMedium, fontSize: 12, lineHeight: 16 },
  photoTag: { fontFamily: font.bodyMedium, fontSize: 11, lineHeight: 14 },
  dragTag: { fontFamily: font.bodyBold, fontSize: 10, lineHeight: 13 },
  ageNumber: { fontFamily: font.headMedium, fontSize: 15, lineHeight: 20 },
  skip: { fontFamily: font.bodyMedium, fontSize: 14, lineHeight: 18 },
  bodyL: { fontFamily: font.body, fontSize: 17, lineHeight: 26 },
  body: { fontFamily: font.body, fontSize: 16, lineHeight: 24 },
  bodyS: { fontFamily: font.body, fontSize: 14, lineHeight: 20 },
  label: { fontFamily: font.bodyMedium, fontSize: 14, lineHeight: 18 },
  caption: { fontFamily: font.body, fontSize: 12, lineHeight: 16 },
  overline: {
    fontFamily: font.head,
    fontSize: 11,
    lineHeight: 14,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
  },
  buttonL: { fontFamily: font.bodyMedium, fontSize: 16, lineHeight: 20 },
  buttonM: { fontFamily: font.bodyMedium, fontSize: 15, lineHeight: 20 },
  buttonS: { fontFamily: font.bodyMedium, fontSize: 13, lineHeight: 18 },
  buttonText: { fontFamily: font.bodyMedium, fontSize: 14.5, lineHeight: 18 },
  cardName: { fontFamily: font.head, fontSize: 26, lineHeight: 32 },
  countdown: { fontFamily: font.head, fontSize: 22, lineHeight: 28, fontVariant: ['tabular-nums'] },
  codeDigit: { fontFamily: font.headMedium, fontSize: 24, lineHeight: 30, textAlign: 'center' },
  codeDigitL: { fontFamily: font.headMedium, fontSize: 26, lineHeight: 33, textAlign: 'center' },
  tabLabel: { fontFamily: font.bodyMedium, fontSize: 12, lineHeight: 16 },
  chat: { fontFamily: font.body, fontSize: 16, lineHeight: 22 },
  // The plans sheet's price rows.
  term: { fontFamily: font.bodyMedium, fontSize: 14.5, lineHeight: 17.4 },
  termPrice: { fontFamily: font.head, fontSize: 14.5, lineHeight: 17.4 },
  termSave: { fontFamily: font.bodyBold, fontSize: 10.5, lineHeight: 22, letterSpacing: 0.21 },
  link: { fontFamily: font.bodyMedium, textDecorationLine: 'underline' },
} as const;

// 3.3: largest text size multiplier. Body text grows to 140%, buttons and tab labels to 120%.
export const maxFontScale = { body: 1.4, control: 1.2 } as const;

// The deck's side margin on every sign-up and profile step.
export const gutter = 22;

// The deck's distances that fall between the steps of the spacing scale, by where they are used.
export const deckSpace = {
  footer: { top: 14, gap: 9 },
  fields: 15,
  cards: 11,
  inline: 10,
  tight: 5,
  row: 14,
  onCard: 7,
  section: 9,
  area: 13,
  card: 18,
  pill: 15,
  dialog: { top: 26, sides: 22, actions: 22 },
  match: { hearts: 30, quote: 22, actions: 34 },
} as const;

// 04: layout tokens do not change with the theme.
export const space = {
  xxs: 4,
  xs: 8,
  sm: 12,
  md: 16,
  lg: 20,
  xl: 24,
  '2xl': 32,
  '3xl': 40,
  '4xl': 48,
  '5xl': 64,
} as const;

export const radius = { sm: 8, md: 12, lg: 16, xl: 24, pill: 999 } as const;

// 4.3: shadow offset y and blur in points, with the light-theme alpha (shadow() scales it).
export const elevation = {
  1: { y: 1, blur: 3, alpha: 0.08 },
  2: { y: 4, blur: 16, alpha: 0.12 },
  3: { y: 8, blur: 32, alpha: 0.18 },
} as const;

export const border = { divider: 1, control: 1.5, focus: 2 } as const;

export const icon = { sm: 20, md: 24, lg: 28, empty: 48 } as const;
