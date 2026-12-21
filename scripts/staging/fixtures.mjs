// The sample closed beta for staging (RL-001; PRD "Launch phases": 50 members, 25 per gender).
// Everything here is invented: names, numbers, photos and messages belong to no real person.
//
// Phone numbers are 647-555-0150 to 0199, from the 555-01xx block kept for fiction. The 647 area
// code keeps them clear of the 416-555-01xx numbers used for other tests. The first six
// (members 0 to 5, one woman and one man on each plan) are staging test numbers with a fixed code,
// so you can sign in as them; the other 44 are people to discover, match with and report.
//
// Times are hours before or after the moment the seed runs, so deadlines are always live.

export const SEED_SIZE = 50;
export const FIRST_NUMBER = 150;
export const SIGN_IN_COUNT = 6;
export const TEST_CODE = '123456';
export const phoneFor = (n) => `1647555${String(FIRST_NUMBER + n).padStart(4, '0')}`;
export const emailFor = (n) => `sample-beta${String(n).padStart(2, '0')}@example.com`;
export const isSeedPhone = (phone) => {
  const n = Number(String(phone).replace(/^\+/, '').slice(-4)) - FIRST_NUMBER;
  return String(phone).replace(/^\+/, '') === phoneFor(n) && n >= 0 && n < SEED_SIZE;
};

// PRD C9: Free 24 hours, Spark 48 hours, Elite 7 days; the longer of the two plans applies.
export const WINDOW_HOURS = { free: 24, spark: 48, elite: 168 };
export const windowFor = (a, b) => Math.max(WINDOW_HOURS[a], WINDOW_HOURS[b]);

const WOMEN = [
  'Maya',
  'Priya',
  'Chloe',
  'Amara',
  'Sofia',
  'Leah',
  'Nadia',
  'Grace',
  'Isla',
  'Zara',
  'Hana',
  'Ruby',
  'Elena',
  'Tessa',
  'Mira',
  'Jade',
  'Olivia',
  'Anika',
  'Clara',
  'Noor',
  'Lucia',
  'Freya',
  'Imani',
  'Willa',
  'Yara',
];
const MEN = [
  'Daniel',
  'Arjun',
  'Marcus',
  'Theo',
  'Kofi',
  'Liam',
  'Omar',
  'Ethan',
  'Mateo',
  'Ravi',
  'Noah',
  'Jonah',
  'Felix',
  'Kenji',
  'Samir',
  'Owen',
  'Diego',
  'Isaac',
  'Malik',
  'Henry',
  'Tariq',
  'Lucas',
  'Elias',
  'Wesley',
  'Ronan',
];
const SURNAMES = [
  'Patel',
  'Chen',
  'Okafor',
  'Silva',
  'Nguyen',
  'Haddad',
  'Kowalski',
  'Mensah',
  'Rossi',
  'Singh',
  'Tanaka',
  'Moreau',
  'Ali',
  'Ferreira',
  'Kim',
  'Novak',
  'Osei',
  'Brennan',
  'Lindqvist',
  'Reyes',
  'Sato',
  'Dubois',
  'Khan',
  'Murphy',
  'Adeyemi',
];
const AREAS = [
  ['The Annex', 43.6703, -79.4072],
  ['Leslieville', 43.6623, -79.3335],
  ['Liberty Village', 43.6378, -79.4206],
  ['The Beaches', 43.6716, -79.2967],
  ['Roncesvalles', 43.6466, -79.4489],
  ['Yorkville', 43.6709, -79.3933],
  ['Danforth', 43.6787, -79.3487],
  ['Little Italy', 43.6553, -79.4142],
  ['Junction', 43.6655, -79.4699],
  ['St. Lawrence', 43.6487, -79.3716],
];
const INTENTS = [
  'Serious',
  'Serious-ish',
  'Serious-ish',
  'Serious',
  'Still figuring out',
  'Casual',
];
const JOBS = [
  'Nurse',
  'Software developer',
  'Teacher',
  'Architect',
  'Chef',
  'Physiotherapist',
  'Accountant',
  'Graphic designer',
  'Pharmacist',
  'Lawyer',
  'Electrician',
  'Product manager',
  'Musician',
  'Social worker',
  'Engineer',
  'Photographer',
];
const BIOS = [
  'Weekend farmers market regular. Looking for someone to split a croissant with.',
  'I will absolutely judge your hot sauce collection.',
  'Trying every ramen place in the city, one bowl at a time.',
  'Long walks by the lake, short walks to the bakery.',
  'Learning to cook my grandmother’s recipes. Taste testers welcome.',
  'Board games, bad puns and good coffee.',
  'Happiest on a bike trail or in a bookshop.',
  'Ask me about my plant collection. Actually, maybe don’t.',
];

