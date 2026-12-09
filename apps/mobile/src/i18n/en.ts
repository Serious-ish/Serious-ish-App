// Every word the app shows lives here so French can follow (Frontend Specification 6.2, FE-08).
export const en = {
  ui: {
    loading: 'Loading',
    close: 'Close',
    optional: '(optional)',
    verified: 'Verified',
    plan: { spark: 'Spark', elite: 'Elite' },
    count: (n: number) => (n > 9 ? '9+' : String(n)),
    counter: (length: number, max: number) => `${length} / ${max}`,
    countryCode: '+1',
    minimum: 'minimum',
    maximum: 'maximum',
    tryAgain: 'Try again',
    // Under G08 on the crash screen (Frontend Specification 9.17), so support can find the report.
    reference: (code: string) => `Reference ${code}`,
  },

  // The tabs and screen titles (Frontend Specification 5.7 and 7.1).
  nav: {
    home: 'Home',
    matches: 'Matches',
    chat: 'Chat',
    events: 'Events',
    profile: 'Profile',
    back: 'Back',
  },
  screens: {
    welcome: 'Welcome',
    phone: 'Your number',
    smsCode: 'Enter your code',
    email: 'Your email',
    emailCode: 'Check your email',
    details: 'Your details',
    profileStep: (step: number, of: number) => `Step ${step} of ${of}`,
    ageCheck: 'Age check',
    review: 'Review pending',
    goLive: 'Go live',
  },
  gate: {
    paused: 'Your profile is hidden',
  },

  // Welcome, phone number and SMS code (FT-013; PRD A02 to A04). The tagline is draft copy for the
  // founder's review (FE-04).
  auth: {
    wordmark: 'Serious-ish',
    tagline: 'Dating for people who mean it.',
    continueWithPhone: 'Continue with phone',
    // "By continuing, you agree to our Terms and Privacy Policy.", with the two names as links.
    agreement: <T>(terms: T, privacy: T) =>
      ['By continuing, you agree to our ', terms, ' and ', privacy, '.'] as const,
    terms: 'Terms',
    privacy: 'Privacy Policy',
    phoneIntro: 'We’ll text you a six-digit code. Canada and US numbers only.',
    // Google and Apple (FT-015). Apple's button draws its own words.
    continueWithGoogle: 'Continue with Google',
    addPhoneIntro:
      'Add your mobile number to finish signing up. We’ll text you a six-digit code. Canada and US numbers only.',
    providerName: { apple: 'Apple', google: 'Google' },
    linkTitle: (provider: string) => `Add ${provider} sign-in?`,
    linkBody: (provider: string) =>
      `You’ll be able to sign in with ${provider} as well as your phone number.`,
    linkAdd: (provider: string) => `Add ${provider}`,
    notNow: 'Not now',
    phoneLabel: 'Mobile number',
    sendCode: 'Send code',
    codeLabel: 'Six-digit code',
    codeSentTo: (number: string) => `We sent a code to +1 ${number}.`,
    verify: 'Verify',
    resend: 'Resend code',
    resendIn: (seconds: number) => `Resend code in ${seconds}s`,
    resent: 'We sent a new code.',
    wrongNumber: 'Wrong number?',
    // A05 to A07 (FT-014).
    nameIntro: 'Only your first name is shown to other members.',
    firstName: 'First name',
    lastName: 'Last name',
    continue: 'Continue',
    emailIntro: 'We’ll email you a six-digit code to confirm it. Other members never see it.',
    emailLabel: 'Email',
    emailCodeSentTo: (email: string) => `We sent a code to ${email}.`,
    changeEmail: 'Change email',
  },

  // P01 The basics, its date of birth part (FT-017; PRD A08; Frontend Specification 5.4).
  // Location, hometown and height join it in FT-022. The notice is the specification's wording;
  // the rest is draft copy for the founder's review (FE-04).
  basics: {
    title: 'The basics',
    dateOfBirth: 'Date of birth',
    month: 'Month',
    day: 'Day',
    year: 'Year',
    notice: 'You can’t change this later.',
    learnMore: 'Learn more',
    lockedTitle: 'Your date of birth is locked',
    lockedBody:
      'Once it’s saved, your date of birth can’t be changed in the app, and only your age is shown on your profile. If it’s wrong, contact support and we’ll review a correction.',
    age: (age: number) => `Age ${age}`,
    saved:
      'Only your age is shown on your profile. If your date of birth is wrong, contact support.',
    // Until FT-022 adds the rest of this step.
    next: 'Next: your location, hometown and height.',
  },

  // The hold, restricted and deletion notices and their appeal and support path (FT-046). The
  // headline of each notice is its error message (R03, A18, X03). Draft copy for the founder's
  // review before beta (FE-04).
  notices: {
    heldBlocked:
      'Until the review ends, you can’t use Discover, swipe, get new matches or send new messages.',
    restrictedBlocked: 'You can’t use Discover, chats or events, or upgrade your plan.',
    deletedBody:
      'We’ve received your request to delete your account. To ask about it or about your data, contact support.',
    // A09, under 18 (FT-017). Its headline is V01.
    ageBlockedBody: 'If your date of birth was entered wrong, contact support and we’ll review it.',
    appeal: 'Appeal',
    contactSupport: 'Contact support',
    signOut: 'Sign out',
    appealIntro: 'Tell us why we should look at this decision again.',
    appealLabel: 'Your appeal',
    appealSend: 'Send appeal',
    appealSent: 'We’ve got your appeal and will review it.',
    supportIntro: 'Tell us what you need help with.',
    supportLabel: 'Your message',
    supportSend: 'Send',
    supportSent: 'Thanks. Our support team has your message.',
    done: 'Done',
  },

  // Security & Access v1.3, section 06: the message for each error ID. null means the failure
  // is handled silently. Draft copy for the founder's review before beta (FE-04).
  errors: {
    A01: 'Check your number and try again.',
    A02: 'We’re starting in Toronto. Join the waitlist for your area.',
    A03: 'That code didn’t match. Try again.',
    A04: 'That code expired. Request a new one.',
    A05: 'You can request a new code in a moment.',
    A06: 'Too many tries. Please wait and try again.',
    A07: 'Didn’t get a text? Check your number or resend.',
    A08: 'We can’t send codes right now. Please try again later.',
    A09: 'Check your email address.',
    A10: 'That email code didn’t work. Request a new one.',
    A11: 'Sign in to continue, or use account recovery.',
    A12: null,
    A13: 'We couldn’t finish signing in. Try your phone instead.',
    A14: 'We need to verify your existing account first.',
    A15: 'For your security, sign in again.',
    A16: 'We need another check to protect your account.',
    A17: 'Verify it’s you to continue.',
    A18: 'Your account is restricted. You can request a review.',

    V01: 'Serious-ish is for people aged 18 and over.',
    V02: 'Enter a valid date of birth.',
    V03: 'We need your permission to complete the age check.',
    V04: 'Allow camera access to verify your age.',
    V05: 'We couldn’t see your face clearly. Try better lighting.',
    V06: 'We couldn’t complete the selfie check. Try again or get help.',
    V07: 'Your age check needs a closer look.',
    V08: 'Verification is delayed. Your progress is saved.',
    V09: 'We couldn’t verify eligibility. Contact support.',
    V10: 'We’re still reviewing your age check.',

    P01: 'Enter your name to continue.',
    P02: 'Complete this field to continue.',
    P03: 'This answer can’t be used. Please edit it.',
    P04: 'Choose JPG, PNG or HEIC within the photo limit.',
    P05: 'Upload paused. Tap to retry.',
    P06: 'We’re checking your photo.',
    P07: 'This photo doesn’t meet our guidelines. Choose another.',
    P08: 'Add at least two approved photos to go live.',
    P09: 'Your details changed elsewhere. Reload before saving.',

    D01: 'We couldn’t load profiles. Try again.',
    D02: 'You’ve seen everyone nearby for now.',
    D03: 'You’ve used your available likes for now.',
    D04: 'Rewind isn’t available right now.',
    D05: 'No SuperLikes left for this week.',
    D06: 'That action didn’t go through. Try again.',
    D07: 'This profile isn’t available.',
    D08: 'That filter is part of Elite.',

    M01: 'This match has expired.',
    M02: 'The match window ended before your message was sent.',
    M03: 'This conversation has ended.',
    M04: null,

    C01: 'Write a message to send.',
    C02: 'Your message is too long. Shorten it and try again.',
    C03: 'Not sent. Tap to retry.',
    C04: 'Reconnecting…',
    C05: 'This message can’t be sent.',
    C06: 'You can’t open this conversation.',
    C07: 'Trying to send…',
    C08: null,

    B01: null,
    B02: 'We couldn’t complete the purchase. Check the store for details.',
    B03: 'Your purchase is pending. We’ll update your plan when confirmed.',
    B04: 'We’re activating your plan. Check again shortly.',
    B05: 'Your plan has ended. You’re now on Free.',
    B06: 'We can’t reach the store right now. Try again later.',
    B07: null,
    B08: null,

    R01: 'We couldn’t send your report. Please try again.',
    R02: 'We received your report.',
    R03: 'Your profile is temporarily limited while we review a report.',
    R04: null,
    R05: 'Confirm your sign-in to continue.',
    R06: 'We couldn’t open the case right now.',
    R07: 'This case is assigned to another reviewer.',
    R08: 'You can contact support to review this decision.',
    R09: 'Sign in again before submitting your decision.',

    E01: 'This event isn’t available right now.',
    E02: 'This booking link isn’t working.',
    E03: 'This event cannot be published yet.',

    X01: 'Verify it’s you before requesting your data.',
    X02: 'Your data request is being prepared.',
    X03: 'Your profile is no longer visible.',
    X04: 'Some records may be kept temporarily for a safety review.',
    X05: null,

    G01: 'You’re offline. Reconnect to continue.',
    G02: 'Something went wrong on our side. Try again.',
    G03: 'Too many tries. Please wait a moment.',
    G04: 'You don’t have access to that page.',
    G05: 'This isn’t available.',
    G06: 'Update Serious-ish to continue.',
    G07: 'Serious-ish is temporarily unavailable.',
    G08: 'Something went wrong. Restart Serious-ish.',
  },
} as const;

export type ErrorId = keyof typeof en.errors;