// Members 0 to 5 are the sign-in accounts: free, spark and elite, a woman and a man on each.
const SPARK = new Set([2, 3, 6, 7, 12, 13, 20, 21, 30, 31, 40, 41]);
const ELITE = new Set([4, 5, 8, 9, 24, 25, 36, 37]);
// Plan edge cases on top of the plain ones: a Spark plan in the store's grace period, and a
// Free member whose Spark plan has ended.
export const GRACE_MEMBER = 12;
export const LAPSED_MEMBER = 14;

export function seedMembers() {
  return Array.from({ length: SEED_SIZE }, (_, n) => {
    const woman = n % 2 === 0;
    const first = (woman ? WOMEN : MEN)[Math.floor(n / 2)];
    const tier = ELITE.has(n) ? 'elite' : SPARK.has(n) ? 'spark' : 'free';
    const [area, lat, lng] = AREAS[n % AREAS.length];
    return {
      n,
      phone: phoneFor(n),
      email: emailFor(n),
      signIn: n < SIGN_IN_COUNT,
      first_name: first,
      last_name: SURNAMES[(n * 7) % SURNAMES.length],
      age: 22 + ((n * 7) % 22),
      birthday_offset_days: (n * 37) % 330,
      gender: woman ? 'woman' : 'man',
      seeking: woman ? ['men'] : ['women'],
      tier,
      plan:
        n === GRACE_MEMBER
          ? 'grace'
          : n === LAPSED_MEMBER
            ? 'lapsed'
            : tier === 'free'
              ? null
              : 'active',
      area,
      // A little spread inside the neighbourhood, the same on every run.
      lat: lat + (((n * 13) % 9) - 4) * 0.002,
      lng: lng + (((n * 17) % 9) - 4) * 0.002,
      intent: INTENTS[n % INTENTS.length],
      job: JOBS[(n * 5) % JOBS.length],
      bio: BIOS[n % BIOS.length],
      height_cm: woman ? 155 + ((n * 3) % 24) : 168 + ((n * 5) % 26),
    };
  });
}

// Matches, by member number. hoursAgo is when they matched; messages are [sender, hours after the
// match, text]. The window and deadline come from the two plans, as in the app.
export const MATCHES = [
  // Free deadline: matched 2 hours ago, 22 hours left, no one has written yet.
  { a: 0, b: 1, hoursAgo: 2, messages: [] },
  // Spark deadline (Free with Spark, so 48 hours): 28 hours left, one side has written.
  {
    a: 2,
    b: 1,
    hoursAgo: 20,
    messages: [[2, 1, 'Hi Daniel! Your bakery pick is my favourite too.']],
  },
  // Elite deadline (7 days) from a SuperLike: 118 hours left.
  { a: 4, b: 3, hoursAgo: 50, superlikeBy: 4, messages: [] },
  // Elite with Spark, one side has written: 68 hours left.
  { a: 6, b: 5, hoursAgo: 100, messages: [[5, 3, 'Hey Amara, how was the lake walk?']] },
  // Unlocked chats: both have written, so the chat is open and has no deadline.
  {
    a: 0,
    b: 5,
    hoursAgo: 10,
    messages: [
      [5, 1, 'Hi Maya, I see you also judge hot sauce collections.'],
      [0, 2, 'Strictly. What’s in yours?'],
      [5, 2.5, 'Three bottles and a lot of confidence.'],
      [0, 3, 'That’s a good start. Coffee this week?'],
    ],
  },
  {
    a: 2,
    b: 3,
    hoursAgo: 72,
    messages: [
      [3, 2, 'Priya! Ramen recommendation needed.'],
      [2, 5, 'There’s a tiny place near Dundas. Best broth in the city.'],
      [3, 30, 'Went. You were right. Saturday?'],
    ],
  },
  {
    a: 16,
    b: 17,
    hoursAgo: 40,
    messages: [
      [16, 1, 'Hi Mateo, what’s the last good book you read?'],
      [17, 4, 'A long one about bridges. Weirdly gripping.'],
    ],
  },
  {
    a: 18,
    b: 19,
    hoursAgo: 5,
    messages: [
      [19, 1, 'Hi Zara!'],
      [18, 2, 'Hi Ravi, good timing.'],
    ],
  },
  // Expired: the Free window ran out 6 hours ago with only one side having written.
  { a: 0, b: 11, hoursAgo: 30, messages: [[11, 5, 'Hi! Fancy the market on Saturday?']] },
  // Expired: Elite with Spark, 7 days passed with no messages.
  { a: 4, b: 7, hoursAgo: 200, messages: [] },
  // Expired: Free, no one wrote.
  { a: 10, b: 1, hoursAgo: 48, messages: [] },
  // More of the beta, so Discover and Matches have some life beyond the sign-in accounts.
  { a: 22, b: 23, hoursAgo: 12, messages: [] },
  { a: 24, b: 9, hoursAgo: 90, messages: [[24, 2, 'Hello from Roncesvalles!']] },
  { a: 26, b: 27, hoursAgo: 36, messages: [] },
];

// Likes that have not become matches yet, so the sign-in accounts have people waiting on them.
export const PENDING_SWIPES = [
  { from: 15, to: 0, action: 'like' },
  { from: 17, to: 0, action: 'superlike' },
  { from: 19, to: 2, action: 'like' },
  { from: 14, to: 1, action: 'like' },
  { from: 16, to: 3, action: 'like' },
  { from: 18, to: 5, action: 'like' },
  { from: 21, to: 4, action: 'like' },
  { from: 23, to: 0, action: 'pass' },
];

// Moderation cases (PRD: reviewed within 24 hours, urgent the same day). Urgent underage, threat
// and unsafe-event reports put the reported member on hold, as the report flow will.
export const REPORTS = [
  {
    reporter: 0,
    reported: 11,
    reason: 'harassment',
    urgency: 'normal',
    status: 'new',
    hoursAgo: 3,
  },
  {
    reporter: 2,
    reported: 27,
    reason: 'threat',
    urgency: 'urgent',
    status: 'new',
    hoursAgo: 0.5,
    hold: true,
  },
  {
    reporter: 3,
    reported: 32,
    reason: 'underage',
    urgency: 'urgent',
    status: 'new',
    hoursAgo: 6,
    hold: true,
  },
  {
    reporter: 26,
    reported: 29,
    reason: 'fake',
    urgency: 'normal',
    status: 'in_review',
    hoursAgo: 20,
  },
  {
    reporter: 28,
    reported: 31,
    reason: 'spam',
    urgency: 'normal',
    status: 'resolved',
    hoursAgo: 72,
    resolvedHoursAgo: 50,
  },
  // A report about a message in the chat between members 16 and 17.
  {
    reporter: 16,
    reported: 17,
    reason: 'harassment',
    urgency: 'normal',
    status: 'new',
    hoursAgo: 1,
    message: [16, 17],
  },
];
export const SLA_HOURS = { normal: 24, urgent: 4 };
